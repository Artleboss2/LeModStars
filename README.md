# LeModStars

Free, private-server Brawl Stars mod built from scratch — no TaleStars code,
assets, payment logic, or backend.

- [roadmap.md](roadmap.md) — full feature plan + milestones
- [mod/agent.js](mod/agent.js) — Frida agent (v0.2: floating menu, FPS, timer, config)
- [mod/gadget.config](mod/gadget.config) — Frida gadget script config
- [mod/test/agent.test.js](mod/test/agent.test.js) — host-side tests

## Verify

```powershell
node --check mod/agent.js
node mod/test/agent.test.js
```

## Status

- **v0.1** — foundation: catalogue, local config, RPC API
- **v0.2** — floating UIKit menu, switches/sliders, FPS counter, session timer,
  load/unload/reload cleanup
- **v0.3+** — gameplay hooks (outlines, health bars, aim assist) planned
