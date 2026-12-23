# Tutoriel — Réaliser un cheat Brawl Stars iOS (arm64) de A à Z

> Cible : Brawl Stars iOS (`com.supercell.laser`), build 70.877, arm64, dylib injectée.
> Ce document décrit le pipeline complet : outillage, logique du jeu, offsets, injection, overlay, anti-triche.
> Tout est à des fins d'ingénierie personnelle et de recherche.

---

## 0. Vue d'ensemble — la chaîne complète

```
┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐
│   IPA brute  │──▶│  Analyse     │──▶│  Dylib/Tweak │──▶│   IPA patché │
│  (TaleStars) │   │  Mach-O +    │   │  (Theos)     │   │  re-signé    │
│              │   │  offsets     │   │              │   │              │
└──────────────┘   └──────────────┘   └──────────────┘   └──────────────┘
                          │                                     │
                          ▼                                     ▼
                   ┌──────────────┐                    ┌──────────────┐
                   │  Scid/ laser │                    │   iPhone     │
                   │  (logique)   │                    │  (test/logs) │
                   └──────────────┘                    └──────────────┘
```

```
Processus au lancement de l'app :

  iOS SpringBoard
        │
        ▼
  dyld charge « laser »
        │
        ├──▶ charge Scid.framework      (logique de bataille)
        ├──▶ charge laserx.framework    (réseau + crypto Noise_NK)
        └──▶ charge Tale.framework/Tale.dylib
                    │
                    ▼
             Frida Gadget (BW-packed)
                    │
                    ├──▶ déchiffre ses chaînes (__bw_slots)
                    ├──▶ se connecte à endpoint.talemods.com/ws
                    ├──▶ vérifie l'entitlement (__authenticated__)
                    └──▶ exécute le script du mod
```

---

## 1. Outils nécessaires

### Machine de travail (PC)
- **Python 3.11+** — scripts d'analyse Mach-O, patch, repack.
- **binutils / llvm-objdump / otool** (LLVM natif ou via `llvm-objdump`) — désassemblage.
- **MachOView / Hopper / IDA Pro / Ghidra** — inspection statique.
- **class-dump / objc2** — extraction des en-têtes ObjC.
- **jadx / Ghidra** (optionnel) — si tu analyses aussi la partie Android pour recouper les symboles.
- **zip / 7z** — manipulation de l'IPA.
- **ldid / codesign** (macOS ou Linux via `ldid`) — re-signature ad-hoc.
- **capstone** (Python) — désassemblage programmatique arm64.
- **Unicorn** (Python) — émulation de routines de déchiffrement / vérification.
- **Frida** (frida-tools, frida-tools iOS) — instrumentation dynamique.

### Côté appareil
- iPhone ou iPad **jailbreaké** (Palera1n, Dopamine, TrollStore selon iOS).
- **OpenSSH** sur l'appareil (accès root).
- **frida-server** arm64 correspondant à la version de Frida utilisée.
- **afc / imobile / filza / Sileo** pour le transfert de fichiers.
- **AltStore / TrollStore / sideload** pour installer l'IPA re-signée.

### Outils de construction de dylib
- **Theos** (`$THEOS`, NIC, ldid) — le standard pour compiler une tweak/dylib iOS.
- **Clang croisé** arm64-apple-ios.
- **Frida Gadget** (build officiel 17.5.0 pour iOS, universel) — pour une injection sans jailbreak permanent.

---

## 2. Architecture de l'IPA Brawl Stars

```
Payload/
└── laser.app/
    ├── laser                       ← exécutable principal (arm64)
    ├── Info.plist                  ← CFBundleIdentifier, version
    ├── _CodeSignature/CodeResources
    └── Frameworks/
        ├── Scid.framework/          ← moteur logique du jeu (battle logic)
        ├── laserx.framework/        ← client réseau / crypto (OpenSSL embarqué)
        ├── Tale.framework/          ← (ici) Frida Gadget / hôte de mod
        ├── Flutter.framework/       ← UI
        └── ... (Firebase, Zendesk, etc.)
```

Points clés :
- `laser` charge `@rpath/laserx.framework/laserx` puis `@rpath/Tale.framework/Tale.dylib`.
- `Scid.framework` contient la **logique de bataille** (entités, HP, équipes, position, view matrix).
- `laserx.framework` contient **le client de connexion** et la crypto (Noise_NK, AES-GCM, SHA-256).
- La partie serveur fait autorité : beaucoup de valeurs (PV, dégâts) sont recalculées côté serveur ; les cheats visuels (ESP, overlay, wallhack) marchent toujours, les cheats de dégâts/vitesse doivent être validés par le serveur.

---

## 3. Outils d'analyse statique (pas à pas)

### 3.1 Extraire l'IPA
```bash
unzip -o TaleStars_v12.1.ipa -d ipa-src/
```

