// combat.js — pure math for aimbot + autododge (host-testable, no Frida calls).

'use strict';

function clampNum(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function dist2(ax, ay, bx, by) {
  const dx = ax - bx, dy = ay - by;
  return dx * dx + dy * dy;
}

// Deterministic-friendly RNG; caller can pass Math.random for humanization.
function randRange(rng, lo, hi) { return lo + (hi - lo) * rng(); }

function randInt(rng, lo, hi) { return Math.floor(randRange(rng, lo, hi + 1)); }

// Pick the best enemy: alive, not own team, inside range. Priority:
// 0 nearest, 1 lowest hp, 2 smallest angle from current aim direction.
function pickAimTarget(self, actors, cfg, currentAim) {
  const range = cfg.range || 900;
  const rangeSq = range * range;
  const now = cfg.now || 0;
  const switchLock = cfg.switchLockMs || 0;
  const currentId = cfg.currentTargetId;
  const candidates = [];
  for (const a of actors) {
    if (!a || !a.alive) continue;
    if (a.team === self.team) continue;
    if (a === self || (a.ptr && self.ptr && a.ptr === self.ptr)) continue;
    const d2 = dist2(a.x, a.y, self.x, self.y);
    if (d2 > rangeSq || d2 < 1) continue;
    let angle = 0;
    if (currentAim) {
      const dx = a.x - self.x, dy = a.y - self.y;
      const dot = dx * currentAim.x + dy * currentAim.y;
      const len = Math.sqrt(d2) * Math.max(1e-6, Math.hypot(currentAim.x, currentAim.y));
      angle = Math.acos(clampNum(dot / len, -1, 1));
    }
    candidates.push({ actor: a, d2, hp: a.hp > 0 ? a.hp : 1, angle });
  }
  if (!candidates.length) return null;
  // Small hysteresis: keep current target briefly if still valid and close in score.
  if (currentId !== undefined && currentId !== null && now < (cfg.switchLockUntil || 0)) {
    const kept = candidates.find(c => c.actor.id === currentId);
    if (kept) return kept.actor;
  }
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    if (cfg.priority === 1) {
      if (c.hp < best.hp || (c.hp === best.hp && c.d2 < best.d2)) best = c;
    } else if (cfg.priority === 2) {
      if (c.angle < best.angle || (c.angle === best.angle && c.d2 < best.d2)) best = c;
    } else {
      if (c.d2 < best.d2) best = c;
    }
  }
  return best.actor;
}

// Linear lead with a hard clamp, for projectiles with finite travel speed.
function predictAimPoint(self, target, projectileSpeed, cfg) {
  const lead = cfg && cfg.lead !== undefined ? cfg.lead : 0.75;
  const maxLead = cfg && cfg.maxLead !== undefined ? cfg.maxLead : 320;
  const vx = target.vx || 0, vy = target.vy || 0;
  if (!projectileSpeed || projectileSpeed <= 1 || (!vx && !vy)) {
    return { x: target.x, y: target.y };
  }
  const dx = target.x - self.x, dy = target.y - self.y;
  const t = Math.sqrt(dx * dx + dy * dy) / projectileSpeed * lead;
  let px = vx * t, py = vy * t;
  const len = Math.hypot(px, py);
  if (len > maxLead) { px = px / len * maxLead; py = py / len * maxLead; }
  return { x: target.x + px, y: target.y + py };
}

// Aim direction unit vector with human jitter (radians). World y-up -> screen y-down.
function aimDirection(self, point, jitterRad, rng) {
  let dx = point.x - self.x, dy = point.y - self.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-3)) return { x: 0, y: -1, angle: 0 };
  dx /= len; dy /= len;
  if (jitterRad && jitterRad > 0) {
    const a = (rng ? rng() : Math.random()) * Math.PI * 2;
    const r = Math.sqrt(rng ? rng() : Math.random()) * jitterRad;
    const ca = Math.cos(r), sa = Math.sin(r);
    const nx = dx * ca - dy * sa;
    const ny = dx * sa + dy * ca;
    dx = nx; dy = ny;
  }
  return { x: dx, y: dy, angle: Math.atan2(dy, dx) };
}

// Predict closest approach of a projectile (p, v) to self; return threat info.
function projectileThreat(self, p, cfg) {
  const radius = cfg.radius || 220;
  const horizon = cfg.horizon || 0.9;
  const vx = p.vx || 0, vy = p.vy || 0;
  const speed = Math.hypot(vx, vy);
  if (speed < 50) return null;
  const rx = self.x - p.x, ry = self.y - p.y;
  const t = (rx * vx + ry * vy) / (speed * speed);
  if (t < 0 || t > horizon) return null;
  const cx = p.x + vx * t, cy = p.y + vy * t;
  const miss = Math.hypot(self.x - cx, self.y - cy);
  if (miss > radius) return null;
  // Direction perpendicular to the projectile path, away from its line.
  let px = -vy / speed, py = vx / speed;
  const side = (self.x - p.x) * px + (self.y - p.y) * py;
  if (side < 0) { px = -px; py = -py; }
  return { t, miss, speed, x: px, y: py };
}

// Aggregate dodge vector from projectiles. Returns {x,y,urgent} unit-ish vector.
function computeDodge(self, projectiles, cfg) {
  let dx = 0, dy = 0, urgent = 0, count = 0;
  for (const p of projectiles) {
    if (p.team === self.team) continue;
    const th = projectileThreat(self, p, cfg);
    if (!th) continue;
    const w = 1 / Math.max(0.08, th.t);
    dx += th.x * w; dy += th.y * w;
    urgent = Math.max(urgent, 1 - th.t / (cfg.horizon || 0.9));
    count++;
  }
  if (!count) return null;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return { x: dx / len, y: dy / len, urgent, count };
}

// Enemy-aim fallback when projectile tracking is unavailable: enemies close and
// facing toward us generate a perpendicular strafe.
function computeEnemyDodge(self, actors, cfg) {
  const range = cfg.enemyRange || 750;
  let dx = 0, dy = 0, urgent = 0, count = 0;
  for (const a of actors) {
    if (!a || !a.alive || a.team === self.team) continue;
    const ax = self.x - a.x, ay = self.y - a.y;
    const d = Math.hypot(ax, ay);
    if (d < 1 || d > range) continue;
    // enemy aim/facing vector (vx,vy are velocities; use facing if provided)
    const fx = a.aimX !== undefined ? a.aimX : (a.vx || -ax);
    const fy = a.aimY !== undefined ? a.aimY : (a.vy || -ay);
    const fl = Math.hypot(fx, fy) || 1;
    const dot = (fx * ax + fy * ay) / (fl * d);
    if (dot < 0.55) continue;
    let px = -ay / d, py = ax / d;
    const side = (self.x - a.x) * px + (self.y - a.y) * py;
    if (side < 0) { px = -px; py = -py; }
    dx += px; dy += py;
    urgent = Math.max(urgent, 1 - d / range);
    count++;
  }
  if (!count) return null;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return { x: dx / len, y: dy / len, urgent, count };
}

var LeModCombat = {
  clampNum, dist2, randRange, randInt,
  pickAimTarget, predictAimPoint, aimDirection,
  projectileThreat, computeDodge, computeEnemyDodge
};

if (typeof module !== 'undefined' && module.exports) module.exports = LeModCombat;
if (typeof globalThis !== 'undefined') globalThis.LeModCombat = LeModCombat;
