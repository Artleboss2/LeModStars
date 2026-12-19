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

## Current status (v0.2)

- v0.1 foundation: feature catalogue, local JSON config, RPC settings API
- v0.2 UI:
  - floating UIKit panel (draggable header, close button, scrollable list)
  - bool switches + sliders wired to live config
  - menu opacity slider, show/hide button
  - FPS counter via `CADisplayLink` (0.5 s `NSTimer` fallback)
  - session timer
  - `init`, `listFeatures`, `getState`, `setEnabled`, `setValue`, `save`,
    `reload`, `reset`, `openMenu`, `closeMenu`, `unload`, `runtimeStatus`,
    `uptimeMs`
- All UIKit work is scheduled on the main queue via `ObjC.schedule`; when
  `ObjC` is absent (host tests) the runtime degrades without throwing.
- Next: v0.3 gameplay hooks (outlines/health bars, aim assist + FOV).
