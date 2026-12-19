# Roadmap — clean-room free Brawl Stars mod

## Ground rules

- **No TaleStars code, assets, obfuscation, payment checks, or backend.**
  We only reuse architectural ideas (Frida gadget, native hooks, local config,
  in-game menu). All implementation in this repo is original.
- **Free forever:** no login, subscription, device binding, remote kill switch,
  or phone-home endpoint. Everything is local to the device.
- **Private / own servers first.** Keep all behaviour server-validated and
  values within legitimate ranges so nothing breaks the client or game flow.
- **Test target:** the same IPA setup as the reference — Frida gadget loaded by
  bundle `com.supercell.laser`, arm64, iOS 14+.

## Architecture

```
mod/
  agent.js          single-file Frida agent (no bundler required)
  gadget.config     Frida gadget "script" interaction config
  test/             host-side tests with mocked Frida globals

Layers:
  1. Config store     settings.json in app Documents
  2. Feature registry id / category / type / default / description
  3. Runtime          Frida helpers, main-thread dispatch, hook manager
  4. UI               UIKit floating menu (ObjC bridge) — later milestone
  5. Features         game hooks / visuals — added one at a time
```

Detection-surface rules (for low profile on-device):

1. **No hardcoded mod identity.** No "Tale", "Frida" strings in JS,
   no custom endpoints, no `frida-*` defaults in the menu.
2. **Script interaction only** (no open localhost port, no `frida-server`
   listener) once embedded; gadget binary uses a neutral name.
3. **Hook once, lazily.** Register a hook only when its feature is enabled;
   restore/disable cleanly. Never re-patch on every frame.
4. **Preserve call state.** Native trampolines must preserve registers,
   flags, and return values; never leave stale pointers.
5. **Static config, no network.** Read/write local JSON only; no dylib
   connection attempts, no remote attestation, no background polling.
6. **Throttle work.** Cache lookups; batch UI updates; no hot-path
   allocations; default 30 Hz update ticks using the game's main thread.
7. **No impossible values.** Clamp sliders/ranges; never drive speed, HP,
   ammo, cooldowns beyond legal limits; expose only toggles that the
   private server validates or tests accept.
8. **Quiet logging.** Off in production build; no stack traces mentioning
   script paths, no `console.log` spam that could be scraped/logged.
9. **No anti-cheat-targeted bypasses.** We don't hook detection functions,
   spoof processes, randomise MAC, or patch attestation. That is out of scope.
10. **Cleanup path.** Menu has a reload/disable option; all listeners are
    detached when disabled.

---

## Feature catalogue

Legend: **P0** = first build, **P1** = next, **P2** = later.
Status starts as `planned`; move to `ready` only when wired and tested.

### UI / menu

| Feature | Pri | Description | Low-profile notes |
|---|---|---|---|
| Floating menu | P0 | Draggable in-game panel with tabs/categories. | Present only while open; pause rendering when closed; single UIView window; no references in settings.json to brand names. | done (v0.2) |
| Toggle switches | P0 | One setting per row. | Push state to feature handler only on change; no per-frame polling. |
| Slider controls | P1 | Range controls for aim smooth, FOV, opacity, ranges. | Clamp min/max; debounce saves (500 ms). |
| Save/load config | P0 | settings.json beside app data. | Atomic write (temp + rename); schema version; ignore unknown keys. |
| Show/hide menu button | P0 | Small toggle handle; long-press/drag. | Default low opacity; never on top of system dialogs. |
| Search/filter features | P2 | Text filter across tabs. | Pure JS, no game calls. |
| Presets/profiles | P2 | Named bundles of settings. | Local JSON only. |
| Keybind/gesture open | P1 | Open menu via in-game gesture or host RPC. | Use game input hooks only when available; fallback RPC. |
| Theme slider (opacity) | P1 | Menu background opacity. | UIKit alpha only. |

### Visual / ESP