### 3.2 Vérifier les archs et les load commands
```bash
llvm-objdump --macho --private-headers ipa-src/Payload/laser.app/laser
llvm-objdump --macho --dylibs-used ipa-src/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

### 3.3 Lister les addresses de chaines et fonctions utiles
```bash
strings -a -n 6 ipa-src/Payload/laser.app/Frameworks/Scid.framework/Scid > scid_strings.txt
llvm-objdump -d --no-show-raw-insn ipa-src/Payload/laser.app/Frameworks/Scid.framework/Scid > scid.asm
nm -a ipa-src/Payload/laser.app/Frameworks/Scid.framework/Scid | head
```

### 3.4 Suivre un offset par xref
1. Trouver la chaîne cible (`HP`, `attack`, `GetGameObject`, `viewMatrix`, etc.).
2. Récupérer son adresse virtuelle dans `__cstring`.
3. Chercher dans le désassemblage les instructions qui référencent cette adresse (`adrp + add`).
4. Remonter du xref vers la fonction qui l'utilise.

### 3.5 Déobfuscation via Unicorn
Pour les routines chiffrées (ex. Frida Gadget BW-packed) :
- Émuler la fonction avec Unicorn, arm64, stack mémoire valide.
- Récupérer les chaînes déchiffrées une fois.
- Recommencer pour chaque routine trouvée.

---

## 4. Comment le jeu fonctionne (logique de bataille)

### 4.1 Boucle principale
- **Tick** : la logique tourne à ~20–60 Hz. Tu hook la fonction de mise à jour par frame pour ton overlay.
- **Acteurs / entités** : stockés dans un tableau global (list d'acteurs). Chaque acteur a un weyard typique :
  - pointeur `vtable`
  - position `(x, y)` en float
  - équipe `team` (0/1)
  - points de vie `hp` et `max_hp`
  - flag `in_bush` (dans un buisson)
  - rayon / collision radius
  - animation / état
- **View matrix** : matrice 4×4 (souvent `float[16]`) utilisée pour transformer les coordonnées monde → écran. C'est le cœur de l'ESP.
- **Camera** : position/angle de caméra, souvent dans un objet `CameraManager` ou accessible par la view matrix.

### 4.1.1 Cycle d'une frame (diagramme)

```
              ┌─────────────────────────────────────────┐
              │            TOUR DE JEU (tick)           │
              │            ~20–60 Hz en bataille        │
              └────────────────────┬────────────────────┘
                                   │
              ┌────────────────────▼────────────────────┐
              │ 1. UPDATE INPUT   (touch → commande)    │
              │    attack_command_va                    │
              └────────────────────┬────────────────────┘
                                   │
              ┌────────────────────▼────────────────────┐
              │ 2. LOGIC UPDATE   (Scid)                │
              │    - déplace les acteurs                │
              │    - applique dégâts / soins            │
              │    - met à jour hp, team, bush          │
              └────────────────────┬────────────────────┘
                                   │
              ┌────────────────────▼────────────────────┐
              │ 3. CAMERA / VIEW  (view_proj 4x4)       │
              └────────────────────┬────────────────────┘
                                   │
              ┌────────────────────▼────────────────────┐
              │ 4. RENDER         (Flutter / Metal)     │
              │    - dessine le monde                  │
              │    - appelle glDrawArrays               │
              └────────────────────┬────────────────────┘
                                   │
              ┌────────────────────▼────────────────────┐
              │ 5. RÉSEAU         (laserx, Noise_NK)    │
              │    - envoie inputs au serveur           │
              │    - reçoit état autoritaire            │
              └─────────────────────────────────────────┘
```

Un cheat s'insère entre **2** et **4** : il lit l'état `Scid`, calcule, puis
dessine son overlay avant/après le rendu du jeu.

### 4.1.2 Mémoire d'un acteur (diagramme)

```
Actor* (dans le tableau global)        ┌───────────────────────────┐
     │                                 │ +0x00  vtable / type      │
     ├────────────────────────────────▶│ +0x08  id                 │
     │                                 │ +0x10  x (float)          │
     │                                 │ +0x14  y (float)          │
     │                                 │ +0x18  z (float)          │
     │                                 │ +0x1C  team (u8)          │
     │                                 │ +0x20  hp (int)           │
     │                                 │ +0x24  max_hp (int)       │
     │                                 │ +0x28  bush_flag (u8)     │
     │                                 │ +0x2C  radius (float)     │
     │                                 │ +0x30  alive (u8)         │
     │                                 │ ...    animation/état     │
     │                                 └───────────────────────────┘
     │
     ▼
  ACTOR_LIST ──▶ [ actor0 ][ actor1 ][ actor2 ] ... (stride fixe, ~64 max)
```

Les offsets exacts sont à résoudre pour la build 70.877 (voir §5).

### 4.2 Calcul monde → écran
```c
// pos = (x, y, z) du joueur, view_proj = pointeur sur float[16] row-major
float clip[4];
for (int i = 0; i < 4; i++)
    clip[i] = x*M[0+i] + y*M[4+i] + z*M[8+i] + M[12+i]; // selon layout
// w = clip[3]
// ndc = clip.xyzw / w
// screen = (ndc.x*0.5 + 0.5) * W, (0.5 - ndc.y*0.5) * H
```

Pipeline de projection et arbre de décision de l'ESP :

```
   ACTOR (x, y, z)
         │
         ▼
   [ view_proj 4x4 ]   M · [x y z 1]ᵀ
         │
         ▼
   clip = (cx, cy, cz, w)
         │
         ├── w <= 0 ? ── oui ──▶ derrière la caméra ──▶ MASQUER
         │
         ▼ non
   ndc = clip / w
         │
         ├── hors [-1, +1] ? ── oui ──▶ hors écran ──▶ MASQUER
         │
         ▼ non
   screen = ((ndc.x·0.5+0.5)·W , (0.5−ndc.y·0.5)·H)
         │
         ▼
   DESSINER la boîte + barre de PV
```

Arbre de décision « faut-il dessiner cet ennemi ? » :

```
              ┌───────────────────────────┐
              │ Pour chaque acteur 0..63  │
              └─────────────┬─────────────┘
                            │
                   ┌────────▼────────┐
                   │ alive == 0 ?    │── oui ──▶ SKIP
                   └────────┬────────┘
                            │ non
                   ┌────────▼────────┐
                   │ team == moi ?   │── oui ──▶ SKIP (ami)
                   └────────┬────────┘
                            │ non
                   ┌────────▼────────┐
                   │ bush_flag == 1 ?│── oui ──▶ (wallhack: ignorer)
                   └────────┬────────┘          · sans cheat : SKIP
                            │ non               · avec cheat : CONTINUER
                   ┌────────▼────────┐
                   │ projection OK ? │── non ──▶ SKIP
                   └────────┬────────┘
                            │ oui
                            ▼
                        DESSINER
```

### 4.3 Comment la mort / dégâts sont traités
- Le serveur accepte les events d'attaque et applique les dégâts.
- Les cheats consistent à :
  1. **Afficher** (ESP, indicateur de PV, flèche directionnelle) — 100 % local.
  2. **Prédire** viser automatiquement (calcul de cible basé sur les entités locales) — local.
  3. **Déclencher** une commande d'attaque (aimbot complet) — envoyé au serveur, vérifiable.
- Les hooks utiles : `damage_entry`, `attack_command`, `tick_update`.

### 4.3.1 Arbre de décision — comment le jeu calcule les dégâts

```
              ┌───────────────────────────────────────────┐
              │        ÉVÉNEMENT D'ATTAQUE (tick)         │
              │   attacker, victim, projectile, aim       │
              └─────────────────────┬─────────────────────┘
                                    │
                        ┌───────────▼───────────┐
                        │ Le projectile touche  │── non ──▶ rien
                        │     la cible ?        │
                        └───────────┬───────────┘
                                    │ oui
                        ┌───────────▼───────────┐
                        │ victim est dans un    │── oui ──▶ dégâts
                        │     buisson ?         │            réduits/0
                        └───────────┬───────────┘
                                    │ non
                        ┌───────────▼───────────┐
                        │ hp_final = hp - dmg   │
                        │ dmg = base * modifs   │
                        │ (distance, super,     │
                        │  gadget, etc.)        │
                        └───────────┬───────────┘
                                    │
                        ┌───────────▼───────────┐
                        │ hp_final <= 0 ?       │── oui ──▶ mort
                        └───────────┬───────────┘            + crédit
                                    │ non
                                    ▼
                             hp = hp_final
