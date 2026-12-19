const fs = require("fs");
const path = require("path");
const vm = require("vm");

const corePath = path.join(__dirname, "..", "core.js");
const code = fs.readFileSync(corePath, "utf8");
const sandbox = { console, Math, Number, isFinite, Date, module: { exports: {} } };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: corePath });
const core = sandbox.module.exports;

let failed = 0;
function check(name, cond) {
  if (cond) console.log("ok   " + name);
  else { failed++; console.error("FAIL " + name); }
}

// --- target selection ---
const player = { id: 1, team: 0, x: 0, y: 0, aimX: 10, aimY: 0 };
const enemies = [
  { id: 2, team: 1, x: 5, y: 0, hp: 100, alive: true },
  { id: 3, team: 1, x: 8, y: 8, hp: 20, alive: true },
  { id: 4, team: 1, x: 3, y: 0, hp: 80, alive: true },
  { id: 5, team: 0, x: 2, y: 0, hp: 10, alive: true },
  { id: 6, team: 1, x: 4, y: 0, hp: 50, alive: false }
];
const candidates = core.target.selectTargets(player, enemies, 20);
check("selects only alive enemies", candidates.length === 3 && candidates.every(c => c.entity.id !== 1 && c.entity.id !== 5 && c.entity.id !== 6));
check("fov clamps", core.target.selectTargets(player, enemies, 6).length === 2);

const nearest = core.target.pickTarget(candidates, 0);
check("priority 0 nearest", nearest.entity.id === 4);
const lowest = core.target.pickTarget(candidates, 1);
check("priority 1 lowest HP", lowest.entity.id === 3);
const angle = core.target.pickTarget(candidates, 2);
check("priority 2 smallest angle", angle.entity.id === 4);

// --- aim smoothing ---
const stepped = core.target.stepAim(player, { x: 10, y: 0 }, 50, 1);
check("stepAim returns finite point", stepped && isFinite(stepped.aimX) && isFinite(stepped.aimY));
check("stepAim moves toward target", stepped.aimX > 0 && stepped.aimX <= 10);
check("stepAim never overshoots", core.target.stepAim({ x: 0, y: 0, aimX: 9.9, aimY: 0 }, { x: 10, y: 0 }, 100, 5).aimX === 10);
check("stepAim max turn rate", core.target.stepAim({ x: 0, y: 0, aimX: 0, aimY: 0 }, { x: 10, y: 0 }, 50, 1).aimX <= 1.001);

// --- prediction ---
const pred = core.target.predictPoint({ x: 10, y: 0 }, { x: 100, y: 0 }, 0.2, 10);
check("predictPoint clamps lead", pred.x === 20 && pred.y === 0);
const pred2 = core.target.predictPoint({ x: 10, y: 0 }, { x: 1, y: 1 }, 1, 10);
check("predictPoint small lead", Math.abs(pred2.x - 11) < 1e-9 && Math.abs(pred2.y - 1) < 1e-9);

// --- utils ---
check("clampNumber handles NaN", core.utils.clampNumber("x", 0, 10, 5) === 5);
check("clampNumber clamps", core.utils.clampNumber(50, 0, 10, 5) === 10);

// --- HookManager with mock interceptor ---
let attached = 0, detached = 0;
const mockInterceptor = {
  attach(addr, cb) {
    if (typeof addr !== "number" || !cb || typeof cb.onEnter !== "function") throw new Error("bad args");
    attached++;
    return { detach() { detached++; } };
  }
};
const hm = new core.HookManager({ interceptor: mockInterceptor });
const h1 = hm.attach("0xdeadbeef", { onEnter() {} });
check("hook attaches at hex address", h1 && attached === 1 && hm.count() === 1);
check("hook rejects invalid address", hm.attach("nope", { onEnter() {} }) === null);
check("hook detaches", hm.detach(h1) === true && detached === 1 && hm.count() === 0);
const h2 = hm.attach("0x1000", { onEnter() {} }, "enter");
const h3 = hm.attach("0x2000", { onEnter() {} }, "enter");
check("detachAll removes all", hm.detachAll() === 2 && attached === 3 && detached === 3 && hm.count() === 0);

// --- Ticker ---
let tickCount = 0;
let intervalFn = null, cleared = 0;
const tk = new core.Ticker(100, () => { tickCount++; }, {
  setInterval(fn) { intervalFn = fn; return 42; },
  clearInterval() { cleared++; }
});
tk.start();
check("ticker starts and runs immediately", tickCount === 1 && tk.running === true && typeof intervalFn === "function");
intervalFn();
check("ticker interval fires", tickCount === 2);
tk.stop();
check("ticker stops and clears interval", tk.running === false && cleared === 1 && tk.start() === true);
tk.stop();

// --- FeatureKernel ---
let enabledCalls = 0, disabledCalls = 0, ticked = 0;
let handler = null;
const mockConfig = {
  registerHandler(id, fn) { handler = fn; return true; },
  setEnabled(id, b) { if (handler) handler(b); return true; }
};
const fk = new core.FeatureKernel(mockConfig);
fk.define("demo.feature", {
  interval: 50,
  enable() { enabledCalls++; },
  disable() { disabledCalls++; },
  tick() { ticked++; }
});
check("kernel registers handler", typeof handler === "function");
handler(true);
check("kernel enable callback fires", enabledCalls === 1 && ticked >= 1);
handler(false);
check("kernel disable callback fires", disabledCalls === 1);
handler(true);
handler(false);
check("kernel disable idempotent", disabledCalls === 2);
fk.dispose();
check("kernel dispose removes tickers", fk.tickers && Object.keys(fk.tickers).length === 0);

console.log(failed === 0 ? "ALL PASS" : failed + " FAILED");
process.exit(failed === 0 ? 0 : 1);
