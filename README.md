# LeModStars

```mermaid
graph TD
    A[Début : Problème détecté] --> B{Le serveur répond-il ?}
    B -->|Oui| C[Vérifier les logs applicatifs]
    B -->|Non| D[Redémarrer le serveur]
    C --> E{Erreur trouvée ?}
    E -->|Oui| F[Corriger le bug]
    E -->|Non| G[Contacter l'équipe réseau]
```

Free, client-side Brawl Stars assistant built from scratch for iOS
(`com.supercell.laser`, arm64). No TaleStars code, assets, payment bypass, or
backend. Ships with two focused features:

- **Aimbot** — reads the local actor table (read-only), picks a target
  (nearest / lowest HP / smallest angle), applies human jitter, and synthesizes
  an attack-stick drag so the game's own touch chain aims and fires.
- **Auto Dodge** — watches fast-moving objects for projectiles on a collision
  course (plus a close-enemy-aim fallback) and synthesizes a movement-stick
  flick perpendicular to the threat.

Both features only synthesize touches and read process memory. No packet
tampering, no server writes, no hooks, no network calls, no login. The bundle
ID stays `com.supercell.laser`, so the game connects to the real Brawl Stars
servers as normal.

## Files

- `mod/touch.js` — UIKit touch synthesis (UITouch responder chain, gesture queue)
- `mod/combat.js` — pure target selection, lead prediction, jitter, dodge math
- `mod/world.js` — read-only runtime resolver for actors/projectiles
- `mod/core.js` — hook manager, ticker, feature kernel, aim math (v0.3 core)
- `mod/agent.js` — floating menu, config, HUD, RPC API, combat wiring
- `mod/gadget.config` — Frida gadget script config
- `tools/build_bundle.py` — bundles the JS modules into one gadget script
- `tools/patch_bundle.py` — clean-room app bundle patcher (strips TaleStars artifacts, injects `LMS.framework` with official Frida gadget 17.5.0)
- `tools/check_ipa.py` — verifies bundle id, load command, runtime files, no TaleStars markers
- `.github/workflows/build-ipa.yml` — macOS CI: test, download base + gadget, patch, ad-hoc sign, zip, verify, release

## Verify

```powershell
node --check mod/agent.js
node --check mod/touch.js
node --check mod/combat.js
node --check mod/world.js
node mod/test/agent.test.js
node mod/test/core.test.js
node mod/test/combat.test.js
python tools/build_bundle.py
node --check build/agent.js
node mod/test/bundle.test.js
```

## Build IPA

### GitHub Actions

```powershell
gh workflow run build-ipa.yml -R Artleboss2/LeModStars `
  -f base_ipa_url="https://example.com/base.ipa" `
  -f version="v0.4.0" `
  -f publish_release=true
```

Set repository variable `BASE_IPA_URL` to avoid passing the URL each run. The
macOS runner runs tests, downloads the base IPA and official Frida gadget
17.5.0, strips `Frameworks/Tale.framework` and `res/tale`, repoints the main
binary load command to `@rpath/LMS.framework/LMS`, injects the bundled agent
into `LMS.framework/Resources`, ad-hoc signs the whole app, zips the IPA, runs
`tools/check_ipa.py`, uploads an artifact, and creates/updates the release.

### Local (Windows/Linux)

```powershell
python tools\pack_ipa.py unpack base.ipa work\ipa-src
python tools\patch_bundle.py --app work\ipa-src\Payload\laser.app `
  --gadget work\frida\frida-gadget-ios.dylib `
  --agent build\agent.js --version 0.4.0
python tools\pack_ipa.py pack work\ipa-src dist\LeModStars-v0.4.0.ipa
python tools\check_ipa.py dist\LeModStars-v0.4.0.ipa
```

Local Windows builds are unsigned zip-repacked IPAs; let the macOS workflow
(or Sideloadly/AltStore) sign them before installing.

## Status

- **v0.4** — focused aimbot + auto dodge, touch synthesis, runtime actor/projectile
  resolver, humanized timing, menu/config, IPA packaging + release workflow.
- **Caveats** — the actor/team/HP/projectile offsets are discovered at runtime
  from memory shapes (no version-locked offsets). If the game build changes
  struct layout, `worldResolve()` RPC reports the resolver status. Gameplay
  hooks from the v0.3 core remain unwired intentionally (zero-hook design for
  lower detection surface).