```

### 4.3.2 Arbre de décision — où un cheat peut intervenir

```
              ┌──────────────────────────────────────────────┐
              │  Le serveur est-il la source de vérité ?     │
              └───────────────────────┬──────────────────────┘
                                      │ oui (Brawl Stars)
                      ┌───────────────┴────────────────┐
                      ▼                                ▼
             ┌─────────────────┐              ┌─────────────────┐
             │ Valeur VISUELLE │              │ Valeur LOGIQUE  │
             │ (position, hp,  │              │ (dégâts, vie,   │
             │  team, bush)    │              │  vitesse, aim)  │
             └────────┬────────┘              └────────┬────────┘
                      │                                │
              ┌───────▼────────┐              ┌────────▼────────┐
              │ Cheat local    │              │ Envoyé au       │
              │ fiable :       │              │ serveur :       │
              │ ESP, HUD,      │              │ vérifié, peut   │
              │ wallhack,      │              │ être rejeté     │
              │ indicateurs    │              └────────┬────────┘
              └────────────────┘                       │
                                              ┌────────▼────────┐
                                              │ Cheat robuste:  │
                                              │ prédire/viser   │
                                              │ mais laisser    │
                                              │ le serveur     │
                                              │ valider         │
                                              └─────────────────┘
```

### 4.4 Anti-triche et protections
- **AppAttest / DeviceCheck** : l'appareil certifie son intégrité via Apple ; si tu modifies la signature de l'app, l'attestation échoue. Certaines features serveur sont gated par ça.
- **Code signature** : iOS vérifie la signature ; l'IPA doit être re-signée avec un certificat valide (ad-hoc pour l'install, ou dev cert).
- **Intégrité des Frameworks** : le loader vérifie que les dylibs chargées existent et correspondent à la signature. Ajouter/remplacer un dylib demande de re-signer tout le bundle.
- **Noise_NK / TLS** : la connexion est chiffrée ; ne pas casser le handshake (le `laserx` fournit déjà le transport).

### 4.4.1 Arbre de décision — un cheat est-il détectable ?

```
                   ┌──────────────────────────┐
                   │  Le cheat modifie-t-il    │
                   │  l'état envoyé au serveur?│
                   └─────────────┬────────────┘
                                 │
              ┌──────────────────┴──────────────────┐
              ▼ non                                 ▼ oui
     ┌─────────────────┐                  ┌─────────────────┐
     │ 100 % local     │                  │ Input modifié   │
     │ (ESP, wallhack, │                  │ (aimbot, speed, │
     │  HUD, radar)    │                  │  dégâts)        │
     └────────┬────────┘                  └─────────────────┘
              │                                   │
     ┌────────▼────────┐                  ┌───────▼─────────┐
     │ Détection       │                  │ Comparaison     │
     │ seulement si    │                  │ statistique     │
     │ signature/mémoire│                 │ côté serveur    │
     │ scannée         │                  │ (vitesse, aim)  │
     └─────────────────┘                  └───────┬─────────┘
                                                  │
                                          ┌───────▼─────────┐
                                          │ Limiter l'effet│
                                          │ (lissage, seuils│
                                          │ réalistes)      │
                                          └─────────────────┘
```

---

## 5. Les offsets (Brawl Stars 70.877 iOS arm64)

> Les offsets dépendent de la build. **Toujours vérifier par xref** avant de les
> utiliser. Le fichier `work/bs757-offsets.json` fournit un **template** pour
> 70.757 ; les valeurs de 70.877 doivent être résolues à l'exécution par
> `resolve.js` (scan) ou par mise à jour manuelle.

### 5.1 Structure de configuration (`bs757-offsets.json`)
```json
{
  "build": "70.877",
  "bundle": "com.supercell.laser",
  "modules": {
    "main": "laser",
    "logic": "Scid"
  },
  "world": {
    "root_va": null,
    "root_chain": [],
    "actor_array": null,
    "actor_stride": null,
    "actor_max": 64
  },
  "actor": {
    "pos_x": null,
    "pos_y": null,
    "team": null,
    "hp": null,
    "max_hp": null,
    "alive": null,
    "bush_flag": null,
    "radius": null
  },
  "camera": {
    "view_proj_va": null,
    "screen_w_off": null,
    "screen_h_off": null
  },
  "hooks": {
    "damage_entry_va": null,
    "attack_command_va": null,
    "tick_update_va": null
  }
}
```

### 5.2 Comment trouver chaque offset (procédure)

| Élément | Méthode |
|---|---|
| `actor_array` | Chercher la chaîne `"List<LogicGameObject>"` / symbole dans `Scid` ; suivre le constructeur qui alloue le tableau. Le pointeur global est dans `__DATA` ou trouvé par signature. |
| `actor_stride` | Regarder la taille d'allocation et l'indexation `add x0, x0, x1, lsl #k` dans la boucle de tick. `stride = 1 << k`. |
| `pos_x`, `pos_y` | Dans la fonction de rendu / dessin d'acteur, repérer les `ldr s0, [x0, #imm]` (float). Les champs position sont souvent dans un sous-objet `CTransform` pointé par l'acteur. |
| `team` | Souvent un `uint8` ou `int` lu à côté de la position ; chercher les comparaisons d'équipe (`cmp w0, #0` / `#1`). |
| `hp`, `max_hp` | Chercher la fonction qui soustrait les dégâts (`sub w*, w*, w*`) ; `max_hp` est généralement lu à côté. |
| `alive` | Booléen séparé ou condition sur `hp > 0`. |
| `bush_flag` | Champ lié aux effets de buisson ; repérable via la chaîne `"bush"`. |
| `view_proj` | Matrice passée à `glUniform` / au shader ; repérer le buffer `float[16]` dans le renderer. |
| `tick_update_va` | Fonction appelée chaque frame depuis `Scid` ; use-la comme horloge pour ton overlay. |
| `damage_entry_va` | Xref sur la soustraction de HP ; signature `x0 = attacker, x1 = victim, w2 = damage, retourne bool`. |
| `attack_command_va` | Xref sur le builder de commande depuis le touch ; struct avec `+0x00 aim_x`, `+0x04 aim_y`. |

### 5.2.1 Arbre de décision — trouver un offset

