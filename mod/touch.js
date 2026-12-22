// touch.js — synthesized touch gestures delivered through UIKit's normal responder chain.
// No memory writes, no hooks, no entitlements. One UITouch object per gesture.

'use strict';

var LeModTouch = (function () {
  const S = {
    ready: false,
    window: null,
    eventClass: null,
    touchClass: null,
    active: 0,
    gestures: []
  };

  const O = () => ObjC.classes;

  function num(v) {
    const b = Memory.alloc(8);
    b.writeDouble(v);
    return b;
  }

  function point(x, y) {
    const p = Memory.alloc(16);
    p.writeDouble(x);
    p.add(8).writeDouble(y);
    return p;
  }

  function setIvar(obj, name, value) {
    try {
      if (!setIvar.get) {
        const get = Module.getGlobalExportByName
          ? Module.getGlobalExportByName('class_getInstanceVariable')
          : Module.findExportByName('libobjc.A.dylib', 'class_getInstanceVariable');
        const put = Module.getGlobalExportByName
          ? Module.getGlobalExportByName('object_setIvar')
          : Module.findExportByName('libobjc.A.dylib', 'object_setIvar');
        if (!get || !put) return false;
        setIvar.get = new NativeFunction(get, 'pointer', ['pointer', 'pointer']);
        setIvar.put = new NativeFunction(put, 'void', ['pointer', 'pointer', 'pointer']);
      }
      const ivar = setIvar.get(obj.class().handle, Memory.allocUtf8String(name));
      if (ivar.isNull()) return false;
      setIvar.put(obj.handle, ivar, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  // Pick the game's own window, skipping our overlay window (level >= 2000).
  function findGameWindow() {
    try {
      const app = O().UIApplication.sharedApplication();
      const wins = app.windows();
      const count = wins.count();
      let best = null;
      let bestArea = 0;
      for (let i = 0; i < count; i++) {
        const w = wins.objectAtIndex_(i);
        let level = 0;
        try { level = Number(w.windowLevel()); } catch (e) {}
        if (level >= 2000) continue;
        const b = w.bounds();
        const area = b.size.width * b.size.height;
        if (area > bestArea) {
          bestArea = area;
          best = w;
        }
      }
      if (best) S.window = best;
      return best;
    } catch (e) {
      return S.window;
    }
  }

  function probe() {
    if (S.ready) return true;
    try {
      if (typeof ObjC === 'undefined' || !O().UITouch || !O().UIEvent) return false;
      S.touchClass = O().UITouch;
      S.eventClass = O().UIEvent;
      S.ready = true;
      return true;
    } catch (e) {
      return false;
    }
  }

  function makeTouch(x, y, phase) {
    const t = S.touchClass.alloc().init();
    const now = Date.now() / 1000;
    const pairs = [
      ['m_kind', num(0)], ['_type', num(0)],
      ['m_phase', num(phase)], ['_phase', num(phase)],
      ['m_timestamp', num(now)], ['_timestamp', num(now)],
      ['m_locationInWindow', point(x, y)], ['_locationInWindow', point(x, y)],
      ['m_previousLocationInWindow', point(x, y)], ['_previousLocationInWindow', point(x, y)],
      ['m_tapCount', num(1)], ['_tapCount', num(1)],
      ['m_pathIndex', num(0)], ['_pathIdentity', num(1)]
    ];
    for (const [name, val] of pairs) setIvar(t, name, val);
    if (S.window) {
      setIvar(t, 'm_window', S.window.handle);
      setIvar(t, '_window', S.window.handle);
      try {
        const view = S.window.rootViewController().view();
        setIvar(t, 'm_view', view.handle);
        setIvar(t, '_view', view.handle);
      } catch (e) {}
    }
    return t;
  }

  function send(touch, phase, x, y) {
    if (!S.ready || !S.window) return false;
    try {
      setIvar(touch, 'm_phase', num(phase));
      setIvar(touch, '_phase', num(phase));
      setIvar(touch, 'm_timestamp', num(Date.now() / 1000));
      setIvar(touch, '_timestamp', num(Date.now() / 1000));
      setIvar(touch, 'm_locationInWindow', point(x, y));
      setIvar(touch, '_locationInWindow', point(x, y));
      const ev = S.eventClass.alloc().init();
      if (phase === 0) S.window.touchesBegan_withEvent_(touch, ev);
      else if (phase === 1) S.window.touchesMoved_withEvent_(touch, ev);
      else if (phase === 3) S.window.touchesEnded_withEvent_(touch, ev);
      else S.window.touchesCancelled_withEvent_(touch, ev);
      return true;
    } catch (e) {
      return false;
    }
  }

  // A gesture: touch down at (ox,oy), ease to (ox+dx, oy+dy), hold, lift.
  // steps/holdMs are chosen by the caller with humanization already applied.
  function gesture(ox, oy, dx, dy, holdMs, steps, onDone) {
    if (!probe()) { if (onDone) onDone(false); return false; }
    const win = findGameWindow();
    if (!win) { if (onDone) onDone(false); return false; }
    let touch;
    try { touch = makeTouch(ox, oy, 0); } catch (e) { if (onDone) onDone(false); return false; }
    S.active++;
    let cancelled = false;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      S.active = Math.max(0, S.active - 1);
      try { touch.release(); } catch (e) {}
      if (onDone) onDone(ok);
    };
    const lift = () => {
      if (cancelled) return;
      cancelled = true;
      send(touch, 3, ox + dx, oy + dy);
      finish(true);
    };
    const ok = send(touch, 0, ox, oy);
    if (!ok) { finish(false); return false; }
    const total = Math.max(16, holdMs || 80);
    const n = Math.max(2, steps || 4);
    const moveTime = Math.min(90, Math.floor(total * 0.45));
    let i = 1;
    const step = () => {
      if (cancelled) return;
      if (i <= n) {
        const t = i / n;
        const e = t * t * (3 - 2 * t);
        send(touch, 1, ox + dx * e, oy + dy * e);
        i++;
        setTimeout(step, Math.max(8, Math.floor(moveTime / n)));
      } else {
        setTimeout(lift, Math.max(12, total - moveTime));
      }
    };
    setTimeout(step, 8);
    S.gestures.push({ touch: touch, cancel: () => { if (!cancelled) { cancelled = true; send(touch, 4, ox + dx, oy + dy); finish(false); } } });
    return true;
  }

  function cancelAll() {
    const list = S.gestures.slice();
    S.gestures = [];
    for (const g of list) { try { g.cancel(); } catch (e) {} }
  }

  function reset() {
    cancelAll();
    S.ready = false;
    S.window = null;
  }

  return {
    probe: probe,
    gesture: gesture,
    cancelAll: cancelAll,
    reset: reset,
    findGameWindow: findGameWindow,
    get active() { return S.active; },
    get window() { return S.window; }
  };
})();

if (typeof globalThis !== 'undefined') globalThis.LeModTouch = LeModTouch;
