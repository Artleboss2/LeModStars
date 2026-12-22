# Free mod — local build

Independent, local-only Frida agent for Brawl Stars iOS (`com.supercell.laser`).

## Files

- `touch.js` — synthesized UITouch gestures through the UIKit responder chain
- `combat.js` — target selection, lead prediction, jitter, projectile threat/dodge math
- `world.js` — read-only runtime resolver (actors, teams, HP, projectiles)
- `core.js` — game-agnostic runtime core
- `agent.js` — menu, config, HUD, RPC API, combat ticker
- `gadget.config` — Frida gadget script interaction config
- `test/*.test.js` — host-side tests

## Run tests

```powershell
node --check mod\agent.js
node --check mod\touch.js
node --check mod\combat.js
node --check mod\world.js
node mod\test\agent.test.js
node mod\test\core.test.js
node mod\test\combat.test.js
python tools\build_bundle.py
node --check build\agent.js
node mod\test\bundle.test.js
```

## Runtime design

- `agent.js` polls `world.js` every 50 ms only while aimbot or auto dodge is on.
- First poll resolves the actor table by scanning readable-writable memory for
  structs with in-map position float pairs; no hooks and no writes.
- Teams are detected from a low byte with a 2-way split; own team is team 0.
- Fast movers in the object table are treated as projectiles; the resolver
  tracks their velocities frame to frame.
- Aimbot drags the attack stick from its rest point toward the target, holds a
  randomized time (380–600 ms), and releases to fire. Fire cadence is 650 ms
  default with ± jitter.
- Auto dodge flicks the movement stick perpendicular to incoming projectiles
  (or away from a close enemy facing you), with randomized hold and cooldown.
- Menu lives in a high-level UIWindow (level 2000) that is not made key, so the
  game window remains the touch target for synthesized gestures.
- `serverInfo` RPC confirms the bundle id; `combatStatus`, `worldResolve`, and
  `coreStatus` expose diagnostics without network calls.