| Feature | Pri | Description | Low-profile notes |
|---|---|---|---|
| Player outlines | P1 | Highlight brawlers with a coloured outline. | Hook the render/outline pass once; cache entity pointers; restore original style when off. |
| X-Ray | P2 | Render enemy outlines through walls. | Keep depth test behaviour close to native; avoid extreme colours; hide for dead/invalid entities. |
| Enemy health bars | P1 | Bars above enemies with current/max HP. | Clamp to legal HP; draw in world-to-screen overlay; skip off-screen. |
| Enemy ammo indicator | P2 | Show loaded ammo/shots. | Read-only; update at 10–15 Hz, not every frame. |
| Enemy super charge | P2 | Indicator above enemy when super ready. | Read-only; hide when dead. |
| Enemy gadget state | P2 | Small icon/dot above gadget-ready enemies. | Derived from existing state flag if available. |
| Distance indicators | P2 | Metres/tiles from local player. | Batched text updates (2–4 Hz). |
| Aim/target line | P2 | Line from player to target. | Only while aim-assist target exists; no allocations per frame. |
| Brawl Ball indicator | P2 | Show ball carrier and ball position. | Only in Brawl Ball mode. |
| Names / tags | P2 | Show enemy names, team tags. | Use existing name strings; cap length; skip invalid UTF-8. |
| Brawler stats panel | P2 | HP, damage, range, reload. | Static data from client tables; cache per brawler id. |
| Outline colour | P2 | Choose team/enemy outline colours. | Palette stored as ARGB ints. |
| Lobby particles | P2 | Snow/hearts/sparks background effect. | UI-only, toggle off in battle; low particle count. |
| Skin changer | P2 | Show owned/unlocked skins locally. | Local visual only; don't modify entitlements or server inventory. |
| Theme changer | P2 | UI background/theme ids. | Local asset only; restore on exit. |
| Font changer | P2 | Pick bundled TTF/OTF font. | Validate path inside app bundle; fallback on load error. |

### Combat / movement assist

| Feature | Pri | Description | Low-profile notes |
|---|---|---|---|
| Aim assist (snap) | P1 | Rotate aim toward nearest valid target when firing. | Smoothing slider; respect max turn rate; never move aim while target behind wall (unless X-Ray test). |
| Aim assist (smooth) | P1 | Constant-weight interpolation toward target. | Delta-time based; no overshoot; off when no target. |
| Auto-dodge | P2 | Small movement vector away from incoming projectiles. | Only small legal movement inputs; no teleport/speed changes; rate-limited. |
| Auto-shoot | P1 | Fire when target in range and aim aligned. | Reuse normal fire input; no instant cooldown bypass; min interval = game reload. |
| Auto-super | P2 | Fire super when enemy in range. | Same input path as manual; respect charge. |
| Auto-gadget | P2 | Use gadget under defined condition. | Manual range/HP thresholds; one use per charge. |
| Trigger bot | P2 | Auto-fire on valid target crosshair. | Same input path; coalesce with auto-shoot. |
| Target priority | P1 | Nearest / lowest HP / lowest angle. | Pure selection function; tie-break by distance; skip friendly/dead. |
| FOV / range limiter | P1 | Limit aim assist to configurable radius. | Clamp 0–max; draw optional debug circle. |
| Prediction | P2 | Lead moving targets. | Linear lead only; clamp lead distance. |
| Smoothness slider | P1 | Aim interpolation factor. | 0–100 mapped to small safe rate. |
| Team hop / move-to-ally | P2 | Optional utility only for private tests. | Avoid in official matches; no network manipulation. |

### Farm / automation (private server / testing)

| Feature | Pri | Description | Low-profile notes |
|---|---|---|---|
| Auto play again | P1 | Re-queue after battle end. | Only when result popup is detected; single press, no loop spam. |
| Auto ready | P1 | Ready up in lobby when toggle is on. | Poll at 2 Hz; avoid repeated clicks. |
| Auto queue | P2 | Start match from home. | Only private-server test profiles. |
| Auto farm loop | P2 | Repeat a selected test mode until stopped. | Hard cap iterations; manual stop; no background while app inactive. |
| AFK mode | P2 | Keep session active during tests. | Minimal input; no suspicious network traffic. |
| Auto-claim rewards | P2 | Claim reward popups. | Single click per popup; throttle. |
| Auto-open boxes | P2 | Open boxes in private test account. | Only on private server; single click + wait. |

