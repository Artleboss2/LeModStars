const fs = require("fs");
const path = require("path");
const vm = require("vm");

const combatPath = path.join(__dirname, "..", "combat.js");
const code = fs.readFileSync(combatPath, "utf8");
const sandbox = { console, Math, Number, isFinite, module: { exports: {} } };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: combatPath });
const C = sandbox.module.exports;

let failed = 0;
function check(name, cond) {
  if (cond) console.log("ok   " + name);
  else { failed++; console.error("FAIL " + name); }
}

const self = { ptr: "self", id: "self", team: 0, x: 0, y: 0, hp: 100, alive: true };
const actors = [
  self,
  { id: "a", team: 1, x: 500, y: 0, hp: 100, alive: true },
  { id: "b", team: 1, x: 200, y: 0, hp: 20, alive: true },
  { id: "c", team: 1, x: 900, y: 0, hp: 80, alive: true },
  { id: "d", team: 1, x: 50, y: 0, hp: 5, alive: false },
  { id: "e", team: 0, x: 100, y: 0, hp: 10, alive: true }
];

check("nearest priority picks b", C.pickAimTarget(self, actors, { range: 1000, priority: 0 }).id === "b");
check("lowest hp priority picks b", C.pickAimTarget(self, actors, { range: 1000, priority: 1 }).id === "b");
check("range excludes far targets", C.pickAimTarget(self, actors, { range: 100, priority: 0 }) === null);
check("dead and own-team filtered", C.pickAimTarget(self, actors, { range: 1000, priority: 1 }).id !== "d" && C.pickAimTarget(self, actors, { range: 1000, priority: 1 }).id !== "e");

const smallAngle = C.pickAimTarget(self, actors, { range: 1000, priority: 2 }, { x: 1, y: 0 });
check("smallest angle priority works", smallAngle.id === "b");

const lockCfg = { range: 1000, priority: 0, currentTargetId: "a", switchLockUntil: 9999999999999, now: Date.now() };
check("hysteresis keeps current target", C.pickAimTarget(self, actors, lockCfg).id === "a");

const target = { x: 500, y: 0, vx: 0, vy: 200 };
const lead = C.predictAimPoint(self, target, 1000, { lead: 0.5, maxLead: 1000 });
check("prediction leads a moving target", lead.x === 500 && lead.y > 0 && lead.y < 100);

const clamped = C.predictAimPoint(self, { x: 10, y: 0, vx: 0, vy: 99999 }, 100, { lead: 1, maxLead: 120 });
check("prediction clamps lead", Math.abs(clamped.y) <= 120.0001);

const dir = C.aimDirection(self, { x: 0, y: 100 }, 0, Math.random);
check("aim direction points along +y", Math.abs(dir.x) < 1e-6 && dir.y === 1);

const jitter = C.aimDirection(self, { x: 100, y: 0 }, 0.2, () => 0.5);
check("jitter stays bounded", Math.hypot(jitter.x, jitter.y) > 0.999 && Math.hypot(jitter.x, jitter.y) < 1.001 && jitter.x < 1);

// projectile heading straight at self
const proj = { x: -500, y: 0, vx: 1000, vy: 0, team: 1 };
const dodge = C.computeDodge(self, [proj], { radius: 220, horizon: 0.9 });
check("dodge triggers on incoming projectile", dodge && dodge.count === 1);
check("dodge moves perpendicular", dodge && Math.abs(dodge.x) < 1e-6 && Math.abs(dodge.y) === 1);

const missProj = { x: -500, y: 400, vx: 1000, vy: 0, team: 1 };
check("dodge ignores non-colliding projectile", C.computeDodge(self, [missProj], { radius: 220, horizon: 0.9 }) === null);

const allyProj = { x: -500, y: 0, vx: 1000, vy: 0, team: 0 };
check("dodge ignores own-team projectile", C.computeDodge(self, [allyProj], { radius: 220, horizon: 0.9 }) === null);

const enemy = { team: 1, x: 300, y: 0, vx: -500, vy: 0, alive: true };
const ed = C.computeEnemyDodge(self, [enemy], { enemyRange: 750 });
check("enemy aim fallback strafes", ed && Math.abs(ed.x) < 1e-6 && Math.abs(ed.y) === 1);

const behind = { team: 1, x: -300, y: 0, vx: -500, vy: 0, alive: true };
check("enemy not facing us does not trigger", C.computeEnemyDodge(self, [behind], { enemyRange: 750 }) === null);

check("clampNum works", C.clampNum(5, 0, 3) === 3 && C.clampNum(-1, 0, 3) === 0 && Number.isNaN(C.clampNum(NaN, 0, 3)));

console.log(failed === 0 ? "ALL PASS" : failed + " FAILED");
process.exit(failed === 0 ? 0 : 1);
