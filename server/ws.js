// A small, dependency-free WebSocket server (RFC 6455) covering what the game
// needs: handshake, masked client frames, fragmentation, ping/pong, close,
// size limits and backpressure awareness.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

export function acceptKey(key) {
  return createHash('sha1').update(key + GUID).digest('base64');
}

export function encodeFrame(opcode, payload, fin = true) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = (fin ? 0x80 : 0) | opcode;
  return Buffer.concat([header, payload]);
}

export class WsConnection extends EventEmitter {
  constructor(socket, { maxPayload = 64 * 1024, idleTimeoutMs = 20000 } = {}) {
    super();
    this.socket = socket;
    this.maxPayload = maxPayload;
    this.buffer = Buffer.alloc(0);
    this.fragments = null;
    this.fragOpcode = 0;
    this.open = true;
    this.remote = socket.remoteAddress;

    socket.setNoDelay(true);
    socket.setTimeout(idleTimeoutMs, () => this.close(1001, 'idle timeout'));
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => { this.finish(); socket.destroy(); });
  }

  get bufferedAmount() { return this.socket.writableLength; }

  send(data) {
    if (!this.open) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    this.socket.write(encodeFrame(OP.BINARY, payload));
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this.socket.write(encodeFrame(OP.CLOSE, body));
    this.socket.end(); // flushes the close frame, then FIN
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.finish();
  }

  finish() {
    if (!this.open) return;
    this.open = false;
    this.emit('close');
  }

  onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.open) {
      const frame = this.parseFrame();
      if (!frame) break;
      this.handleFrame(frame);
    }
  }

  parseFrame() {
    const b = this.buffer;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const rsv = b[0] & 0x70;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let o = 2;
    if (rsv) { this.close(1002, 'unexpected rsv bits'); return null; }
    if (!masked) { this.close(1002, 'client frames must be masked'); return null; }
    if (len === 126) {
      if (b.length < 4) return null;
      len = b.readUInt16BE(2); o = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(this.maxPayload)) { this.close(1009, 'message too big'); return null; }
      len = Number(big); o = 10;
    }
    if (len > this.maxPayload) { this.close(1009, 'message too big'); return null; }
    if (b.length < o + 4 + len) return null;
    const mask = b.subarray(o, o + 4);
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = b[o + 4 + i] ^ mask[i & 3];
    this.buffer = b.subarray(o + 4 + len);
    return { fin, opcode, payload };
  }

  handleFrame({ fin, opcode, payload }) {
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) { this.close(1002, 'bad control frame'); return; }
      if (opcode === OP.PING) this.socket.write(encodeFrame(OP.PONG, payload));
      else if (opcode === OP.CLOSE) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        this.close(code === 1005 || code === 1006 ? 1000 : code);
      }
      return;
    }
    if (opcode === OP.CONT) {
      if (!this.fragments) { this.close(1002, 'unexpected continuation'); return; }
      this.fragments.push(payload);
      const total = this.fragments.reduce((n, f) => n + f.length, 0);
      if (total > this.maxPayload) { this.close(1009, 'message too big'); return; }
      if (fin) {
        const data = Buffer.concat(this.fragments);
        const op = this.fragOpcode;
        this.fragments = null;
        this.emit('message', data, op === OP.BINARY);
      }
      return;
    }
    if (opcode !== OP.TEXT && opcode !== OP.BINARY) { this.close(1003, 'unsupported opcode'); return; }
    if (this.fragments) { this.close(1002, 'interleaved message'); return; }
    if (fin) this.emit('message', payload, opcode === OP.BINARY);
    else { this.fragments = [payload]; this.fragOpcode = opcode; }
  }
}

// Completes the HTTP upgrade. Returns a WsConnection, or null after rejecting.
export function handleUpgrade(req, socket, options) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = (req.headers.upgrade || '').toLowerCase();
  const version = req.headers['sec-websocket-version'];
  if (req.method !== 'GET' || upgrade !== 'websocket' || !key || version !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  return new WsConnection(socket, options);
}