### Info / HUD

| Feature | Pri | Description | Low-profile notes |
|---|---|---|---|
| FPS counter | P0 | Render frames-per-second. | 1 Hz text update; cached label. |
| Ping/latency | P2 | Current network latency. | Read existing game value; 1 Hz update. |
| Session timer | P1 | Elapsed mod-session time. | Pure JS timer, no hooks. |
| Battle stats panel | P2 | Kills/damage/HP summary. | Read existing counters; update 2 Hz. |
| Team info panel | P2 | Ally names/brawlers. | Read from home/team data. |
| Enemy super state | P2 | List of enemies with super ready. | 2 Hz read only. |
| Damage numbers | P2 | Optional local overlay numbers. | Cap count; auto-expire entries. |

### Social / utility

| Feature | Pri | Description | Low-profile notes |
|---|---|---|---|
| Chat commands | P2 | `.help`, `.aim on`, `.esp off` etc. | Parsed locally in chat send hook; never sends commands to server. |
| Chat message text | P2 | Custom local messages/spam. | Off by default; rate-limited. |
| Pin/spray/emote loop | P2 | Loop selected emote. | Only on private server; interval ≥ 1 s; stop on battle end. |
| Gradient nickname | P2 | Local client-side nickname styling. | Local rendering only; no server writes. |
| Profile formatting | P2 | Local name/tag styling. | Same as above. |
| Command handler | P2 | Central command registry. | Shared parser; unknown commands ignored. |

---

## Milestones

### v0.1 — foundation
- [x] `roadmap.md`
- [x] Feature catalogue + defaults (`mod/agent.js`)
- [x] Local config load/save (settings.json, atomic)
- [x] RPC API: list features, get/set enabled, get/set values
- [x] Host-side test harness (mocked Frida)
- [ ] Frida gadget packaging under our own framework name

### v0.2 — menu + core info
- [x] Floating UIKit menu (ObjC bridge) with drag + close button
- [x] Toggles and sliders wired to live config
- [x] Menu opacity slider
- [x] FPS counter (CADisplayLink, NSTimer fallback)
- [x] Session timer
- [x] Config persisted per app update
- [x] Load/unload/reload path with listener cleanup
- [x] `openMenu` / `closeMenu` / `runtimeStatus` RPC methods
- [ ] On-device visual test pass (needs iOS device)

### v0.3 — first gameplay hooks (in progress)
- [x] Runtime helpers: `HookManager` (lazy attach/detach), `Ticker` (throttled), `FeatureKernel`
- [x] Target selection math: alive/team/FOV filter, priority nearest / lowest HP / smallest angle
- [x] Aim smoothing / max turn rate, no overshoot
- [x] Linear target prediction with lead clamp
- [x] Host-side tests for all runtime helpers (27 checks)
- [ ] Player/entity resolver (version offsets in one block) — needs device dumps
- [ ] Health bars + outlines render hooks — needs iOS device test
- [ ] Aim assist + FOV wired to game input callback

### v0.4 — automation + visuals
- [ ] Auto play again / auto ready
- [ ] Enemy ammo/super indicators
- [ ] More HUD panels
- [ ] Presets

### v0.5 — private-server feature pass
- [ ] Brawl Ball / goal indicators
- [ ] Chat commands
- [ ] Theme/font/skin local changers
- [ ] Lobby particles

## Testing checklist

- Launch on device with Frida gadget configured as `script`.
- Toggle every feature off/on twice; ensure no crash and no leaked hooks.
- Background the app for 60 s; confirm no background CPU/network usage.
- Kill and relaunch; confirm config restored and app functional with all off.
- Private-server match smoke test per feature.