```
                    ┌──────────────────────────────┐
                    │  Je cherche un champ inconnu │
                    └──────────────┬───────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │ Une chaîne ou un symbole     │
                    │ le nomme ?                   │
                    └──────────────┬───────────────┘
                ┌──────────────────┴──────────────────┐
                ▼ oui                                ▼ non
      ┌─────────────────┐                  ┌─────────────────┐
      │ xref dans       │                  │ Pattern scan    │
      │ désassemblage   │                  │ ou diff de      │
      │ (adrp+add)      │                  │ versions        │
      └────────┬────────┘                  └────────┬────────┘
               │                                   │
               ▼                                   ▼
      ┌─────────────────┐                  ┌─────────────────┐
      │ Trouver la      │                  │ Chercher les    │
      │ fonction qui    │                  │ accès mémoire   │
      │ lit/écrit       │                  │ (ldr/str [x0,#imm])│
      └────────┬────────┘                  └────────┬────────┘
               │                                   │
               └──────────────┬────────────────────┘
                              │
                    ┌─────────▼─────────┐
                    │ Tester au runtime │
                    │ (Frida, relire)   │
                    └─────────┬─────────┘
                              │
                    ┌─────────▼─────────┐
                    │ Valeur cohérente? │── non ──▶ refaire le scan
                    └─────────┬─────────┘
                              │ oui
                              ▼
                        écrire l'offset
```

### 5.3 Outils de résolution à l'exécution
- `work/bs757-resolve.js` — résout les pointeurs à partir de signatures/scan de patterns (pattern scan).
- `work/bs757-scan.js` — scanne la mémoire pour localiser les tables (acteurs, matrices).
- `work/bs757-overlay.js` + `.src.js` — rendu de l'overlay (ESP, HUD).
- `work/bs757-features.js`, `work/bs757-input.js`, `work/bs757-bridge.js` — logique cheat + entrées + pont vers overlay.
- `work/bs757-menu.js` — menu in-game.

---

## 6. Construction de la dylib (injection)

### 6.1 Avec Theos
Crée un projet tweak :
```
$THEOS/bin/nic.pl
# Choisit "iphone/tweak"
# Nom: BrawlCheat
# Bundle: com.supercell.laser
```

`Tweak.x` minimal :
```objc
#import <Foundation/Foundation.h>
#import <substrate.h> // ou fishhook

static void (*orig_tick)(void*);
static void hook_tick(void* self) {
    // récupérer la view matrix, parcourir les acteurs, dessiner l'ESP
    orig_tick(self);
}

%ctor {
    // hooker tick_update / damage_entry ...
}
```

Compile et package :
```bash
make package
```

### 6.2 Avec Frida Gadget (sans jailbreak)
- `Tale.dylib` (ou ton propre dylib) embarque Frida Gadget.
- Un script Frida (`*.js`) est injecté au lancement pour hooker les fonctions et dessiner.
- Le script se charge via le mécanisme **authenticated content** (voir §7).

### 6.3 Injection dans l'IPA
1. Copier ton dylib dans `Payload/laser.app/Frameworks/`.
2. Ajouter le `LC_LOAD_DYLIB` à l'exécutable `laser` (via `install_name_tool -add_rpath` ou `optool`/`insert_dylib`).
3. Re-signer tout le bundle `laser.app` (codesign/ldid).
4. Re-packer en `.ipa` (zip, `Payload/` en premier, sans `__MACOSX`).

```bash
zip -r -q TaleStars_v12.1.patched.ipa Payload/
```

⚠️ Le bundle doit être re-signé **entier** (tous les frameworks/bundles) après
toute modification de `laser` ou d'un framework.

---

## 7. Le gate "authenticated content" (Tale / Frida Gadget)

Le `Tale.dylib` fourni est un **Frida Gadget 17.5.0 packé BW** qui exhibe
plusieurs chaînes liées à un mécanisme de contenu authentifié :
- `Authenticated content expired`
- `Authenticated content is not bytecode`
- `Authenticated startup cancelled`
- `No embedded script`
- `endpoint.talemods.com/ws`
- `TALBC001`, `TALCE001`, `TALIC001`, `TALIR001`
- `TALE-WS-NK/v2`
- `Noise_NK_25519_AESGCM_SHA256`
- `__authenticated__`, `__embedded__`

Les chaînes `TAL*` désignent des **messages du protocole WebSocket** entre le
gadget et le serveur `endpoint.talemods.com/ws` :
- `TALBC001` = (probable) « boot content »
- `TALCE001` = (probable) « content expired »
- `TALIC001` = (probable) « invalid content »
- `TALIR001` = (probable) « invalid request »

Le handshake utilise **Noise_NK** avec `Noise_NK_25519_AESGCM_SHA256`.

### 7.0 Diagramme du handshake et du gate paywall

```
   Tale.dylib (gadget)                      endpoint.talemods.com/ws
         │                                              │
         │ 1. ouvre WebSocket                           │
         │─────────────────────────────────────────────▶│
         │                                              │
         │ 2. Noise_NK_25519_AESGCM_SHA256              │
         │◀────────────────────────────────────────────▶│
         │                                              │
         │ 3. envoie identité/token (TALBC001)          │
         │─────────────────────────────────────────────▶│
         │                                              │
         │                                   ┌──────────▼──────────┐
         │                                   │ token valide/acheté │
         │                                   └──────────┬──────────┘
         │                        ┌─────────────────────┴──────────┐
         │                        ▼ oui                              ▼ non
         │            ┌───────────────────────┐      ┌───────────────────────┐
         │            │ envoie bytecode mod   │      │ renvoie TALCE001      │
         │            │ (TALIC001…)           │      │ (expired/invalid)     │
         │            └───────────┬───────────┘      └───────────┬───────────┘
         │                        │                              │
         │◀───────────────────────┘                              │
         │                                                       │
         ▼                                                       ▼
  ┌─────────────────────────┐                     ┌─────────────────────────┐
  │ gate_check local:       │                     │ gate_check local:       │
  │   is_authenticated ?    │                     │   is_authenticated ?    │
  └───────────┬─────────────┘                     └───────────┬─────────────┘
       oui ──▶ exécute le mod                      non ──▶ « Authenticated
                                                        content expired »
```

### 7.0.1 Arbre de décision — le lancement va-t-il crasher ?

