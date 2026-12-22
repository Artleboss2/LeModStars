const fs = require("fs");
const path = require("path");
const vm = require("vm");

const bundlePath = path.join(__dirname, "..", "..", "build", "agent.js");
const code = fs.readFileSync(bundlePath, "utf8");
const sandbox = {
  rpc: { exports: {} },
  console: { log() {} },
  setInterval, clearInterval, setTimeout, clearTimeout
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: bundlePath });
const api = sandbox.rpc.exports;

let failed = 0;
function check(name, cond) {
  if (cond) console.log("ok   " + name);
  else { failed++; console.error("FAIL " + name); }
}

const init = api.init();
check("bundle init", init.version === 1 && init.features === 15);
const runtime = JSON.parse(api.runtimeStatus());
check("runtime has core attached", runtime.core === true);
const core = JSON.parse(api.coreStatus());
check("core bundled", core.bundled === true && core.coreReady === true);
check("core reports no hooks yet", core.activeHooks === 0);
const server = JSON.parse(api.serverInfo());
check("server info is local and client-side only", server.clientSideOnly === true && server.officialClient === false);
check("world module bundled", typeof sandbox.LeModWorld !== "undefined" && typeof sandbox.LeModTouch !== "undefined" && typeof sandbox.LeModCombat !== "undefined");
const features = JSON.parse(api.listFeatures());
check("catalog intact in bundle", features.length === init.features);
check("bundle toggle works", api.setEnabled("aim.bot", true) === true);
check("bundle unload and re-init", api.unload() === true && api.init().version === 1);

console.log(failed === 0 ? "ALL PASS" : failed + " FAILED");
process.exit(failed === 0 ? 0 : 1);
