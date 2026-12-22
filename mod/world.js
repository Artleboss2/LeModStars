// world.js — read-only runtime resolver for actors and fast-moving objects.
// Finds the live actor table by shape, then reads team/position/hp without writes or hooks.

'use strict';

var LeModWorld = (function () {
  const C = {
    mapHalf: 20000.0,
    structSpan: 0x240,
    minActors: 2,
    sweepByteBudget: 24 << 20,
    slotBudget: 350000,
    maxRangeBytes: 16 << 20,
    maxTable: 4096,
    maxObjectsPerFrame: 1200
  };

  const S = {
    resolved: false,
    lastAttempt: 0,
    lastError: '',
    tableBase: null,
    tableCap: 0,
    posX: 0,
    posY: 4,
    teamOff: 0x40,
    hpOff: null,
    deadOff: null,
    selfPtr: null,
    selfTeam: 0,
    actorSet: {},
    actors: [],
    projectiles: [],
    track: {},
    screens: { w: 390, h: 844 },
    objectsSeen: 0
  };

  function inMap(v) { return isFinite(v) && v > -C.mapHalf && v < C.mapHalf; }

  function readable(p) {
    try { return !!Process.findRangeByAddress(p); } catch (e) { return false; }
  }

  function readU8(p, off) { try { return p.add(off).readU8(); } catch (e) { return 255; } }
  function readF32(p, off) { try { return p.add(off).readFloat(); } catch (e) { return NaN; } }

  function findActorShapes() {
    const byOffset = new Map();
    let byteBudget = C.sweepByteBudget;
    let slotsLeft = C.slotBudget;
    let ranges;
    try { ranges = Process.enumerateRanges('rw-'); } catch (e) { ranges = []; }
    for (const r of ranges) {
      if (byteBudget <= 0 || slotsLeft <= 0) break;
      if (r.size < 0x100 || r.size > C.maxRangeBytes) continue;
      const span = Math.min(r.size, 4 << 20, byteBudget);
      byteBudget -= span;
      const slots = Math.min(Math.floor(span / 8), slotsLeft);
      slotsLeft -= slots;
      for (let i = 0; i < slots; i++) {
        const slotAddr = r.base.add(i * 8);
        let p;
        try { p = slotAddr.readPointer(); } catch (e) { continue; }
        if (p.isNull() || p.compare(r.base) >= 0 && p.compare(r.base.add(r.size)) < 0) continue;
        const range = Process.findRangeByAddress(p);
        if (!range || !range.protection || range.protection.indexOf('r') < 0) continue;
        let head;
        try { head = p.readByteArray(0x180); } catch (e) { continue; }
        if (!head) continue;
        const f = new Float32Array(head);
        for (let off = 16; off + 8 <= 0x180; off += 4) {
          const x = f[off >> 2], y = f[(off >> 2) + 1];
          if (!inMap(x) || !inMap(y)) continue;
          if (Math.abs(x) < 1e-3 || Math.abs(y) < 1e-3) continue;
          // reject wild magnitude pairs that are not game coordinates
          if (Math.abs(x) > 9000 || Math.abs(y) > 9000) continue;
          let arr = byOffset.get(off);
          if (!arr) { arr = []; byOffset.set(off, arr); }
          if (arr.length < 300) arr.push({ slotAddr, actor: p, x, y });
          break;
        }
      }
    }
    return byOffset;
  }

  function pickPosition(shapes) {
    let best = null;
    for (const [off, hits] of shapes) {
      // distinct actor pointers
      const uniq = {};
      let count = 0;
      for (const h of hits) {
        const k = h.actor.toString();
        if (!uniq[k]) { uniq[k] = 1; count++; }
      }
      if (count < C.minActors) continue;
      if (!best || count > best.count) best = { off, count, hits };
    }
    return best;
  }

  function extendTable(hits) {
    // Find the contiguous pointer array that holds the actor slots.
    const slotSet = {};
    for (const h of hits) slotSet[h.slotAddr.toString()] = h.actor;
    const keys = Object.keys(slotSet).map(k => ptr(k));
    if (!keys.length) return null;
    let min = keys[0], max = keys[0];
    for (const a of keys) {
      if (a.compare(min) < 0) min = a;
      if (a.compare(max) > 0) max = a;
    }
    const looksPtr = (addr) => {
      let p;
      try { p = addr.readPointer(); } catch (e) { return false; }
      if (p.isNull() || p.compare(ptr('0x1000')) < 0) return false;
      const range = Process.findRangeByAddress(p);
      if (!range || range.protection.indexOf('r') < 0) return false;
      try { return range.size >= 0x40; } catch (e) { return false; }
    };
    let start = min, back = 0;
    while (back < 2048 && looksPtr(start.sub(8))) { start = start.sub(8); back++; }
    let end = max, fwd = 0, misses = 0;
    while (fwd < C.maxTable) {
      const next = end.add(8);
      if (looksPtr(next)) { end = next; fwd++; misses = 0; }
      else { misses++; if (misses > 2) break; end = next; fwd++; }
    }
    const cap = Math.min(C.maxTable, Math.floor(end.sub(start).toInt32() / 8) + 1);
    return { base: start, cap };
  }

  function detectTeamOff(actorPtrs) {
    const test = (off) => {
      const vals = [];
      for (const p of actorPtrs) {
        const v = readU8(p, off);
        if (v > 3) return null;
        vals.push(v);
      }
      const distinct = {};
      for (const v of vals) distinct[v] = (distinct[v] || 0) + 1;
      const d = Object.keys(distinct).length;
      if (d < 2 || d > 3) return null;
      // prefer a balanced split (two teams) and low offset
      const counts = Object.values(distinct);
      const minCount = Math.min.apply(null, counts);
      return { off, score: d * 10 + minCount, vals };
    };
    let best = test(0x40);
    if (best) return best;
    for (let off = 0x20; off <= 0x140; off += 4) {
      const t = test(off);
      if (t && (!best || t.score > best.score)) best = t;
    }
    return best;
  }

  function detectHpOff(actorPtrs, posOff) {
    for (let off = 0x50; off <= 0x140; off += 4) {
      if (off === posOff || off === posOff + 4 || off === posOff - 4) continue;
      let good = true, any = false, distinct = {};
      for (const p of actorPtrs) {
        const v = readF32(p, off);
        if (!(v >= 0 && v <= 300000)) { good = false; break; }
        if (v > 0) any = true;
        distinct[Math.round(v)] = 1;
      }
      if (good && any && Object.keys(distinct).length >= 2) return off;
    }
    return null;
  }

  function detectDeadOff(actorPtrs) {
    let sawDead = false, sawAlive = false;
    for (const p of actorPtrs) {
      const v = readU8(p, 0xd0);
      if (v === 1) sawDead = true;
      else if (v === 0) sawAlive = true;
      else return null;
    }
    return (sawDead && sawAlive) ? 0xd0 : null;
  }

  function screenSize() {
    try {
      const win = globalThis.LeModTouch && globalThis.LeModTouch.findGameWindow
        ? globalThis.LeModTouch.findGameWindow()
        : ObjC.classes.UIApplication.sharedApplication().keyWindow();
      if (win) {
        const b = win.bounds();
        if (b.size.width > 100 && b.size.height > 100) {
          S.screens = { w: b.size.width, h: b.size.height };
        }
      }
    } catch (e) {}
    return S.screens;
  }

  function resolve(force) {
    if (S.resolved && !force) return true;
    const now = Date.now();
    if (!force && now - S.lastAttempt < 2500) return false;
    S.lastAttempt = now;
    S.lastError = '';
    try {
      const shapes = findActorShapes();
      const pos = pickPosition(shapes);
      if (!pos) { S.lastError = 'no actors (not in a match?)'; return false; }
      const table = extendTable(pos.hits);
      if (!table) { S.lastError = 'actor table not found'; return false; }
      // collect distinct actors from hits
      const seen = {};
      const actorPtrs = [];
      for (const h of pos.hits) {
        const k = h.actor.toString();
        if (!seen[k]) { seen[k] = 1; actorPtrs.push(h.actor); }
      }
      const team = detectTeamOff(actorPtrs);
      S.posX = pos.off;
      S.posY = pos.off + 4;
      S.teamOff = team ? team.off : 0x40;
      S.hpOff = detectHpOff(actorPtrs, pos.off);
      S.deadOff = detectDeadOff(actorPtrs);
      S.tableBase = table.base;
      S.tableCap = table.cap;
      S.actorSet = seen;
      S.resolved = true;
      screenSize();
      return true;
    } catch (e) {
      S.lastError = String(e && e.message ? e.message : e);
      return false;
    }
  }

  function classify(p, now) {
    const x = readF32(p, S.posX), y = readF32(p, S.posY);
    if (!inMap(x) || !inMap(y) || (Math.abs(x) < 1e-3 && Math.abs(y) < 1e-3)) return null;
    const team = readU8(p, S.teamOff);
    if (team > 3) return null;
    const hp = S.hpOff !== null ? readF32(p, S.hpOff) : 0;
    const dead = S.deadOff !== null ? readU8(p, S.deadOff) : 0;
    const k = p.toString();
    let rec = S.track[k];
    if (rec) {
      const dt = (now - rec.t) / 1000;
      if (dt > 0.004 && dt < 1) {
        rec.vx = (x - rec.x) / dt;
        rec.vy = (y - rec.y) / dt;
      }
      rec.x = x; rec.y = y; rec.t = now;
    } else {
      rec = { x, y, vx: 0, vy: 0, t: now, born: now };
      S.track[k] = rec;
    }
    return { ptr: k, x, y, vx: rec.vx, vy: rec.vy, team, hp, dead, alive: dead !== 1 };
  }

  function read() {
    if (!S.resolved) return { ok: false, actors: [], projectiles: [], self: null, error: S.lastError };
    const now = Date.now();
    const actors = [];
    const projectiles = [];
    let self = null;
    let count = 0;
    for (let i = 0; i < S.tableCap && count < C.maxObjectsPerFrame; i++) {
      let p;
      try { p = S.tableBase.add(i * 8).readPointer(); } catch (e) { continue; }
      if (p.isNull()) continue;
      const range = Process.findRangeByAddress(p);
      if (!range || range.protection.indexOf('r') < 0) continue;
      const isActor = !!S.actorSet[p.toString()];
      // Only actors and unknown candidates near the same struct size are inspected.
      if (!isActor) {
        // fast reject: team byte must be plausible and position must be in-map
        if (readU8(p, S.teamOff) > 3) continue;
      }
      count++;
      const rec = classify(p, now);
      if (!rec) continue;
      if (isActor) {
        rec.id = p.toString();
        rec.ptr = p.toString();
        actors.push(rec);
        if (S.selfPtr && rec.ptr === S.selfPtr) self = rec;
      } else {
        const speed = Math.hypot(rec.vx, rec.vy);
        if (speed > 350) projectiles.push(rec);
      }
    }
    S.actors = actors;
    S.projectiles = projectiles;
    S.objectsSeen = count;
    if (!self && actors.length) {
      // own team is team 0 in practice; fall back to nearest map centre.
      let best = null, bestD = Infinity;
      for (const a of actors) {
        if (a.team !== 0) continue;
        const d = a.x * a.x + a.y * a.y;
        if (d < bestD) { bestD = d; best = a; }
      }
      if (!best) {
        for (const a of actors) {
          const d = a.x * a.x + a.y * a.y;
          if (d < bestD) { bestD = d; best = a; }
        }
      }
      self = best;
      if (self) S.selfPtr = self.ptr;
    }
    S.selfTeam = self ? self.team : 0;
    return { ok: true, actors, projectiles, self, screen: S.screens };
  }

  function status() {
    return {
      resolved: S.resolved,
      error: S.lastError,
      tableCap: S.tableCap,
      posX: S.posX,
      posY: S.posY,
      teamOff: S.teamOff,
      hpOff: S.hpOff,
      deadOff: S.deadOff,
      actors: S.actors.length,
      projectiles: S.projectiles.length,
      objects: S.objectsSeen
    };
  }

  function reset() {
    S.resolved = false;
    S.lastAttempt = 0;
    S.lastError = '';
    S.tableBase = null;
    S.tableCap = 0;
    S.actorSet = {};
    S.track = {};
    S.selfPtr = null;
    S.actors = [];
    S.projectiles = [];
  }

  return { resolve, read, status, reset, screenSize };
})();

if (typeof globalThis !== 'undefined') globalThis.LeModWorld = LeModWorld;