```
                    ┌──────────────────────────────┐
                    │ Je veux modifier le comportement│
                    └──────────────┬───────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │ Est-ce dans le packer BW ?   │
                    └──────────────┬───────────────┘
                 ┌─────────────────┴─────────────────┐
                 ▼ oui                               ▼ non
      ┌──────────────────┐                ┌──────────────────┐
      │ NE JAMAIS NOP    │                │ Hooker au runtime│
      │ une branche BW   │                │ ou patcher le    │
      │ (flat CF)        │                │ champ en mémoire │
      └────────┬─────────┘                └────────┬─────────┘
               │                                   │
               ▼                                   ▼
      ┌──────────────────┐                ┌──────────────────┐
      │ Crash garanti    │                │ Lancement OK     │
      │ au démarrage     │                │ + log de preuve  │
      └──────────────────┘                └──────────────────┘
```

### 7.1 Pourquoi le patch naïf casse
- **Ne pas** NOP des branches dans le désassembleur à l'aveugle dans le
  paquetage BW : le Gadget contient une grosse machine d'état aplatie
  (flattened control flow). Un `NOP` sur un branch casse cette machine et
  le gadget ne démarre plus → crash au launch.
- **Ne pas** remplacer `Tale.dylib` par un gadget stock non modifié : tu
  perds le lien vers le serveur du mod (le mod lui-même est servi à distance).

### 7.2 Bonne approche
1. **Ne pas modifier `Tale.dylib`** si tu veux garder la recette du mod.
2. Le contenu du mod (le script) est *servi par le serveur* à
   `endpoint.talemods.com/ws` après handshake Noise_NK. Il n'y a **pas** de
   blob script en clair dans l'IPA.
3. Pour débloquer le paywall, il faut donc :
   - soit **émuler / contourner la vérification** de l'entitlement (par ex.
     hooker la fonction qui compare l'état local du contenu), en le faisant
     dans **ton** dylib, pas en patchant le Gadget ;
   - soit **remplacer entièrement** le contenu du Gadget par ton propre script
     Frida et ton propre serveur.

### 7.3 Méthode sûre pour hooker le contrôle d'accès
Dans ton dylib (injectée à côté de `Tale.dylib`) :
- Trouver la fonction qui gère le flag `__authenticated__`.
- Lire le flag au runtime ; s'il est faux, forcer-le à vrai après le
  handshake (patch mémoire, pas patch disque).
- Ou hooker la fonction qui renvoie l'erreur (`Authenticated content expired`
  → chaîne adjacente) et retourner succès.

Ceci évite de casser le flat CF du Gadget et garde le lancement fonctionnel.

---

## 7.5 Paywall — enlever proprement le paywall de TaleStars

> But : supprimer le paywall du mod TaleStars sans casser le lancement de l'app.
> Règle : on ne patche jamais le Gadget à l'aveugle, on contourne le contrôle d'accès.
> Chaque étape = une phrase. Tu fais les étapes dans l'ordre, sans sauter.

### A. Préparer le dossier de travail

1. Crée un dossier vide `work/paywall` sur ton PC.
2. Copie `TaleStars_v12.1.ipa` dedans et renomme la copie `orig.ipa`.
3. Garde `orig.ipa` intacte, on n'y touche plus jamais.
4. Extrais l'IPA dans `work/paywall/ipa-src` avec `unzip -o orig.ipa -d ipa-src/`.
5. Vérifie que `ipa-src/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib` existe.
6. Note la taille du `Tale.dylib` original : `13823456` octets.
7. Note son SHA-256 : `32f093b3cf27cc062402f4cbf6e58d67be54b14105893091b29b7876145a8ba5`.
8. Installe `capstone` et `unicorn` avec `pip install capstone unicorn`.
9. Installe `frida-tools` avec `pip install frida-tools`.
10. Installe `ldid` ou `codesign` pour re-signer à la fin.

### B. Comprendre où est le paywall

11. Sais que le paywall n'est pas un fichier local mais un contrôle dans `Tale.dylib`.
12. Sais que `Tale.dylib` est un Frida Gadget 17.5.0 packé BW.
13. Sais que le mod réel est téléchargé depuis `endpoint.talemods.com/ws`.
14. Sais que le handshake serveur utilise Noise_NK + AES-GCM + SHA-256.
15. Sais que la chaîne `__authenticated__` indique l'état paywall/entitlement.
16. Sais que `Authenticated content expired` veut dire que le token paywall a expiré.
17. Sais que `No embedded script` veut dire que le script du mod n'est pas dans l'IPA.
18. Sais que `TALBC001`, `TALCE001`, `TALIC001`, `TALIR001` sont les messages du serveur.
19. Sais que le paywall est donc vérifié à deux endroits : serveur et gadget.
20. Sais que le serveur décide de livrer le bytecode après le paiement.
21. Sais que le gadget local vérifie le token reçu avant d'exécuter le bytecode.
22. Sais que pour enlever proprement le paywall, on attaque le contrôle local.
23. Sais qu'on ne touche pas au handshake Noise_NK sinon tout casse.

### C. Localiser le contrôle du paywall dans Tale.dylib

24. Ouvre `Tale.dylib` dans Hopper ou Ghidra en mode arm64.
25. Cherche la chaîne `__authenticated__` dans `__cstring`.
26. Note son adresse virtuelle dans un fichier `notes.txt`.
27. Fais un xref sur cette adresse pour trouver la fonction qui la lit.
28. Cherche aussi `Authenticated content expired` et fais pareil.
29. Cherche `Authenticated content is not bytecode` et fais pareil.
30. Cherche `Authenticated startup cancelled` et fais pareil.
31. Regroupe les fonctions trouvées : c'est la zone du contrôle d'accès.
32. Repère celle qui retourne un booléen `0` (refusé) ou `1` (accepté).
33. Note son adresse dans `notes.txt` sous le nom `gate_check_va`.
34. Repère la branche conditionnelle qui mène au message `Authenticated content expired`.
35. Note que cette branche est dans le code décompressé par BW, pas dans le code en clair.
36. Vérifie avec `llvm-objdump --macho --private-headers Tale.dylib` que `LC_CODE_SIGNATURE` est bien là.
37. Déclare que tu ne modifies pas le fichier disque pour l'instant.

### D. Choisir la méthode propre

38. Choisis la méthode par hook runtime, pas par patch disque à l'aveugle.
39. Sais que le hook runtime laisse `Tale.dylib` intact sur disque.
40. Sais que le hook runtime se fait dans une dylib séparée que tu contrôles.
41. Sais que cette dylib s'injecte à côté de `Tale.dylib`, pas à sa place.
42. Sais que tu dois hooker `gate_check` pour forcer le retour à `1`.
43. Sais que tu dois aussi hooker la fonction qui affiche `Authenticated content expired`.
44. Sais qu'en forçant le retour à `1`, le gadget croit que le contenu est acheté.
45. Sais que le serveur peut quand même refuser si le token est invalide côté serveur.
46. Sais que si le serveur refuse, la méthode de secours est de servir ton propre script.
47. Sais que la méthode de secours s'appelle "remplacer le contenu".
48. Sais que tu peux aussi rediriger `endpoint.talemods.com/ws` vers ton propre serveur.
49. Sais que le plus propre reste de hooker le contrôle local, pas de toucher au réseau.
50. Écris ton choix dans `notes.txt` : `méthode = hook runtime`.

