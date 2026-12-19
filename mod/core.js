// Free private-server mod — v0.3 runtime layer (game-agnostic core).
// Original code; no third-party mod code copied.

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function nowMs() { return Date.now(); }

function clampNumber(v, lo, hi, fallback) {
  const n = Number(v);
  if (!isFinite(n)) return fallback;
  return n < lo ? lo : (n > hi ? hi : n);
}

function safeCall(fn, arg) {
  try { return fn(arg); } catch (e) { return undefined; }
}

// ---------------------------------------------------------------------------
// HookManager — attach/detach native hooks once, lazily.
// In a Frida runtime:
//   const hook = hooks.attach("0x1234", (args) => {...}, "onEnter");
//   hooks.detach(hook);
// Host tests get a mock Interceptor through deps.interceptor.
// ---------------------------------------------------------------------------
class HookManager {
  constructor(deps) {
    this.deps = deps || {};
    this.interceptor = this.deps.interceptor || null;
    this.active = [];
    this.disposed = false;
  }

  available() {
    if (this.interceptor) return true;
    return typeof Interceptor !== "undefined" && typeof Interceptor.attach === "function";
  }

  attach(address, callbacks, mode) {
    if (this.disposed) return null;
    if (typeof address === "string") {
      const parsed = parseInt(address, 16);
      if (!isFinite(parsed)) return null;
      address = parsed;
    }
    if (typeof address !== "number" || !isFinite(address) || address <= 0) return null;
    if (!callbacks || typeof callbacks !== "object") return null;
    const interceptor = this.interceptor || Interceptor;
    const listener = {
      onEnter: callbacks.onEnter || function () {},
      onLeave: callbacks.onLeave || undefined
    };
    let handle = null;
    try {
      handle = this.interceptor
        ? this.interceptor.attach(address, listener)
        : Interceptor.attach(address, listener);
    } catch (e) {
      return null;
    }
    const record = { address: address, handle: handle, mode: mode || "enter" };
    this.active.push(record);
    return record;
  }

  detach(record) {
    if (!record) return false;
    const idx = this.active.indexOf(record);
    if (idx < 0) return false;
    this.active.splice(idx, 1);
    try {
      if (typeof record.handle.detach === "function") record.handle.detach();
      return true;
    } catch (e) { return false; }
  }

  detachAll() {
    let n = 0;
    while (this.active.length) {
      const rec = this.active.pop();
      try { if (rec.handle && typeof rec.handle.detach === "function") rec.handle.detach(); } catch (e) {}
      n++;
    }
    return n;
  }

  count() { return this.active.length; }

  dispose() { this.detached = 0; this.disposed = true; return this.detachAll(); }
}

// ---------------------------------------------------------------------------
// Throttler — runs work on the main thread at a max frequency, never per-frame
// when disabled; used by visuals/HUD so hot paths stay allocation-free.
// ---------------------------------------------------------------------------
class Ticker {
  constructor(intervalMs, fn, deps) {
    this.intervalMs = Math.max(10, Number(intervalMs) || 100);
    this.fn = typeof fn === "function" ? fn : function () {};
    this.deps = deps || {};
    this.running = false;
    this.timer = null;
  }

  start() {
    if (this.running) return false;
    this.running = true;
    if (this.deps.setInterval) {
      this.timer = this.deps.setInterval(() => { safeCall(this.fn); }, this.intervalMs);
    } else if (typeof setInterval !== "undefined") {
      this.timer = setInterval(() => { safeCall(this.fn); }, this.intervalMs);
    }
    safeCall(this.fn);
    return true;
  }

  stop() {
    if (!this.running) return false;
    this.running = false;
    try {
      if (this.timer !== null && this.deps.clearInterval) this.deps.clearInterval(this.timer);
      else if (typeof clearInterval !== "undefined") clearInterval(this.timer);
    } catch (e) {}
    this.timer = null;
    return true;
  }
}

// ---------------------------------------------------------------------------
// Target selection — pure math for aim assist. Pure functions, no globals.
// Entities: { id, x, y, hp, maxHp, alive, team }
// player:   { x, y, aimX, aimY, team, fov }
// ---------------------------------------------------------------------------
function distSq(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Returns candidate list filtered to alive enemies inside FOV and validity gates.
function selectTargets(player, entities, fov, team) {
  const out = [];
  if (!player || !Array.isArray(entities)) return out;
  const fovSq = (Number(fov) > 0 ? Number(fov) : 20) ** 2;
  const aimAngle = Math.atan2((player.aimY || 0) - player.y, (player.aimX || 0) - player.x);
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (!e || !e.alive) continue;
    if (e.id === player.id) continue;
    if (e.team !== undefined && player.team !== undefined && e.team === player.team) continue;
    const d2 = distSq(player, e);
    if (d2 > fovSq || d2 === 0) continue;
    const angle = Math.atan2(e.y - player.y, e.x - player.x);
    const diff = Math.abs(normalizeAngle(angle - aimAngle));
    out.push({ entity: e, distSq: d2, angleDiff: diff, angle: angle, valid: true });
  }
  return out;
}

