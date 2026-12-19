const fs = require("fs");
const path = require("path");
const vm = require("vm");

const agentPath = path.join(__dirname, "..", "agent.js");
const code = fs.readFileSync(agentPath, "utf8");

function loadAgent(extra) {
  const sandbox = Object.assign({
    rpc: { exports: {} },
    console: { log() {} },
  }, extra || {});
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: agentPath });
  return sandbox.rpc.exports;
}

let failed = 0;
function check(name, cond) {
  if (cond) console.log("ok   " + name);
  else { failed++; console.error("FAIL " + name); }
}

const api = loadAgent();

const init = api.init();
check("init returns schema version", init.version === 1);
check("catalog has entries", init.features >= 55);

const features = JSON.parse(api.listFeatures());
check("features are objects with id/title/status", features.length === init.features && features.every(f => f.id && f.title && f.type && f.status));
check("v0.2 menu/hud marked ready", features.filter(f => ["ui.menu", "ui.sliders", "ui.button", "ui.opacity", "hud.fps", "hud.timer"].includes(f.id)).every(f => f.status === "ready"));

check("unknown id rejected", api.setEnabled("nope", true) === false);
check("bool toggle works", api.setEnabled("esp.outlines", true) === true);
let state = JSON.parse(api.getState());
check("toggle persisted in state", state.enabled["esp.outlines"] === true);

check("set slider value", api.setValue("aim.fov", 55) === true);
state = JSON.parse(api.getState());
check("slider value stored", state.values["aim.fov"] === 55);

api.setValue("aim.fov", 9999);
state = JSON.parse(api.getState());
check("slider clamped to max", state.values["aim.fov"] === 100);

api.setValue("aim.fov", "lol");
check("non-number slider rejected", api.setValue("aim.fov", "lol") === false);

api.setEnabled("esp.outlines", false);
state = JSON.parse(api.getState());
check("toggle off", state.enabled["esp.outlines"] === false);

api.reset();
state = JSON.parse(api.getState());
check("reset restores defaults", state.enabled["esp.outlines"] === false && state.values["aim.fov"] === 60);
check("menu default on", state.enabled["ui.menu"] === true);
check("fps/timer defaults on", state.enabled["hud.fps"] === true && state.enabled["hud.timer"] === true);

check("save/reload works", api.save() === true && api.reload() === true);

check("openMenu sets ui.menu true", api.openMenu() === true && JSON.parse(api.getState()).enabled["ui.menu"] === true);
check("closeMenu sets ui.menu false", api.closeMenu() === true && JSON.parse(api.getState()).enabled["ui.menu"] === false);

const status = JSON.parse(api.runtimeStatus());
check("runtimeStatus has expected fields", typeof status.menuAvailable === "boolean" && typeof status.visible === "boolean" && typeof status.uptimeMs === "number");
check("no ObjC => menu unavailable without crash", status.menuAvailable === false);
check("uptime is a number", typeof api.uptimeMs() === "number");
check("unload does not throw", api.unload() === true);
check("init again after unload works", api.init().version === 1);

console.log(failed === 0 ? "ALL PASS" : failed + " FAILED");
process.exit(failed === 0 ? 0 : 1);