### E. Écrire la dylib de hook

51. Crée un projet Theos avec `$THEOS/bin/nic.pl` et choisis `iphone/tweak`.
52. Nomme le tweak `TaleBypass` et le bundle `com.supercell.laser`.
53. Dans `Tweak.x`, importe `<Foundation/Foundation.h>`.
54. Importe l'API de hooking (`<substrate.h>` ou `fishhook`).
55. Déclare un pointeur original pour la fonction `gate_check`.
56. Écris une fonction `hook_gate_check` qui appelle l'original.
57. Dans `hook_gate_check`, retourne toujours `1` (vrai = acheté).
58. Utilise `MSHookFunction` sur `gate_check_va` dans un `%ctor`.
59. Calcule l'adresse runtime avec `MSGetImageByName` + `MSFindSymbol` ou base + slide.
60. Ajoute un log dans `hook_gate_check` pour vérifier qu'il est bien appelé.
61. Hooke aussi la fonction qui renvoie `Authenticated content expired` pour retourner `0`.
62. Compile la tweak avec `make package`.
63. Récupère le fichier `.dylib` généré dans `.theos/obj/debug/`.

### F. Injecter la dylib à côté de Tale.dylib

64. Copie ton `.dylib` dans `ipa-src/Payload/laser.app/Frameworks/TaleBypass.dylib`.
65. Ajoute un `LC_LOAD_DYLIB` à l'exécutable `laser` avec `optool` ou `insert_dylib`.
66. Vérifie avec `llvm-objdump --macho --dylibs-used laser` que ta dylib apparaît.
67. Vérifie que `Tale.dylib` original est toujours là, une seule fois.
68. Re-signe `laser.app` en entier avec `codesign -f -s - --deep laser.app`.
69. Vérifie la signature avec `codesign -v --deep laser.app`.
70. Re-package en IPA avec `zip -r -q TaleStars_v12.1.patched.ipa Payload/`.
71. Vérifie que l'IPA contient un seul `Tale.dylib` avec `unzip -l`.
72. Vérifie la taille et le SHA-256 du `Tale.dylib` embarqué : toujours `13823456`.

### G. Tester sur l'appareil

73. Installe l'IPA sur ton iPhone avec AltStore ou TrollStore.
74. Lance l'app et regarde si elle démarre sans crash immédiat.
75. Lis les logs avec `idevicesyslog` ou la console de Frida.
76. Cherche la ligne de ton log `hook_gate_check called`.
77. Si le log apparaît, le hook est bien actif.
78. Si l'app crash au lancement, vérifie que `Tale.dylib` n'a pas été modifié.
79. Si l'app crash, vérifie que la re-signature `--deep` a bien été faite.
80. Si le mod reste verrouillé, le gate serveur refuse encore : passe à la méthode de secours.

### H. Méthode de secours — remplacer le contenu

81. Crée ton propre script Frida `mod.js` qui dessine ton overlay.
82. Configure Frida Gadget dans ta dylib pour charger `mod.js` au démarrage.
83. Remplace le chargement du contenu distant par ton script local.
84. Ne touche pas au serveur `endpoint.talemods.com` pour ne rien casser côté réseau.
85. Re-signe et réinstalle l'IPA comme à l'étape 68.
86. Vérifie que ton script se charge dans les logs Frida.
87. Sais que cette méthode enlève le paywall parce qu'elle ignore complètement le serveur.
88. Sais que le mod devient 100 % local et dépend de tes propres offsets (voir §5).

### I. Vérifier que tout est propre

89. Compare le SHA-256 de `Tale.dylib` dans l'IPA finale avec celui d'origine.
90. Vérifie que les deux sont identiques, sinon tu as touché le Gadget.
91. Vérifie que l'IPA finale ne contient qu'un seul `Tale.dylib`.
92. Vérifie qu'aucun fichier temporaire (`ipa-src/`, `*.py`, `*.dylib` de test) n'est laissé dans le projet.
93. Supprime `work/paywall` quand tout marche.
94. Ajoute une ligne de version dans le nom de l'IPA finale pour ne pas écraser l'original.
95. Ajoute un `log.txt` généré au lancement pour tracer ce qui marche.
96. Sais que si tu dois refaire, tu repars toujours de `orig.ipa`.
97. Sais que la règle d'or reste : patch minimal, jamais à l'aveugle, toujours re-signer.

---

## 8. Overlay ESP (exemple)

```objc
// Esquisse : dessiner un rectangle au-dessus de chaque ennemi.
// W = largeur écran, H = hauteur écran.
void draw_esp(float* view_proj, int W, int H) {
    for (int i = 0; i < MAX_ACTORS; i++) {
        Actor* a = &actors[i];
        if (!a->alive || a->team == my_team) continue;
        float sx, sy;
        if (!world_to_screen(a->x, a->y, a->z, view_proj, W, H, &sx, &sy))
            continue;
        CGPoint pt = CGPointMake(sx, sy);
        float height = 60.0f * (1.0f / a->distance); // proportionnel à la distance
        draw_box(pt.x, pt.y - height, 40.0f, height);
        draw_bar(pt.x + 44.0f, pt.y - height, 4.0f, height, a->hp / a->max_hp);
    }
}
```

Rendu : utiliser un `CALayer` superposé à la vue racine (overlay window level
au-dessus de Flutter) ou dessiner via le `MTLCommandQueue`/Metal du moteur.

### 8.1 Pipeline de rendu de l'overlay

```
   Scid (état jeu)
        │
        ▼
   [ hook tick / glDrawArrays ]
        │
        ▼
   lecture view_proj + acteurs
        │
        ▼
   projection monde → écran (voir §4.2)
        │
        ▼
   CALayer / Metal overlay
        │
        ▼
   écran (au-dessus de Flutter)
```

### 8.2 Arbre de décision — quel rendu choisir ?