// Priority: 0 nearest, 1 lowest HP, 2 smallest angle offset.
function pickTarget(candidates, priority) {
  if (!candidates || !candidates.length) return null;
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    if (priority === 1) {
      if (c.entity.hp < best.entity.hp) best = c;
    } else if (priority === 2) {
      if (c.angleDiff < best.angleDiff ||
          (c.angleDiff === best.angleDiff && c.distSq < best.distSq)) best = c;
    } else {
      if (c.distSq < best.distSq) best = c;
    }
  }
  return best;
}

// Smooth aim: returns new aim point, clamped turn rate, no overshoot.
function stepAim(player, target, smoothness, maxStep) {
  if (!player || !target) return null;
  const sx = Number(player.aimX);
  const sy = Number(player.aimY);
  const curX = isFinite(sx) ? sx : player.x;
  const curY = isFinite(sy) ? sy : player.y;
  const t = clampNumber(smoothness, 0, 100, 50) / 100;
  const step = clampNumber(maxStep, 0.01, 10, 1) * (0.15 + t * 0.85);
  const dx = target.x - curX;
  const dy = target.y - curY;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len <= 0.0001) return { aimX: target.x, aimY: target.y };
  const move = Math.min(step, len);
  return { aimX: curX + (dx / len) * move, aimY: curY + (dy / len) * move };
}

// Linear lead only; clamps lead time so prediction never overshoots wildly.
function predictPoint(target, targetVel, travelTime, maxLead) {
  if (!target || !targetVel) return { x: target ? target.x : 0, y: target ? target.y : 0 };
  const t = clampNumber(travelTime, 0, 2, 0.2);
  const lim = clampNumber(maxLead, 0, 50, 10);
  let px = (targetVel.x || 0) * t;
  let py = (targetVel.y || 0) * t;
  const len = Math.sqrt(px * px + py * py);
  if (len > lim && len > 0) { px = px / len * lim; py = py / len * lim; }
  return { x: target.x + px, y: target.y + py };
}

// ---------------------------------------------------------------------------
// FeatureBridge — connects config handler to feature implementation callbacks.
// Each feature implementation only registers callbacks; this enforces validity.
// ---------------------------------------------------------------------------
class FeatureKernel {
  constructor(config) {
    this.config = config;
    this.kernels = {};
    this.hookManager = new HookManager();
    this.tickers = {};
    this.enabled = {};
  }

  define(id, impl) {
    if (!impl) return false;
    this.kernels[id] = impl;
    this.config.registerHandler(id, (enabled) => {
      this.enabled[id] = !!enabled;
      if (enabled) {
        if (typeof impl.enable === "function") safeCall(impl.enable, this);
        if (typeof impl.tick === "function" && !this.tickers[id]) {
          const t = new Ticker(impl.interval || 100, () => {
            if (this.enabled[id] && !this.disposed) safeCall(impl.tick, this);
          });
          this.tickers[id] = t;
          t.start();
        }
      } else {
        const t = this.tickers[id];
        if (t) { t.stop(); delete this.tickers[id]; }
        if (typeof impl.disable === "function") safeCall(impl.disable, this);
      }
    });
    return true;
  }

  setEnabled(id, enabled) { return this.config.setEnabled(id, !!enabled); }

  dispose() {
    this.disposed = true;
    for (const id of Object.keys(this.tickers)) {
      try { this.tickers[id].stop(); } catch (e) {}
    }
    this.tickers = {};
    for (const id of Object.keys(this.kernels)) {
      const impl = this.kernels[id];
      if (impl && typeof impl.disable === "function") safeCall(impl.disable, this);
    }
    this.hookManager.detachAll();
  }
}

const lemodcore = {
  HookManager: HookManager,
  Ticker: Ticker,
  FeatureKernel: FeatureKernel,
  target: {
    selectTargets: selectTargets,
    pickTarget: pickTarget,
    stepAim: stepAim,
    predictPoint: predictPoint,
    normalizeAngle: normalizeAngle,
    distSq: distSq
  },
  utils: { clampNumber: clampNumber, safeCall: safeCall }
};

if (typeof module !== "undefined" && module.exports) module.exports = lemodcore;
if (typeof globalThis !== "undefined") globalThis.LeModCore = lemodcore;
