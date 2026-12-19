# Free mod — local build

Independent, local-only Frida agent for private-server testing.
See `../roadmap.md` for the full feature plan.

## Files

- `agent.js` — single-file Frida agent (no bundler required)
- `gadget.config` — Frida gadget script interaction config
- `test/agent.test.js` — host-side tests with mocked Frida runtime

## Run tests on this machine

```powershell
node --check mod\agent.js
node mod\test\agent.test.js
```

## On-device load

The gadget config expects the agent beside the gadget binary. No network,
login, or payment checks exist in `agent.js`.

## Current status (v0.3 core)

- v0.1/v0.2: catalogue, local config, RPC API, floating UIKit menu, FPS, timer
- v0.3 core (`mod/core.js`, independent of UI):
  - `HookManager` — lazy native hook attach/detach + `detachAll`
  - `Ticker` — throttled feature tick with explicit stop/cleanup
  - `FeatureKernel` — binds config enable/disable handlers to feature impls
  - Target selection: alive/team/FOV filter, priority nearest / lowest HP /
    smallest angle (distance tie-break)
  - Aim smoothing with max turn rate and no overshoot
  - Linear prediction with clamped lead distance
- Tests: `node mod\test\core.test.js` (27 checks, mock Interceptor) and
  `node mod\test\agent.test.js` (22 checks) both pass
- Still pending for a playable IPA: actual game offsets, entity resolver,
  render/input hooks — requires on-device instrumentation; not shipped yet