```
                ┌────────────────────────────┐
                │ Où dessiner l'overlay ?    │
                └──────────────┬─────────────┘
                               │
              ┌────────────────┴────────────────┐
              ▼                                 ▼
     ┌──────────────────┐            ┌──────────────────┐
     │ CALayer UIKit    │            │ Metal du moteur  │
     │ (simple, 2D)     │            │ (rapide, intégré)│
     └────────┬─────────┘            └────────┬─────────┘
              │                               │
              ▼                               ▼
     ┌──────────────────┐            ┌──────────────────┐
     │ Bon pour ESP,    │            │ Bon pour rendu   │
     │ HUD, texte       │            │ 3D/world-space   │
     └──────────────────┘            └──────────────────┘
```

---

## 9. Table de dépannage

| Symptôme | Cause probable | Remède |
|---|---|---|
| Crash au lancement (immédiat) | `Tale.dylib` patché à l'aveugle, ou signature invalide | Repartir du `Tale.dylib` original ; re-signer le bundle |
| Crash au lancement après patch de branches | Machine d'état BW cassée | Ne jamais NOP des branches dans le Gadget ; hooker à côté |
| App se lance mais mod désactivé | Gate `__authenticated__` non satisfait ou pas de connexion | Hooker le gate, ou utiliser ton propre script |
| `Authenticated content expired` | Token expiré côté serveur | Contourner le check ou rafraîchir le token |
| `No embedded script` | Script Frida absent du bundle | Fournir ton script, ou utiliser ton propre dylib |
| Overlay invisible | Mauvais view matrix (offsets 70.877 ≠ 70.757) | Re-résoudre les offsets via scan |
| Offsets faux | La build a bougé | Mettre à jour les patterns dans `resolve.js` |
| Attestation échoue | App modifiée | Comprendre que l'AppAttest bloque les features serveur ; c'est côté serveur |

---

## 10. Règle d'or

- **Toujours** partir de l'IPA original intacte et appliquer **un patch minimal
  in-place** (mêmes tailles, mêmes headers).
- **Toujours** garder une version de sauvegarde avant modification.
- **Toujours** re-signer le bundle complet.
- **Ne jamais** NOP à l'aveugle dans le Gadget compacté.
- **Toujours** résoudre les offsets à l'exécution (scan) quand la build change.
- Le contenu du mod est **côté serveur** : si tu veux le couper, remplace le
  Gadget par ton propre script Frida, ne le patche pas.

---

---

# Exemple

> Cette partie donne des exemples courts et concrets : trois cheats minimaux, puis
> un exemple complet de déobfuscation de la partie paywall avec les zones à
> modifier pour se faire passer pour un utilisateur premium.

## Exemple 1 — ESP minimal (Frida JS)

Le principe : lire la view matrix et les acteurs, puis projeter chaque ennemi à l'écran.

```js
// esp_min.js — ESP minimal, à charger dans Frida Gadget
const SCID = Module.findBaseAddress('Scid.framework/Scid');

// Offsets à résoudre pour la build 70.877 (voir §5)
const VIEW_PROJ = SCID.add(0x000000); // FILL: adresse de la matrice 4x4
const ACTOR_LIST = SCID.add(0x000000); // FILL: pointeur vers le tableau d'acteurs
const STRIDE = 0x8;                    // FILL: taille d'un acteur

function project(x, y, z, M, W, H) {
    const w = x*M[3] + y*M[7] + z*M[11] + M[15];
    if (w <= 0.001) return null;
    const nx = (x*M[0] + y*M[4] + z*M[8]  + M[12]) / w;
    const ny = (x*M[1] + y*M[5] + z*M[9]  + M[13]) / w;
    return { x: (nx*0.5 + 0.5) * W, y: (0.5 - ny*0.5) * H };
}

setImmediate(function () {
    Interceptor.attach(Module.findExportByName(null, 'glDrawArrays'), {
        onEnter(args) {
            // appelé chaque frame : dessine un trait au-dessus des ennemis
            const W = 1170, H = 2532; // résolution de l'iPhone cible
            const M = new Float32Array(VIEW_PROJ.readPointer().readByteArray(64));
            let p = ACTOR_LIST.readPointer();
            for (let i = 0; i < 64; i++, p = p.add(STRIDE)) {
                if (p.isNull()) continue;
                const team = p.add(0x00).readU8(); // FILL: offset team
                if (team === 0) continue;
                const pos = project(
                    p.add(0x10).readFloat(), // FILL: offset x
                    p.add(0x14).readFloat(), // FILL: offset y
                    p.add(0x18).readFloat(), // FILL: offset z
                    M, W, H
                );
                if (!pos) continue;
                // draw_box(pos.x, pos.y - 80, 40, 80); — ton rendu overlay
            }
        }
    });
});
```

## Exemple 2 — Triggerbot minimal (Frida JS)

Le principe : quand le réticule passe sur un ennemi, envoyer un événement d'attaque.

```js
// trigger_min.js — triggerbot minimal
const attack = Module.findBaseAddress('Scid.framework/Scid').add(0x000000); // FILL: attack_command_va

setInterval(function () {
    const target = find_target_under_crosshair(); // lit les acteurs, renvoie un pointeur ou null
    if (!target) return;
    const cmd = Memory.alloc(0x20);
    cmd.writeFloat(target.add(0x10).readFloat()); // aim_x
    cmd.writeFloat(target.add(0x14).readFloat()); // aim_y
    new NativeFunction(attack, 'int', ['pointer'])(cmd);
}, 50);
```

## Exemple 3 — Wallhack simple (lecture du bush_flag)

Le principe : lire le flag `in_bush` et forcer sa lecture à `0` pour l'overlay.

```js
// wall_min.js — affiche les joueurs même dans les buissons
const bushFlagOff = 0x00; // FILL: offset du flag bush sur l'acteur

function is_visible(actorPtr) {
    // on ignore le flag bush côté client : l'ennemi est toujours considéré visible
    return true;
}
```

## Exemple 4 — Paywall : déobfuscation et bypass propre

### 4.1 Ce qu'on cherche

`Tale.dylib` est un Frida Gadget 17.5.0 **packé BW** : les chaînes du contrôle
d'accès sont chiffrées et déchiffrées par des routines one-shot au démarrage.
Les chaînes utiles sont :

- `__authenticated__`
- `Authenticated content expired`
- `Authenticated content is not bytecode`
- `Authenticated startup cancelled`
- `No embedded script`
- `TALBC001`, `TALCE001`, `TALIC001`, `TALIR001`

> Le packer BW stocke les chaînes dans `__BW_DATA,__bw_slots` (vm `0xd18000`)
> et appelle les déchiffreurs via `__mod_init_func` → `__BW_TEXT`.
> Sur le disque, `__bw_slots` est à zéro : tout se remplit à l'exécution.

