// Twin-stick touch controls: left half of the screen moves, right half aims
// and fires (fires once the thumb is pushed past a small dead zone), plus a
// dash button. Sticks appear wherever the thumb lands.
const DEAD = 14;
const MAX = 60;

export function setupTouch(target, state, onFirstTouch) {
  const layer = document.createElement('div');
  layer.className = 'touch-layer';
  layer.innerHTML = '<div class="stick" data-side="move"><div class="knob"></div></div>' +
    '<div class="stick aim" data-side="aim"><div class="knob"></div></div>' +
    '<button class="dash-btn" type="button">DASH</button>';
  document.getElementById('hud').appendChild(layer);
  const sticks = {
    move: { el: layer.children[0], id: null, ox: 0, oy: 0 },
    aim: { el: layer.children[1], id: null, ox: 0, oy: 0 },
  };
  const dashBtn = layer.children[2];
  let enabled = false;

  const show = (s, on) => { s.el.style.display = on ? 'block' : 'none'; };
  const place = (s) => { s.el.style.left = `${s.ox}px`; s.el.style.top = `${s.oy}px`; };
  const knob = (s, dx, dy) => { s.el.firstChild.style.transform = `translate(${dx}px, ${dy}px)`; };

  function enable() {
    if (enabled) return;
    enabled = true;
    document.body.classList.add('touch');
    onFirstTouch?.();
  }

  target.addEventListener('touchstart', (e) => {
    enable();
    e.preventDefault();
    for (const t of e.changedTouches) {
      const side = t.clientX < window.innerWidth / 2 ? 'move' : 'aim';
      const s = sticks[side];
      if (s.id !== null) continue;
      s.id = t.identifier; s.ox = t.clientX; s.oy = t.clientY;
      place(s); knob(s, 0, 0); show(s, true);
    }
  }, { passive: false });

  target.addEventListener('touchmove', (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      for (const [side, s] of Object.entries(sticks)) {
        if (s.id !== t.identifier) continue;
        let dx = t.clientX - s.ox, dy = t.clientY - s.oy;
        const d = Math.hypot(dx, dy);
        if (d > MAX) { dx *= MAX / d; dy *= MAX / d; }
        knob(s, dx, dy);
        if (side === 'move') {
          state.touchMove = d > DEAD ? { x: dx / MAX, y: dy / MAX } : null;
        } else {
          state.touchAim = d > DEAD ? Math.atan2(dy, dx) : state.touchAim;
          state.touchFire = d > DEAD;
        }
      }
    }
  }, { passive: false });

  const end = (e) => {
    for (const t of e.changedTouches) {
      for (const [side, s] of Object.entries(sticks)) {
        if (s.id !== t.identifier) continue;
        s.id = null;
        show(s, false);
        if (side === 'move') state.touchMove = null;
        else state.touchFire = false;
      }
    }
  };
  target.addEventListener('touchend', end);
  target.addEventListener('touchcancel', end);

  dashBtn.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); enable(); state.dashQueued = true; }, { passive: false });
}