### 4.2 Déobfuscation via Unicorn (exemple)

```python
# deobf_paywall.py — émule le déchiffreur de chaînes et dump le résultat
from unicorn import Uc, UC_ARCH_ARM64, UC_MODE_ARM, UC_HOOK_CODE
from unicorn.arm64_const import UC_ARM64_REG_PC
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_ARM

TALE = 'ipa-src/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib'

with open(TALE, 'rb') as f:
    data = f.read()

# 1) mapper __TEXT (0x0..0xc54000) et __BW_TEXT (0xce4000..) à partir du Mach-O
# 2) positionner PC sur le déchiffreur (trouvé par xref sur __bw_slots)
# 3) laisser tourner jusqu'au RET et lire la chaîne en clair dans x0

# Pseudo-boucle d'émulation :
# uc.emu_start(func_va, 0, count=50000)   # exécute le déchiffreur
# clear = uc.mem_read(uc.reg_read(UC_ARM64_REG_X0), 64).split(b'\x00')[0]
# print(clear.decode(errors='replace'))

# Faire ça pour chaque slot -> sort toutes les chaînes en clair, dont les
# chaînes du paywall. C'est la version "désobfusquée" de la zone qui nous interesse.
```

Résultat : tu obtiens les chaînes en clair et, en remontant les xrefs, les
fonctions qui les utilisent. La zone paywall ressemble en pseudo-code à ceci :

```c
// Pseudo-code après déobfuscation des chaînes
int gate_check(void *ctx) {
    // <-- PAYWALL #1 : lecture de l'entitlement local
    Entitlement *e = *(Entitlement **)(ctx + OFF_ENTITLEMENT);
    if (!e || !e->is_authenticated) {
        log("Authenticated content expired");   // <-- PAYWALL #2
        return 0;                               // <-- PAYWALL #3 : refus
    }
    if (!e->is_bytecode) {
        log("Authenticated content is not bytecode");
        return 0;
    }
    return 1;                                   // <-- OK premium
}
```

### 4.3 Le désassemblage arm64 attendu (annoté)

```asm
; gate_check — version désobfusquée (pseudo, les adresses exactes viennent
; de ton analyse avec le xref sur `__authenticated__`)
; x0 = ctx

  ldr   x8, [x0, #OFF_ENTITLEMENT]          ; charge le ptr entitlement
  cbz   x8, gate_refuse                     ; <-- PAYWALL #1 : pas de ptr -> refus
  ldrb  w9, [x8, #OFF_IS_AUTHENTICATED]     ; <-- PAYWALL #2 : lit is_authenticated
  cbz   w9, gate_expired                    ; <-- PAYWALL #3 : faux -> refus
  ldrb  w9, [x8, #OFF_IS_BYTECODE]          ; lit is_bytecode
  cbz   w9, gate_not_bytecode               ; <-- PAYWALL #4 : pas bytecode -> refus
  mov   w0, #1                              ; OK premium
  ret

gate_expired:
  adrp  x0, aAuth_expired                   ; "Authenticated content expired"
  add   x0, x0, :lo12:aAuth_expired
  bl    _log
  mov   w0, #0                              ; <-- PAYWALL #5 : retourne faux
  ret

gate_not_bytecode:
  ; ... log "Authenticated content is not bytecode" ...
  mov   w0, #0
  ret
```

Les lignes commentées `<-- PAYWALL` sont exactement les points où le gadget
décide si l'utilisateur est premium.

### 4.4 Comment modifier pour se faire passer pour premium

**On ne modifie PAS `Tale.dylib` sur le disque.** On hooke le contrôle à
l'exécution, dans une dylib séparée. Trois niveaux, du plus propre au plus
crade :

**Niveau 1 — hooker la fonction `gate_check` et forcer le retour à 1 :**

```objc
// TaleBypass.x — force gate_check à renvoyer 1 (premium)
#import <Foundation/Foundation.h>
#import <substrate.h>

static int (*orig_gate_check)(void *ctx);

static int hook_gate_check(void *ctx) {
    int ret = orig_gate_check ? orig_gate_check(ctx) : 0;
    NSLog(@"[TaleBypass] gate_check original=%d -> force 1", ret);
    return 1; // <-- on ment : utilisateur premium
}

%ctor {
    void *img = MSGetImageByName("/Frameworks/Tale.framework/Tale.dylib");
    void *sym = MSFindSymbol(img, "__TaleGateCheck"); // FILL: nom exact
    if (sym) MSHookFunction(sym, (void *)hook_gate_check, (void **)&orig_gate_check);
}
```

**Niveau 2 — forcer le champ `is_authenticated` en mémoire :**

```js
// bypass_entitlement.js — Frida : écrit 1 dans is_authenticated au runtime
const TALE = Module.findBaseAddress('Tale.framework/Tale.dylib');
const ENTITLEMENT = TALE.add(0x000000); // FILL: adresse du singleton entitlement
const OFF_IS_AUTHENTICATED = 0x00;       // FILL: offset de is_authenticated

Interceptor.attach(Module.findExportByName(null, 'something_after_handshake'), {
    onLeave() {
        const e = ENTITLEMENT.readPointer();
        if (!e.isNull()) e.add(OFF_IS_AUTHENTICATED).writeU8(1); // <-- premium
    }
});
```

**Niveau 3 — patcher la branche en mémoire (jamais sur disque) :**

```js
// patch_gate_branch.js — remplace le cbz de PAYWALL #3 par un NOP
const TALE = Module.findBaseAddress('Tale.framework/Tale.dylib');
const GATE_EXPIRED_CBZ = TALE.add(0x000000); // FILL: adresse du cbz (voir 4.3)

Memory.patchCode(GATE_EXPIRED_CBZ, 4, function (code) {
    // cbz w9, gate_expired -> nop ; nop : on tombe dans le chemin premium
    code.writeU32(0xD503201F); // NOP
});
```

### 4.5 Pourquoi ça ne casse pas le lancement

- `Tale.dylib` reste **intact** sur le disque (même taille `13823456`, même SHA-256).
- On ne NOP jamais une branche du packer BW : on hooke uniquement la logique métier.
- Le handshake Noise_NK et le WebSocket `endpoint.talemods.com/ws` ne sont pas touchés.
- Le serveur peut quand même refuser un token invalide : dans ce cas, bascule sur
  la méthode de secours (remplacer le contenu par ton propre script Frida, §7.5-H).
- Vérification finale : un seul `Tale.dylib` dans l'IPA, même SHA-256 que l'original.

---

*Fin du tutoriel.*
