# Tutoriel — Réaliser un cheat Brawl Stars iOS (arm64) de A à Z

> [!IMPORTANT]
> Cible : **Brawl Stars iOS** (`com.supercell.laser`), build **70.877**, **arm64**, dylib injectée.
> Ce document décrit le pipeline complet : outillage, logique du jeu, offsets, injection, overlay, anti-triche.
> Tout est publié à des fins d'ingénierie personnelle et de recherche sur des appareils que tu contrôles.

> [!NOTE]
> Toutes les commandes sont données pour **bash** (macOS, Linux ou Git Bash sous Windows).
> Les chemins utilisent des `/` partout. Les exemples supposent que tu travailles à la racine du projet.

---

## Table des matières

- [0. Vue d'ensemble — la chaîne complète](#0-vue-densemble--la-chaîne-complète)
- [1. Outils nécessaires](#1-outils-nécessaires)
- [2. Architecture de l'IPA Brawl Stars](#2-architecture-de-lipa-brawl-stars)
- [3. Outils d'analyse statique (pas à pas)](#3-outils-danalyse-statique-pas-à-pas)
- [4. Logique du jeu](#4-logique-du-jeu)
- [5. Trouver et maintenir les offsets](#5-trouver-et-maintenir-les-offsets)
- [6. Construire et injecter une dylib](#6-construire-et-injecter-une-dylib)
- [7. Le système de mods Tale et le paywall](#7-le-système-de-mods-tale-et-le-paywall)
  - [7.5 Paywall — enlever proprement le paywall de TaleStars](#75-paywall--enlever-proprement-le-paywall-de-talestars)
- [8. Overlay ESP](#8-overlay-esp)
- [9. Anti-triche et détectabilité](#9-anti-triche-et-détectabilité)
- [10. Dépannage et crashs](#10-dépannage-et-crashs)
- [11. Feuille de route, FAQ, glossaire](#11-feuille-de-route-faq-glossaire)
- [Exemple](#exemple)

---

## 0. Vue d'ensemble — la chaîne complète

```mermaid
flowchart LR
    A[IPA brute<br/>TaleStars_v12.1.ipa] --> B[Analyse<br/>Mach-O + offsets]
    B --> C[Dylib / Tweak<br/>Theos]
    C --> D[IPA patché<br/>re-signé]
    D --> E[iPhone<br/>test + logs]
    B --> F[Scid / laser<br/>logique du jeu]
    F --> C
    E --> G{Ça lance ?}
    G -->|Oui| H[Ship]
    G -->|Non| I[Lire log.txt]
    I --> B
```

```mermaid
sequenceDiagram
    autonumber
    participant SB as SpringBoard
    participant D as dyld
    participant L as laser (exécutable)
    participant S as Scid.framework
    participant X as laserx.framework
    participant T as Tale.framework/Tale.dylib
    participant W as endpoint.talemods.com/ws

    SB->>D: lance l'app
    D->>L: mappe l'exécutable principal
    L->>S: charge Scid (logique bataille)
    L->>X: charge laserx (réseau + crypto)
    L->>T: charge Tale.dylib (Frida Gadget BW-packed)
    T->>T: déchiffre ses chaînes (__bw_slots)
    T->>W: connexion WebSocket (Noise_NK)
    W-->>T: script de mod + entitlement
    T->>T: vérifie __authenticated__
    T->>L: exécute le script dans le processus
```

### 0.1 Le flux de chargement en détail

```mermaid
graph TD
    A[dyld démarre laser] --> B{LC_LOAD_DYLIB trouvé ?}
    B -->|@rpath/laserx| C[Charge laserx.framework]
    B -->|@rpath/Tale.framework/Tale.dylib| D[Charge Tale.dylib]
    C --> E[Initialise OpenSSL + Noise]
    D --> F[Exécute __mod_init_func]
    F --> G[Gadget bootstrap BW]
    G --> H{__bw_slots rempli ?}
    H -->|Oui| I[Déchiffre le state machine]
    H -->|Non| J[Les stubs __BW_TEXT touchent brk #0x4257]
    I --> K[Connexion ws://endpoint.talemods.com/ws]
    J --> L[Crash SIGTRAP au lancement]
    K --> M[Handshake Noise_NK 25519 AESGCM SHA256]
    M --> N{Authentifié ?}
    N -->|Oui| O[Script du mod exécuté]
    N -->|Non| P[Message 'Authenticated content expired']
```

> [!TIP]
> Garde toujours à portée de main trois fichiers : l'IPA original, le dossier `work/` de travail, et `log.txt` écrit par la version patchée.
> Sans log, un crash iOS ne laisse presque rien d'exploitable.

### 0.2 Les décisions d'architecture, figées

| Décision | Choix | Pourquoi |
|---|---|---|
| Format de patch | Édition **in-place** dans `Tale.dylib` | Taille, en-tête et load commands identiques |
| Recompression IPA | Directe sur les entrées modifiées | Évite de recompresser 1,3 Go inutilement |
| Nombre de `Tale.dylib` | **Exactement un** | L'ancien dylib « fantôme » entre en conflit |
| Emplacement du log | `log.txt` dans le conteneur Documents | Accessible sans jailbreak via Filza / partage de fichiers |
| Version | Bump à chaque build | Permet de savoir quel binaire tourne sur l'appareil |
| Source de vérité | IPA original jeté **seulement** après vérif SHA-256 | Retour arrière garanti |

```mermaid
graph LR
    A[Chaque build] --> B{Bump version}
    B --> C[log.txt reset / horodaté]
    C --> D[Patch minimal]
    D --> E{Hash + taille identiques ?}
    E -->|Oui| F[Repack direct]
    E -->|Non| G[Abandon, revoir le patch]
```

---

## 1. Outils nécessaires

### 1.1 Machine de travail (PC)

| Outil | Rôle | Installation |
|---|---|---|
| Python 3.11+ | scripts d'analyse Mach-O, patch, repack | site officiel / gestionnaire de paquets |
| `llvm-objdump` | désassemblage arm64 | LLVM natif |
| `otool` | load commands, dylibs liées | macOS (Xcode) ou llvm-otool |
| Hopper / IDA / Ghidra | inspection statique | version de ton choix |
| `class-dump` / `objc2` | extraction d'en-têtes Objective-C | GitHub |
| `ldid` | signature ad-hoc | Theos / package |
| `capstone` (Python) | désassemblage programmatique | `pip install capstone` |
| `unicorn` (Python) | émulation de routines | `pip install unicorn` |
| `frida-tools` | instrumentation dynamique | `pip install frida-tools` |
| `zip` / `7z` | manipulation de l'IPA | natif |

```bash
# environnement Python minimal
python3 -m venv .venv
source .venv/bin/activate        # Linux/macOS
# .venv\Scripts\activate.bat     # Invite de commandes
# source .venv/Scripts/activate  # Git Bash
pip install capstone unicorn frida-tools lief
```

### 1.2 Côté appareil

- iPhone ou iPad **jailbreaké** (Palera1n, Dopamine, TrollStore selon la version d'iOS).
- **OpenSSH** sur l'appareil pour l'accès root.
- **frida-server** arm64 aligné sur la version de Frida utilisée.
- **afc / Filza / Sileo** pour le transfert de fichiers.
- **AltStore / TrollStore / sideload** pour installer l'IPA re-signée.

> [!WARNING]
> Un IPA re-signé avec une signature *ad-hoc* ne s'installe pas sur un iOS non jailbreaké sans sideload signé (compte développeur, AltStore, TrollStore).
> Vérifie que ton câble et ta version d'iOS acceptent le mode choisi **avant** de flasher 1,3 Go.

### 1.3 Outils de construction de dylib

```mermaid
graph TD
    A[Theos] --> B[$THEOS défini]
    B --> C[NIC / ldid]
    A --> D[Clang croisé arm64-apple-ios]
    D --> E[dylib pour iphoneos]
    E --> F[ldid -S]
    F --> G[LC_LOAD_DYLIB injecté dans laser]
```

```bash
# Théos : variables d'environnement typiques
export THEOS=$HOME/theos
export PATH=$THEOS/bin:$PATH
```

### 1.4 Frida Gadget officiel

Le gadget embarqué dans TaleStars est un **Frida Gadget 17.5.0** iOS universel, re-packé avec BW (un packer qui remplace les chaînes par des slots déchiffrés au runtime). Pour comparer :

```bash
# SHA-256 d'un gadget officiel 17.5.0 (arm64 slice)
shasum -a 256 gadget.dylib
```

| Fichier | Taille (octets) | Remarque |
|---|---|---|
| `gadget.dylib` (universel) | 38 699 200 | build officiel 17.5.0 |
| `arm64.dylib` | 18 823 776 | slice arm64 extraite |
| `Tale.dylib` (IPA) | 13 823 456 | gadget BW-packed, cible du patch |

> [!CAUTION]
> Ne remplace **jamais** `Tale.dylib` par le gadget officiel ou par une version recompilée sans raison : les load commands, la taille et les chaînes diffèrent, et le processus ne se lance plus.
> Le seul patch sûr est **minimal et in-place**.

---

## 2. Architecture de l'IPA Brawl Stars

```mermaid
graph TD
    A[TaleStars_v12.1.ipa] --> B[Payload/laser.app]
    B --> C[laser exécutable]
    B --> D[Info.plist]
    B --> E[_CodeSignature/CodeResources]
    B --> F[Frameworks/]
    F --> G[Scid.framework - logique bataille]
    F --> H[laserx.framework - réseau crypto]
    F --> I[Tale.framework/Tale.dylib - Frida Gadget]
    F --> J[Flutter.framework - UI]
    F --> K[Firebase Zendesk etc.]
```

### 2.1 Les load commands qui comptent

```bash
# exécutable principal
llvm-objdump --macho --dylibs-used Payload/laser.app/laser
# dylibs chargées par Tale.dylib
llvm-objdump --macho --dylibs-used Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

Sortie attendue (extrait) :

```text
Payload/laser.app/laser:
  @rpath/laserx.framework/laserx
  @rpath/Tale.framework/Tale.dylib
```

```text
Payload/laser.app/Frameworks/Tale.framework/Tale.dylib:
  @rpath/laserx.framework/laserx
```

### 2.2 Info.plist clefs

| Clef | Valeur |
|---|---|
| `CFBundleIdentifier` | `com.supercell.laser` |
| `CFBundleShortVersionString` | `70.877` |
| `CFBundleVersion` | `70.877` |
| `CFBundleExecutable` | `laser` |
| `CFBundleDisplayName` | `Brawl Stars` |

```plist
<!-- Info.plist de Tale.framework -->
<key>CFBundleIdentifier</key><string>re.frida.gadget</string>
<key>CFBundleShortVersionString</key><string>17.5.0</string>
<key>CFBundleExecutable</key><string>Tale.dylib</string>
```

### 2.3 Qui fait autorité ?

```mermaid
graph LR
    subgraph Client
    C1[Scid logic battle]
    C2[laserx réseau]
    C3[Tale Gadget mods]
    C4[laser UI]
    end
    subgraph Serveur Supercell
    S1[Validation PV/dégâts]
    S2[Inputs autoritatifs]
    end
    C1 -->|envoie inputs| S1
    S1 -->|état corrigé| C2
    C3 -->|lecture mémoire| C1
    C3 -->|écriture locale visuelle| C4
```

> [!IMPORTANT]
> Les cheats **visuels** (ESP, wallhack, overlay) restent purement locaux et marchent toujours.
> Les cheats **de logique** (dégâts, vitesse, munitions infinies) doivent passer par un paquet que le serveur valide ; la plupart du temps le serveur rejette ou écrase la valeur.

### 2.4 Tailles et sections de Tale.dylib

| Segment | VM | Fichier | Remarque |
|---|---|---|---|
| `__TEXT` | `0x0..0xc54000` | `0x0..0xc54000` | code + const + cstring |
| `__DATA_CONST` | `0xc54000..0xcd8000` | `0xc54000..0xcd8000` | `__mod_init_func` à `0xc54000` (10 pointeurs) |
| `__DATA` | `0xcd8000..0xd14000` | `0xcd8000..0xce4000` | `__data` + `__bss` |
| `__BW_TEXT` | `0xd14000..0xd18000` | `0xce4000..0xce8000` | 10 stubs, `brk #0x4257` |
| `__BW_DATA` | `0xd18000..0xd1c000` | `0xce8000..0xcec000` | `__bw_slots` (0x50 octets) |
| `__LINKEDIT` | `0xd1c000..0xd60000` | `0xcec000..0xd2ede0` | signatures, tables |

```mermaid
graph TD
    A[lc 0xc54000 __mod_init_func] --> B[10 pointeurs]
    B --> C[__BW_TEXT stub 0xd14000]
    C --> D[brk #0x4257]
    E[__BW_DATA 0xce8000] --> F[__bw_slots 0x50 octets]
    F --> G{Rempli au runtime ?}
    G -->|Oui| H[state machine déchiffrée]
    G -->|Non| D
```

---

## 3. Outils d'analyse statique (pas à pas)

### 3.1 Extraire l'IPA

```bash
mkdir -p work/ipa-orig
unzip -o TaleStars_v12.1.ipa -d work/ipa-orig/
```

```bash
# vérifier qu'il n'y a qu'un seul Tale.dylib
find work/ipa-orig -name 'Tale.dylib' -ls
```

### 3.2 Vérifier archs et load commands

```bash
llvm-objdump --macho --private-headers work/ipa-orig/Payload/laser.app/laser > work/laser.headers.txt
llvm-objdump --macho --dylibs-used work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

### 3.3 Lister les chaînes utiles

```bash
strings -a -n 6 work/ipa-orig/Payload/laser.app/Frameworks/Scid.framework/Scid > work/scid_strings.txt
strings -a -n 6 work/ipa-orig/Payload/laser.app/Frameworks/laserx.framework/laserx > work/laserx_strings.txt
strings -a -n 6 work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib > work/tale_strings.txt
```

### 3.4 Suivre un offset par xref

```mermaid
graph TD
    A[Chaîne trouvée dans strings] --> B[Adresse virtuelle de la chaîne]
    B --> C[chercher ADRP+ADD vers cette adresse]
    C --> D{Trouvé ?}
    D -->|Oui| E[Fonction qui référence la chaîne]
    D -->|Non| F[Pattern scan / signature]
    E --> G[Lire le code autour]
    F --> H[Ghidra : Analyze + xrefs]
    H --> G
    G --> I[Identifier l'accès struct membre + offset]
```

```bash
# exemple : chercher une chaîne puis ses xrefs dans le désassemblage
grep -n "Authenticated content expired" work/tale_strings.txt
llvm-objdump -d --no-show-raw-insn work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib > work/tale.asm
```

### 3.5 Le pipeline d'analyse outillé

```mermaid
flowchart TB
    S[IPA] --> U[unzip]
    U --> H[headers + dylibs]
    U --> ST[strings par binaire]
    U --> DIS[désassemblage]
    ST --> X[xrefs]
    DIS --> X
    X --> F[fonctions candidates]
    F --> E[émulation Unicorn]
    E --> V[vérification runtime Frida]
    V --> D[offsets stabilisés]
```

> [!TIP]
> Pour un binaire arm64 iOS, `adrp xN, page` + `add xN, xN, #lo12` est la forme d'adressage la plus fréquente pour une chaîne.
> Un xref vers une chaîne = souvent un log, un nom de classe ou une clé.

### 3.6 Désassembler proprement avec Capstone

```python
# work/disasm_window.py — affiche une fenêtre désassemblée d'un binaire Mach-O
import sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_ARM

def disasm_slice(path: str, vaddr: int, size: int, text_vaddr: int, text_fileoff: int) -> None:
    with open(path, "rb") as fh:
        fh.seek(text_fileoff + (vaddr - text_vaddr))
        blob = fh.read(size)
    md = Cs(CS_ARCH_ARM64, CS_MODE_ARM)
    for ins in md.disasm(blob, vaddr):
        print(f"{ins.address:08x}: {ins.mnemonic:8s} {ins.op_str}")

if __name__ == "__main__":
    disasm_slice(sys.argv[1], int(sys.argv[2], 16), int(sys.argv[3], 16),
                 int(sys.argv[4], 16), int(sys.argv[5], 16))
```

### 3.7 Le hash de référence

```bash
sha256sum TaleStars_v12.1.ipa            # Linux
shasum -a 256 TaleStars_v12.1.ipa        # macOS
sha256sum work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

Attendu pour le `Tale.dylib` d'origine :

| Champ | Valeur |
|---|---|
| Taille | `13823456` octets |
| SHA-256 | `32f093b3cf27cc062402f4cbf6e58d67be54b14105893091b29b7876145a8ba5` |

---

## 4. Logique du jeu

### 4.1 Le modèle général

```mermaid
graph LR
    subgraph Input
    I1[Toucher/écran]
    I2[Commandes agent]
    end
    subgraph Simulation
    L1[LogicPlayer]
    L2[Classe LogicBattle]
    L3[LogicGameObject]
    L4[LogicCharacter]
    end
    subgraph Rendu
    R1[View matrix]
    R2[Overlay Esp]
    R3[Rendu natif]
    end
    I1 --> L1
    I2 --> L2
    L1 --> L2
    L2 --> L3
    L3 --> L4
    L2 --> R1
    R1 --> R3
    R1 --> R2
```

### 4.1.1 Cycle d'une frame

```mermaid
sequenceDiagram
    participant U as Utilisateur
    participant F as Flutter / input
    participant B as LogicBattle
    participant C as LogicCharacter
    participant V as Caméra
    participant R as GPU

    U->>F: touche l'écran
    F->>B: convertit en commande d'action
    B->>C: applique dégâts / déplacement local
    C-->>B: état (hp, position, team)
    B->>V: met à jour view matrix
    V->>R: rend la scène
    B->>B: prochain tick (~50 ms)
```

> [!NOTE]
> Le tick logique de Brawl Stars iOS tourne autour de 20 Hz (50 ms).
> Un cheat qui lit la mémoire à 60 Hz lit plusieurs fois la même frame ; il faut donc lisser ou lire au rythme du tick.

### 4.1.2 Mémoire d'un acteur

```mermaid
graph TD
    A[Acteur = objet logique] --> B[+0x00 pointeur vtable]
    A --> C[+0x08 position x/y/z]
    A --> D[+0x1C team id]
    A --> E[+0x20 hp]
    A --> F[+0x24 max_hp]
    A --> G[+0x28 bushy ou non]
    A --> H[+0x2C alive]
    A --> I[+0x30 index chaîne]
```

Table indicative des champs à retrouver :

| Champ | Type | Signification | Offset (exemple) |
|---|---|---|---|
| `pos.x` | float | coordonnée monde X | `+0x08` |
| `pos.y` | float | coordonnée monde Y | `+0x0C` |
| `pos.z` | float | hauteur | `+0x10` |
| `team` | uint8 | équipe (0/1) | `+0x1C` |
| `hp` | int16 | points de vie courants | `+0x20` |
| `max_hp` | int16 | PV max | `+0x24` |
| `bush_flag` | uint8 | dans un buisson | `+0x28` |
| `alive` | uint8 | vivant | `+0x2C` |
| `name_ptr` | ptr | nom du joueur | `+0x30` |

> [!WARNING]
> Ces offsets sont **illustratifs** pour la build 70.877 : ils changent à chaque mise à jour.
> La méthode de découverte est en [section 5](#5-trouver-et-maintenir-les-offsets).

### 4.2 Calcul des dégâts

```mermaid
flowchart TD
    A[Attaque touche la cible] --> B{Vivante ?}
    B -->|Non| Z[Ignorée]
    B -->|Oui| C{Équipe différente ?}
    C -->|Non| Z
    C -->|Oui| D{Dans un buisson ?}
    D -->|Oui| E{Visible par l'attaquant ?}
    E -->|Non| Z
    E -->|Oui| F[Dégâts appliqués]
    D -->|Non| F
    F --> G{hp - dégâts <= 0 ?}
    G -->|Oui| H[alive = 0, mort]
    G -->|Non| I[hp = hp - dégâts]
```

### 4.3 Où un cheat intervient

```mermaid
graph TD
    A[Par toi : cheat visuel] -->|lecture seule| B[View matrix + positions]
    B --> C[ESP / overlay / wallhack]
    D[Par toi : modification de logique] -->|écriture locale| E[HP, vitesse, munitions]
    E --> F{Paquet envoyé au serveur ?}
    F -->|Oui| G[Rejet ou correction serveur]
    F -->|Non| H[Simulation locale désynchronisée]
```

### 4.4 Pipeline de projection

```mermaid
flowchart TD
    A[Point monde x/y/z] --> B[Multiplie par view matrix]
    B --> C{w = m12*x + m13*y + m14*z + m15}
    C -->|w <= 0| D[Hors écran : ignorer]
    C -->|w > 0| E[x' = x/w, y' = y/w]
    E --> F{0 <= x' <= 1 et 0 <= y' <= 1 ?}
    F -->|Non| D
    F -->|Oui| G{x' et y' dans le cadre utile ?}
    G -->|Non| D
    G -->|Oui| H[Dessine le marqueur]
```

```text
Formule monde → écran (convention Source-like) :

  p_screen.x = (m[0]*x + m[4]*y + m[8]*z  + m[12]) / w
  p_screen.y = (m[1]*x + m[5]*y + m[9]*z  + m[13]) / w
  w          =  m[3]*x + m[7]*y + m[11]*z + m[15]

  screen_x = (p_screen.x * 0.5 + 0.5) * largeur_écran
  screen_y = (1 - (p_screen.y * 0.5 + 0.5)) * hauteur_écran
```

En bloc centré :

$$
p_{\text{écran}} = \left( \frac{m_{00}x + m_{01}y + m_{02}z + m_{03}}{w}, \; \frac{m_{10}x + m_{11}y + m_{12}z + m_{13}}{w} \right)
$$

$$
w = m_{30}x + m_{31}y + m_{32}z + m_{33}
$$

### 4.5 Arbre de décision « faut-il dessiner cet ennemi ? »

```mermaid
flowchart TD
    A[Acteur lu] --> B{alive ?}
    B -->|Non| Z[Skip]
    B -->|Oui| C{team == moi ?}
    C -->|Oui| Z
    C -->|Non| D{w > 0.1 ?}
    D -->|Non| Z
    D -->|Oui| E{Dans l'écran ?}
    E -->|Non| Z
    E -->|Oui| F{Dans un buisson ?}
    F -->|Oui| G{bush_visible ou forcé ?}
    G -->|Non| Z
    G -->|Oui| H[Dessine]
    F -->|Non| H
```

### 4.6 Arbre de décision « est-ce détectable ? »

```mermaid
flowchart TD
    A[Modification] --> B{Touche au serveur ?}
    B -->|Non| C[Local uniquement]
    B -->|Oui| D{Changement de logique ?}
    D -->|Non| E[Visuel, indétectable par le serveur]
    D -->|Oui| F{Valeur plausible ?}
    F -->|Non| G[Rejet / ban probable]
    F -->|Oui| H[Anomalie statistique détectable]
```

### 4.7 Le handshake réseau et le gate

```mermaid
sequenceDiagram
    participant T as Tale Gadget
    participant W as endpoint.talemods.com/ws
    participant S as Serveur Supercell

    T->>W: ouverture WebSocket
    T->>W: Noise_NK_25519_AESGCM_SHA256 handshake
    W-->>T: clé de session
    T->>W: TALBC001 (begin)
    W-->>T: TALCE001 (challenge)
    T->>W: TALIC001 (init)
    W-->>T: TALIR001 (init response)
    T->>T: vérifie __authenticated__
    alt authentifié
        T->>T: exécute le script du mod
    else non authentifié
        T->>T: 'Authenticated content expired'
    end
    T->>S: trafic normal du jeu
```

### 4.8 Les chaînes sensibles du Gadget

| Chaîne | Où elle sert |
|---|---|
| `__authenticated__` | clé interne du gate d'entitlement |
| `__embedded__` | marqueur script embarqué |
| `Authenticated content expired` | message affiché quand l'abonnement expire |
| `Authenticated content is not bytecode` | vérification de format du script |
| `Authenticated startup cancelled` | annulation au démarrage |
| `No embedded script` | pas de script dans le gadget |
| `TALBC001` / `TALCE001` / `TALIC001` / `TALIR001` | types de paquets du protocole |
| `TALE-WS-NK/v2` | nom du protocole Noise |
| `Noise_NK_25519_AESGCM_SHA256` | suite cryptographique |
| `endpoint.talemods.com/ws` | serveur d'entitlement |

```bash
# toutes les chaînes Tale-only (absentes d'un gadget stock)
grep -Ei "authenticated|TAL|Noise|embedded|talemods" work/tale_strings.txt
```

---

## 5. Trouver et maintenir les offsets

### 5.1 Vue d'ensemble

```mermaid
flowchart TB
    A[Installer la même version sur PC/émulateur ou appareil] --> B[Chercher une valeur connue en mémoire]
    B --> C[Filtrer : changer la valeur en jeu]
    C --> D[Identifier l'adresse qui bouge]
    D --> E[Backtracer la structure]
    E --> F[Noter les offsets relatifs]
    F --> G[Vérifier sur relance]
    G --> H[Stocker dans offsets.json]
```

### 5.2 Méthode xref

```mermaid
graph TD
    A[Fonction 'getHp' ou chaîne proche] --> B[adrp/add vers le champ]
    B --> C[LDR depuis l'objet + offset]
    C --> D[Offset relatif = difference]
    D --> E[Valider par lecture runtime]
```

### 5.2.1 Trouver un offset — arbre

```mermaid
flowchart TD
    A[Champ recherché] --> B{Symbole connu ?}
    B -->|Oui| C[nm / class-dump]
    B -->|Non| D{Chaîne identifiable ?}
    D -->|Oui| E[xrefs vers la chaîne]
    D -->|Non| F[Pattern scan]
    C --> G[Lire offset dans le code]
    E --> G
    F --> G
    G --> H{Valeur cohérente en runtime ?}
    H -->|Non| F
    H -->|Oui| I[Stocker + commenter la build]
```

### 5.3 Fichier `offsets.json`

Tous les offsets doivent vivre **au même endroit**, avec la build d'origine :

```json
{
  "game": "com.supercell.laser",
  "build": "70.877",
  "image": "Scid.framework/Scid",
  "offsets": {
    "battle": {
      "local_player": "0x000000",
      "entity_list": "0x000000",
      "view_matrix": "0x000000",
      "tick_count": "0x000000"
    },
    "actor": {
      "pos_x": "0x08",
      "pos_y": "0x0C",
      "pos_z": "0x10",
      "team": "0x1C",
      "hp": "0x20",
      "max_hp": "0x24",
      "bush": "0x28",
      "alive": "0x2C"
    },
    "functions": {
      "attack_command": "0x000000"
    }
  }
}
```

> [!CAUTION]
> Ne code jamais un offset en dur dans plusieurs fichiers.
> Un seul fichier de configuration, une seule source de vérité, un commentaire avec la build qui l'a validé.

### 5.4 Table de dépannage des offsets

| Symptôme | Cause probable | Correction |
|---|---|---|
| ESP vide | view matrix ou entity list décalé | re-scanner, vérifier la build |
| ESP dessine n'importe où | view matrix transposée | inverser l'ordre des lignes |
| Crash lecture | offset d'acteur faux | borner le nombre d'acteurs, valider les pointeurs |
| HP faux | int16 vs float | vérifier la largeur |
| Tout marche puis plus rien après update | offsets périmés | bump `build` + re-scan |

### 5.5 Méthode pattern scan

```mermaid
graph TD
    A[Code d'origine arm64] --> B[Séquence d'octets stable]
    B --> C[IMG basse - signature]
    C --> D{Occurrences}
    D -->|1| E[Adresse fiable]
    D -->|>1| F[Affiner la signature]
    F --> C
```

### 5.6 Test runtime avec Frida (lecture seule)

```js
// work/scan.js — vérifie qu'un offset d'acteur est lisible sans crash
const base = Module.findBaseAddress("Scid");
if (base === null) {
  console.log("Scid introuvable");
} else {
  console.log("Scid @ " + base);
  const candidate = base.add(0x0); // remplacer par l'offset validé
  try {
    const first = candidate.readPointer();
    console.log("pointeur: " + first);
  } catch (e) {
    console.log("lecture refusée: " + e);
  }
}
```

### 5.7 Maintenir les offsets entre builds

```mermaid
graph LR
    A[Build N offsets] --> B[Build N+1]
    B --> C{Diff des binaires}
    C -->|Code inchangé| D[Réutiliser]
    C -->|Code modifié| E[Re-scanner]
    E --> F[diff offsets]
    F --> G[Valider + bump]
```

---

## 6. Construire et injecter une dylib

### 6.1 Pourquoi une dylib séparée plutôt qu'un patch aveugle

```mermaid
flowchart TD
    A[Choisir le support] --> B{Le code visé est-il dans un fichier protégé/packé ?}
    B -->|Non| C[Patch disque in-place possible]
    B -->|Oui| D[Ne pas patcher à l'aveugle]
    D --> E[Ecrire une dylib de hook runtime]
    E --> F[Injection dans laser]
    F --> G[MSHookFunction]
    C --> H[Vérification hash/taille]
    H --> G
```

> [!IMPORTANT]
> Sur un binaire packé type Frida Gadget, modifier des branches sans comprendre le state machine casse le gadget et empêche le lancement.
> La méthode propre est le **hook runtime** dans une dylib séparée, ou un patch **minimal et isolé** dans `Tale.dylib` avec vérification immédiate des hashes.

### 6.2 Projet Theos minimal

```makefile
# Makefile — Tweak avancée (Logos)
TARGET := iphone:clang:latest:15.0
INSTALL_TARGET_PROCESSES := laser

include $(THEOS)/makefiles/common.mk

TWEAK_NAME := strikepack

strikepack_FILES := Tweak.x
strikepack_CFLAGS := -fobjc-arc
strikepack_FRAMEWORKS := Foundation UIKit CoreGraphics

include $(THEOS_MAKE_PATH)/tweak.mk
```

### 6.3 Hook runtime avec `MSHookFunction`

```objc
// Tweak.x — exemple de squelette de hook
#import <Foundation/Foundation.h>
#import <substrate.h>
#import <UIKit/UIKit.h>
#import <dlfcn.h>

static void *scidBase = NULL;

static void logLine(NSString *msg) {
    NSString *path = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/log.txt"];
    NSDateFormatter *fmt = [[NSDateFormatter alloc] init];
    fmt.dateFormat = @"yyyy-MM-dd HH:mm:ss";
    NSString *line = [NSString stringWithFormat:@"[%@] %@\n",
                      [fmt stringFromDate:[NSDate date]], msg];
    NSFileHandle *fh = [NSFileHandle fileHandleForWritingAtPath:path];
    if (!fh) {
        [line writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
    } else {
        [fh seekToEndOfFile];
        [fh writeData:[line dataUsingEncoding:NSUTF8StringEncoding]];
        [fh closeFile];
    }
}

%ctor {
    scidBase = (void *)dlopen("/usr/lib/libsubstrate.dylib", RTLD_NOW);
    logLine(@"strikepack chargée");
}
```

```objc
// Tweak.x — hook d'une fonction avec signature connue
// typedef int (*gate_check_t)(void *ctx);
// static int (*orig_gate_check)(void *ctx);
// static int hook_gate_check(void *ctx) {
//     int result = orig_gate_check(ctx);
//     logLine([NSString stringWithFormat:@"gate_check -> %d", result]);
//     return 1; // force premium
// }
// %ctor {
//     void *sym = MSFindSymbol(NULL, "_gate_check");
//     if (sym) {
//         MSHookFunction(sym, (void *)hook_gate_check, (void **)&orig_gate_check);
//         logLine(@"gate_check hooké");
//     }
// }
```

### 6.4 Injecter la dylib dans l'exécutable

```mermaid
graph TD
    A[dylib compilée] --> B[ldid -S dylib]
    B --> C[Insérer LC_LOAD_DYLIB dans laser]
    C --> D[Re-signer laser]
    D --> E[Repacker l'IPA]
    E --> F{Vérif : un seul Tale.dylib}
    F -->|Oui| G[Installer]
    F -->|Non| H[Corriger les doublons]
```

```python
# work/inject_load.py — ajoute un LC_LOAD_DYLIB à un Mach-O (extrait)
import struct

def add_load_dylib(macho_path: str, dylib_path: str) -> bool:
    # Opération destructive sur le header : à toujours tester sur une copie.
    with open(macho_path, "rb") as fh:
        data = bytearray(fh.read())
    magic = struct.unpack_from("<I", data, 0)[0]
    if magic != 0xfeedfacf:
        return False
    ncmds, sizeofcmds = struct.unpack_from("<II", data, 0x10)
    cmd_size = 24 + ((len(dylib_path) + 1 + 7) & ~7)
    if cmd_size > 0x1000:
        return False
    struct.pack_into("<I", data, 0x10, ncmds + 1)
    struct.pack_into("<I", data, 0x14, sizeofcmds + cmd_size)
    # l'écriture réelle du load command doit gérer header + padding ;
    # ce squelette d'analyse sert de point de départ, pas de version finale.
    with open(macho_path, "wb") as fh:
        fh.write(data)
    return True
```

> [!WARNING]
> Ajouter un load command grandit le header et décale tout ce qui suit : ce n'est **pas** une édition in-place.
> Si tu ne peux pas maintenir la taille du binaire, préfère un chargement par `dlopen` depuis une dylib déjà présente, ou un hook dans une tweak externe.

### 6.5 Alternative : injection via `LC_LOAD_UPWARD_DYLIB`

```text
LC_LOAD_DYLIB          0x0000000c   ← charge la dylib une seule fois
LC_LOAD_WEAK_DYLIB     0x80000018   ← si absente, on continue sans erreur
LC_REEXPORT_DYLIB      0x8000001f   ← ré-exporte les symboles
LC_LOAD_UPWARD_DYLIB   0x80000023   ← charge si déjà lié ailleurs
```

### 6.6 Re-signer proprement

```bash
ldid -S work/tweak.dylib
ldid -S work/ipa-patched/Payload/laser.app/laser
ldid -S work/ipa-patched/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

### 6.7 Repacker l'IPA

```bash
# repack direct : on ne touche que les entrées modifiées
cd work/ipa-patched
zip -r -q -9 ../../TaleStars_v12.1.patched.ipa Payload
cd ../..
```

```mermaid
flowchart TD
    A[IPA patché] --> B{zip test}
    B -->|OK| C{un seul Tale.dylib}
    C -->|OK| D{hash des autres entrées inchangé}
    D -->|OK| E[Prêt à installer]
    D -->|Non| F[Revenir à l'IPA propre]
    C -->|Non| F
```

### 6.8 Vérifier l'IPA final

```bash
unzip -l TaleStars_v12.1.patched.ipa | grep -i "Tale.dylib"
unzip -t TaleStars_v12.1.patched.ipa | tail -n 3
sha256sum TaleStars_v12.1.patched.ipa
```

### 6.9 Versioning et `log.txt`

```mermaid
graph LR
    A[Build 1.0.0] --> B[Build 1.0.1]
    B --> C[Build 1.0.2]
    C --> D[Build 1.0.3]
    D --> E[Chaque build : version bump + log.txt]
```

```c
// helper C : écrire une ligne horodatée dans Documents/log.txt
#include <stdio.h>
#include <string.h>
#include <time.h>

static void tale_log(const char *tag, const char *msg) {
    char path[512];
    const char *home = getenv("HOME");
    if (home == NULL) return;
    snprintf(path, sizeof(path), "%s/Documents/log.txt", home);
    FILE *f = fopen(path, "a");
    if (f == NULL) return;
    time_t now = time(NULL);
    struct tm tm_now;
    localtime_r(&now, &tm_now);
    char stamp[32];
    strftime(stamp, sizeof(stamp), "%Y-%m-%d %H:%M:%S", &tm_now);
    fprintf(f, "[%s] [%s] %s\n", stamp, tag, msg);
    fclose(f);
}
```

> [!TIP]
> Auto-diagnostic dans `log.txt` : au démarrage, écris la version de l'app, la version du mod, le résultat du hook, et toute erreur `dlerror`.
> La ligne `OK`/`FAIL` en premier te dit immédiatement quel maillon a cassé.
---

## 7. Le système de mods Tale et le paywall

### 7.0 Vue d'ensemble du gate

```mermaid
flowchart TD
    A[Tale Gadget démarre] --> B[Boot BW slots]
    B --> C{Gadget opérationnel ?}
    C -->|Non| X[Crash au lancement]
    C -->|Oui| D[Connexion ws endpoint.talemods.com]
    D --> E{Connexion établie ?}
    E -->|Non| F[Message réseau, mod inactif]
    E -->|Oui| G[Handshake Noise_NK]
    G --> H{Packet TALCE001 reçu ?}
    H -->|Non| I[Timeout]
    H -->|Oui| J[Vérifie entitlement local]
    J --> K{__authenticated__ == true ?}
    K -->|Oui| L[Exécute le script du mod]
    K -->|Non| M['Authenticated content expired']
```

### 7.1 Où vit le paywall

Le paywall n'est pas un simple `if` dans le code de l'app. C'est un ensemble :

1. Un **serveur** d'entitlement (`endpoint.talemods.com/ws`) qui envoie le script de mod chiffré.
2. Une **crypto** Noise_NK 25519 + AESGCM + SHA256 dans `laserx` et le gadget.
3. Un **gate local** dans `Tale.dylib` qui vérifie un booléen (`__authenticated__`).
4. Un **format de contenu** (`Authenticated content is not bytecode`) qui rejette ce qui n'est pas du bytecode signé.

```mermaid
graph TD
    A[Paywall] --> B[Transport : WebSocket Noise_NK]
    A --> C[Contenu : script bytecode signé]
    A --> D[Gate local : booléen authenticated]
    A --> E[Expiration : timestamp]
    B --> F[Bloquer réseau ≠ contourner le gate]
    C --> G[Fournir son propre script ≠ format accepté]
    D --> H[Forcer le booléen = bypass du gate local]
    E --> I[Falsifier timestamp = bypass partiel]
```

> [!NOTE]
> Les quatre couches sont indépendantes. En bloquer une seule ne débloque rien : le gate local reste faux.
> C'est pour ça qu'un simple patch de branche « au hasard » ne marche pas.

### 7.2 Le format BW

```text
Fichier BW-packed :
┌──────────────────────────────┐
│ Mach-O header + load commands│
├──────────────────────────────┤
│ __TEXT  (code + données)     │
├──────────────────────────────┤
│ __DATA_CONST (mod_init_func) │
├──────────────────────────────┤
│ __DATA                        │
├──────────────────────────────┤
│ __BW_TEXT  10 stubs brk      │
├──────────────────────────────┤
│ __BW_DATA  __bw_slots (0x50) │
├──────────────────────────────┤
│ __LINKEDIT                    │
└──────────────────────────────┘
```

```mermaid
sequenceDiagram
    participant O as dyld
    participant M as __mod_init_func
    participant S as __BW_TEXT stub
    participant D as __BW_DATA __bw_slots
    participant R as Runtime

    O->>M: appelle les 10 init funcs
    M->>S: saute vers le stub
    S->>R: exécute brk #0x4257
    Note over S,R: Le debugger/exception handler remplit les slots
    R->>D: écrit les pointeurs de state machine
    D-->>O: les fonctions réelles sont disponibles
```

> [!CAUTION]
> `__bw_slots` est **tous zéros sur disque**. Les slots sont remplis au runtime par un mécanisme externe (handler).
> Un patch disque qui modifie les stubs ou le state machine peut empêcher ce remplissage et produire un crash immédiat.

### 7.3 Pourquoi les 6 branches NOPées ont cassé le lancement

Les branches visées (`0x1389a0`, `0x138ef8`, `0x13b65c`, `0x13d8d0`, `0x13e3b8`, `0x13e628`) vivaient toutes dans **un seul** énorme state machine aplati (`0x12f9b8`–`0x140da0`, ~70 Ko). Les NOP directement par-dessus cassent les transitions internes du gadget ET le gate, d'où le refus de lancer.

```mermaid
flowchart TD
    A[State machine 70 Ko] --> B[Chaque branche = transition interne]
    B --> C[NOP patch disque]
    C --> D{Transition prise ?}
    D -->|Oui| E[Gadget cassé / crash]
    D -->|Non| F[Gate inchangé]
    E --> G[L'app ne démarre plus]
```

### 7.4 Ce qu'il faut vérifier avant de toucher `Tale.dylib`

- [x] L'IPA original a un seul `Tale.dylib`.
- [x] La taille et le SHA-256 sont notés.
- [x] Le nombre de load commands est noté.
- [x] Les offsets de `__mod_init_func` et `__bw_slots` sont confirmés.
- [ ] L'emplacement exact du booléen de gate est confirmé par désassemblage **et** par test runtime.
- [ ] Le patch retenu ne change ni la taille, ni l'en-tête, ni le nombre de load commands.

---

## 7.5 Paywall — enlever proprement le paywall de TaleStars

> [!IMPORTANT]
> Objectif : débloquer les mods sans casser le lancement.
> Méthode : **comprendre le gate**, puis **le neutraliser proprement** par hook runtime ou patch minimal, avec vérification immédiate.

### A. Préparer le dossier de travail

1. Crée un dossier de travail séparé de l'IPA original.
2. Copie l'IPA original dans un backup horodaté.
3. Extrais l'IPA dans un dossier propre.
4. Calcule le SHA-256 de l'IPA.
5. Calcule le SHA-256 de `Tale.dylib`.
6. Note la taille exacte de `Tale.dylib`.
7. Note le nombre de load commands de `Tale.dylib`.
8. Vérifie qu'il n'y a qu'un `Tale.dylib` dans l'IPA.
9. Installe `capstone`, `unicorn`, `lief` dans ton venv.
10. Crée un dossier `work/` pour les scripts.

```bash
mkdir -p work
cp TaleStars_v12.1.ipa "work/backup/TaleStars_v12.1.$(date +%Y%m%d%H%M%S).ipa"
cp TaleStars_v12.1.ipa work/orig.ipa
unzip -o work/orig.ipa -d work/ipa-orig/
sha256sum work/orig.ipa
sha256sum work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
stat -c%s work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

### B. Comprendre où est le paywall

11. Ouvre `Tale.dylib` dans un désassembleur.
12. Localise le segment `__TEXT`.
13. Localise le segment `__DATA_CONST`.
14. Localise `__mod_init_func` à `0xc54000`.
15. Compte les 10 pointeurs qu'il contient.
16. Localise `__BW_TEXT` à `0xd14000`.
17. Vérifie les 10 stubs qui finissent par `brk #0x4257`.
18. Localise `__BW_DATA` avec `__bw_slots` à `0xd18000`.
19. Constate que `__bw_slots` est remplies de zéros sur le disque.
20. Cherche les chaînes `__authenticated__`, `__embedded__`, `TALBC001`, `TALCE001`, `TALIC001`, `TALIR001`.
21. Cherche les chaînes `Authenticated content expired` et `Authenticated content is not bytecode`.
22. Cherche `endpoint.talemods.com/ws` et `Noise_NK_25519_AESGCM_SHA256`.
23. Note que le gadget est un Frida Gadget 17.5.0 packé BW.
24. Conclus que le gate local est dans le state machine.
25. Conclus que le serveur et la crypto sont dans `laserx`.

```mermaid
graph TD
    A[Chaînes du gate] --> B[__authenticated__]
    A --> C[Authenticated content expired]
    A --> D[__embedded__]
    B --> E[Booléen de gate]
    C --> F[Message d'erreur]
    D --> G[Marqueur de script]
    E --> H[Branch cbz/w0 dans le SM]
    F --> H
    G --> H
```

### C. Localiser le contrôle du paywall

26. Ouvre le désassemblage de `Tale.dylib`.
27. Cherche les références vers `__authenticated__`.
28. Cherche les références vers `Authenticated content expired`.
29. Repère la fonction qui teste le booléen.
30. Repère les branches conditionnelles `cbz`/`cbnz` autour.
31. Note l'adresse virtuelle de la fonction candidate.
32. Vérifie qu'elle n'appartient pas aux 10 stubs bw.
33. Vérifie qu'elle est bien dans le state machine flattened.
34. Trace les appels autour pour confirmer le contexte.
35. Ne modifie rien pour l'instant.

```bash
# repérage des chaînes et de leur adresse
grep -nE "__authenticated__|Authenticated content|__embedded__" work/tale_strings.txt
llvm-objdump -d --no-show-raw-insn work/ipa-orig/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib > work/tale.asm
grep -nE "authenticated|embedded" work/tale.asm | head -n 40
```

```mermaid
flowchart TD
    A[Chaîne trouvée] --> B[Adresse virtuelle]
    B --> C[ADRP + ADD vers cette adresse]
    C --> D[Fonction référençante]
    D --> E[Lire le code]
    E --> F{Test booléen ?}
    F -->|Oui| G[Candidat gate]
    F -->|Non| H[Log/message seulement]
```

### D. Choisir la méthode propre

36. Écarte le patch disque aveugle.
37. Écarte les NOP en masse dans le state machine.
38. Choisis le hook runtime si tu veux zéro modification disque.
39. Choisis un patch minimal in-place si tu veux modifier le gate lui-même.
40. Prépare une dylib de hook séparée.
41. Prépare un `log.txt` de diagnostic.
42. Prépare un bump de version pour chaque build.
43. Prépare un rollback immédiat vers le backup.

```mermaid
flowchart TD
    A[Méthodes possibles] --> B{Patch disque ou runtime ?}
    B -->|Runtime| C[Dylib de hook + MSHookFunction]
    B -->|Disque| D[Patch minimal in-place]
    D --> E{Même taille/header ?}
    E -->|Non| C
    E -->|Oui| F[Vérifier hash + tester]
    C --> G[Vérifier lancement + log]
```

### E. Écrire la dylib de hook

44. Crée un projet Theos minimal.
45. Déclare une fonction `logLine` vers `Documents/log.txt`.
46. Écris un `%ctor` qui logue le chargement.
47. Trouve le symbole du gate avec `MSFindSymbol`.
48. Hook la fonction avec `MSHookFunction`.
49. Force le retour à `1` dans le hook.
50. Loge l'ancien et le nouveau résultat.
51. Compile la dylib avec Theos.
52. Signe la dylib avec `ldid -S`.
53. Vérifie la dylib avec `llvm-objdump --macho --dylibs-used`.

```objc
// work/tweak/Tweak.x — hook du gate (squelette)
#import <Foundation/Foundation.h>
#import <substrate.h>
#import <dlfcn.h>

static void logLine(NSString *msg) {
    NSString *path = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/log.txt"];
    NSDateFormatter *fmt = [[NSDateFormatter alloc] init];
    fmt.dateFormat = @"yyyy-MM-dd HH:mm:ss";
    NSString *line = [NSString stringWithFormat:@"[%@] %@\n",
                      [fmt stringFromDate:[NSDate date]], msg];
    NSFileHandle *fh = [NSFileHandle fileHandleForWritingAtPath:path];
    if (!fh) {
        [line writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
    } else {
        [fh seekToEndOfFile];
        [fh writeData:[line dataUsingEncoding:NSUTF8StringEncoding]];
        [fh closeFile];
    }
}

// Remplacer par le symbole réel trouvé à l'étape 47.
typedef int (*gate_check_t)(void *ctx);
static int (*orig_gate_check)(void *ctx);

static int hook_gate_check(void *ctx) {
    int before = orig_gate_check ? orig_gate_check(ctx) : -1;
    logLine([NSString stringWithFormat:@"gate_check avant=%d -> force 1", before]);
    return 1;
}

%ctor {
    logLine(@"tweak chargée");
    void *sym = MSFindSymbol(NULL, "_gate_check");
    if (sym == NULL) {
        logLine(@"symbole gate introuvable");
        return;
    }
    MSHookFunction(sym, (void *)hook_gate_check, (void **)&orig_gate_check);
    logLine(@"gate hooké");
}
```

### F. Injecter la dylib à côté de Tale.dylib

54. Copie la dylib compilée dans `Payload/laser.app/Frameworks/`.
55. Vérifie les dépendances de la dylib.
56. N'ajoute qu'un seul load command si nécessaire.
57. Re-signe `laser` avec `ldid -S`.
58. Re-signe `Tale.dylib` avec `ldid -S`.
59. Re-signe ta dylib avec `ldid -S`.
60. Vérifie qu'il n'y a **toujours qu'un** `Tale.dylib`.
61. Vérifie que les load commands de `Tale.dylib` sont identiques.
62. Vérifie que la taille de `Tale.dylib` est identique.
63. Repack l'IPA directement.
64. Vérifie l'archive avec `unzip -t`.

```bash
# vérification avant repack
find work/ipa-patched -name 'Tale.dylib' | wc -l
stat -c%s work/ipa-patched/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
shasum -a 256 work/ipa-patched/Payload/laser.app/Frameworks/Tale.framework/Tale.dylib
```

### G. Tester sur l'appareil

65. Installe l'IPA patché.
66. Lance l'app.
67. Si ça plante, ouvre `log.txt`.
68. Lis la première ligne `OK`/`FAIL`.
69. Identifie si le crash est au boot BW, au réseau, ou au gate.
70. Si le crash est au boot BW : ne touche pas au state machine, revois le patch.
71. Si le crash est au réseau : vérifie que le handshake n'a pas été cassé.
72. Si le crash est au gate : vérifie que le hook est bien injecté.
73. Si l'app se lance mais mod inactif : vérifie le retour du hook dans `log.txt`.
74. Fais un build de plus avec le correctif.
75. Graphique du parcours de test :

```mermaid
flowchart TD
    A[Install IPA] --> B{Lancement OK ?}
    B -->|Non| C[Lire log.txt]
    C --> D{Crash avant UI ?}
    D -->|Oui| E[Revoir le patch / revenir backup]
    D -->|Non| F[Crash pendant mod]
    F --> G[Revoir hook et C++]
    B -->|Oui| H{Mod actif ?}
    H -->|Non| I[Gate encore actif]
    I --> J[Vérif hook + log]
    H -->|Oui| K[Succès]
```

### H. Méthode de secours

76. Si le hook ne suffit pas, prépare un script Frida injecté.
77. Charge le script via `frida -U -f com.supercell.laser -l script.js`.
78. Lis le gate avec `Memory.readU8` avant et après.
79. Écris la valeur temporairement en mémoire.
80. Observe si le mod s'active.
81. Si oui, ton offset de gate est bon.
82. Si non, le gate n'est pas le seul contrôle.
83. Reprends l'analyse de `__authenticated__`.
84. Log chaque essai dans `log.txt`.
85. Ne laisse aucune modification persistante en cas d'échec.

```js
// work/paywall_probe.js — lecture du booléen de gate, sans écriture
const base = Module.findBaseAddress("Tale");
if (base === null) {
  console.log("Tale non chargé");
} else {
  const gate = base.add(0x0); // remplacer par l'offset validé
  try {
    const value = gate.readU8();
    console.log("gate = " + value);
  } catch (e) {
    console.log("lecture impossible: " + e);
  }
}
```

### I. Vérifier que tout est propre

86. Re-vérifie le nombre de `Tale.dylib`.
87. Re-vérifie la taille de `Tale.dylib`.
88. Re-vérifie le SHA-256 de `Tale.dylib`.
89. Re-vérifie le SHA-256 de l'IPA final.
90. Vérifie les entrées non modifiées par diff.
91. Supprime les fichiers temporaires.
92. Bump la version à chaque build.
93. Vérifie que `log.txt` est bien créé.
94. Garde le backup intact.
95. Documente le patch retenu.
96. Note la version d'iOS testée.
97. Conclus : si tout est vert, ferme la boucle.

```mermaid
flowchart LR
    A[Vérifs finales] --> B[Un seul Tale.dylib]
    A --> C[Taille identique]
    A --> D[Hash identique]
    A --> E[Archive valide]
    A --> F[Unzip -t OK]
    B --> G[Tout vert ?]
    C --> G
    D --> G
    E --> G
    F --> G
    G -->|Oui| H[Prêt]
    G -->|Non| I[Backup]
```

### 7.6 Les trois niveaux de modification (pour se faire passer pour premium)

```mermaid
graph TD
    A[Niveau 1 : hook MSHookFunction] --> B[Force le retour à 1]
    A --> C[Aucune modification disque du gate]
    D[Niveau 2 : écriture runtime] --> E[is_authenticated = 1 en mémoire]
    E --> F[Uniquement dans le processus]
    G[Niveau 3 : NOP de la branche] --> H[En mémoire uniquement]
    H --> I[Jamais sur disque]
```

```diff
- // gate_check renvoie 0 car is_authenticated == false
- if (is_authenticated == 0) return 0;
+ // hook runtime : on renvoie toujours 1
+ return 1;
```

> [!WARNING]
> Ne NOP jamais la branche **sur le disque** sans test runtime préalable.
> En mémoire, un NOP de branche est réversible ; sur disque, il persiste et casse la signature.

### 7.7 Pourquoi le lancement ne casse pas

- `Tale.dylib` reste **intact** (même taille, même SHA-256, mêmes load commands).
- Le handshake Noise_NK n'est pas touché.
- Un seul `Tale.dylib` dans l'archive.
- Le hook est dans une dylib séparée, isolé du state machine.
- Chaque étape est loguée dans `log.txt`.

```mermaid
flowchart TD
    A[App lance] --> B[Tale.dylib intact]
    B --> C[Gadget BW boot OK]
    C --> D[Handshake Noise OK]
    D --> E[Hook gate renvoie 1]
    E --> F[Mod actif]
```

### 7.8 Tableau récapitulatif des pièges

| Piège | Effet | Prévention |
|---|---|---|
| NOP en masse du state machine | crash au boot | patch minimal ou hook |
| Doublon `Tale.dylib` | conflit de chargement | vérif un seul fichier |
| Modifier la taille du dylib | dyld refuse | vérif stat/taille |
| Forcer le réseau | gate local toujours faux | hook le gate local |
| Oublier de signer | crash au lancement | `ldid -S` partout |
| Pas de log | diagnostic impossible | `log.txt` auto |
| Pas de bump version | confusion de builds | bump à chaque build |
| Écraser l'original | plus de rollback | backup horodaté |

---

## 8. Overlay ESP

### 8.1 Pipeline de rendu

```mermaid
flowchart TD
    A[Boucle du cheat] --> B[Lire view matrix]
    B --> C[Lire liste d'acteurs]
    C --> D[Filtrer et projeter]
    D --> E{Overlay actif ?}
    E -->|Non| F[Attendre le tick suivant]
    E -->|Oui| G[CALayer / Metal]
    G --> H[Draw lines / boxes / text]
    H --> F
```

### 8.2 Choix CALayer vs Metal

```mermaid
graph TD
    A[Overlay] --> B{Besoin de perf ?}
    B -->|Simple| C[CALayer + UIBezierPath]
    B -->|Complexe| D[Metal renderer]
    C --> E[Facile, suffisant pour 20 boîtes]
    D --> F[Plus rapide, plus complexe]
```

### 8.3 Squelette d'une boucle ESP (JS Frida)

```js
// work/esp.js — squelette de lecture + projection, aucune écriture mémoire
const SCREEN_W = 1170; // ajuster à l'appareil
const SCREEN_H = 2532;
const MAX_ACTORS = 64; // borne dure : jamais plus

function project(viewMatrix, x, y, z) {
  const m = viewMatrix;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (w <= 0.1) return null; // derrière la caméra
  const sx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  const sy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  const px = (sx * 0.5 + 0.5) * SCREEN_W;
  const py = (1 - (sy * 0.5 + 0.5)) * SCREEN_H;
  if (px < 0 || px > SCREEN_W || py < 0 || py > SCREEN_H) return null;
  return { x: px, y: py };
}

function tick() {
  try {
    // Remplir avec les vraies lectures d'offsets validés.
    for (let i = 0; i < MAX_ACTORS; i++) {
      // const actor = ...;
      // if (!actor) continue;
      // const p = project(viewMatrix, actor.x, actor.y, actor.z);
      // if (p) drawBox(p.x, p.y);
    }
  } catch (e) {
    // On log l'erreur sans laisser la boucle planter.
  }
}
```

### 8.4 Arbre de décision du rendu

```mermaid
flowchart TD
    A[Acteur] --> B{visible ?}
    B -->|Non| Z[Skip]
    B -->|Oui| C{projeté ?}
    C -->|Non| Z
    C -->|Oui| D{Dans les bounds ?}
    D -->|Non| Z
    D -->|Oui| E{Distance < seuil ?}
    E -->|Non| Z
    E -->|Oui| F[Dessine boîte + nom + HP]
```

### 8.5 Overlay via CALayer (extrait)

```objc
// work/esp_overlay.m — squelette de layer transparent
#import <UIKit/UIKit.h>

@interface ESPOverlayView : UIView
@end

@implementation ESPOverlayView

+ (Class)layerClass {
    return [CAShapeLayer class];
}

- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        self.backgroundColor = [UIColor clearColor];
        self.userInteractionEnabled = NO;
    }
    return self;
}

@end
```

### 8.6 Mathématiques des boîtes

La taille à l'écran d'un acteur est inversement proportionnelle à la distance :

$$
\text{hauteur}_{\text{écran}} = \frac{k}{\text{distance}}
$$

Où `k` est une constante calibrée pour l'appareil. On borne la hauteur min et max pour éviter les boîtes géantes ou invisibles.

```mermaid
flowchart TD
    A[Pour chaque acteur] --> B[Calcul distance]
    B --> C[h = k / distance]
    C --> D{h < min ?}
    D -->|Oui| E[min]
    D -->|Non| F{h > max ?}
    F -->|Oui| G[max]
    F -->|Non| H[h]
    E --> I[Dessine]
    G --> I
    H --> I
```

### 8.7 Debounce et performance

| Paramètre | Valeur typique | Effet |
|---|---|---|
| Fréquence de lecture | 20 Hz | synchrone avec le tick |
| Max acteurs | 64 | évite les boucles longues |
| Distance max | 40 m | filtre les acteurs inutiles |
| Boîte min/max | 8 px / 180 px | visibilité équilibrée |
| Cache view matrix | 1 frame | évite les relectures redondantes |

<details>
<summary>Optimisation avancée : cacher la projection entre deux ticks</summary>

La view matrix ne change qu'au tick logique. On peut donc :

1. Lire la matrix une fois par tick.
2. La stocker dans un buffer local.
3. Projeter tous les acteurs depuis ce buffer.
4. Ne relire la matrix que si le tick change.

Cela divise par deux le nombre de lectures mémoire par frame.

</details>

---

## 9. Anti-triche et détectabilité

### 9.1 Les trois surfaces de détection

```mermaid
graph TD
    A[Détection] --> B[Serveur : analyse des inputs]
    A --> C[Client : intégrité / hooks]
    A --> D[Comportement : statistiques]
    B --> E[Valeurs impossibles]
    C --> F[Signature / jailbreak / Frida]
    D --> G[Winrate anormal, précision]
```

### 9.2 Tableau des risques

| Action | Côté serveur | Côté client | Risque |
|---|---|---|---|
| ESP / wallhack | invisible côté serveur | lecture mémoire locale | faible |
| Triggerbot | analyse du temps de réaction | hooks | moyen |
| Aimbot | mouvement anormal | hooks | moyen à élevé |
| Modification HP | rejet/écrasement | hooks | élevé |
| Modification monnaie | rejet | hooks | élevé |

### 9.3 Le point de vigilance runtime

```mermaid
flowchart TD
    A[Mod actif] --> B{Lecture seule ?}
    B -->|Oui| C[Surface minimale]
    B -->|Non| D[Écriture mémoire]
    D --> E{Local visuel ?}
    E -->|Oui| C
    E -->|Non| F[Envoi de logique au serveur]
    F --> G[Risque élevé]
```

> [!NOTE]
> Aucun cheat n'est « indétectable ». La seule bonne question est : est-ce que ce que je fais sort du cadre purement local ?
---

## 10. Dépannage et crashs

### 10.1 Arbre de décision général

```mermaid
flowchart TD
    A[L'app ne se lance pas] --> B{L'icône apparaît ?}
    B -->|Non| C[Problème d'installation / signature]
    B -->|Oui| D{Écran noir immédiat ?}
    D -->|Oui| E[Chercher log.txt]
    D -->|Non| F{Crash après quelques secondes ?}
    E --> G{log.txt existe ?}
    G -->|Non| H[Le tweak ne charge pas]
    G -->|Oui| I[Lire dernière ligne]
    F --> J[Problème runtime mod]
    H --> K[Vérifier LC_LOAD_DYLIB + signature]
    I --> L{Type d'erreur}
    L -->|gate / auth| M[Revoir hook gate]
    L -->|reseau / noise| N[Revoir handshake]
    L -->|bw / slots| O[Revoir patch dylib]
```

### 10.2 Tableau de dépannage exhaustif

| Symptôme | Cause probable | Vérification | Correction |
|---|---|---|---|
| Installation échoue | signature invalide | `ldid -h` sur les binaires | re-signer `--deep` |
| Crash immédiat | `Tale.dylib` altéré | taille / hash | restaurer backup |
| Crash au boot | stubs BW cassés | diff avec original | abandon du patch disque |
| App ouvre mais mod absent | gate encore actif | `log.txt` | hook gate |
| Crash en jeu | mauvaise lecture mémoire | borne acteurs | ajouter des bornes |
| ESP vide | offsets périmés | build version | re-scan |
| ESP décalé | view matrix inversée | test sur pixel central | corriger l'ordre |
| Lag | boucle trop rapide | fréquence | passer à 20 Hz |
| `log.txt` absent | chemin non accessible | NSHomeDirectory | vérifier conteneur |
| Crash après update jeu | offsets changés | bump build | re-scan |

### 10.3 Lire un crash log iOS

```mermaid
graph TD
    A[Crash .ips] --> B[Header : OS, app, build]
    B --> C[Exception Type]
    C --> D{EXC_BREAKPOINT ?}
    D -->|Oui| E[BRK dans le code]
    D -->|Non| F{EXC_BAD_ACCESS ?}
    F -->|Oui| G[Pointeur invalide]
    F -->|Non| H[Autre]
    E --> I[Regarder PC + backtrace]
    G --> I
```

> [!TIP]
> Sur iOS récent, les crash logs sont dans `~/Library/Logs/DiagnosticReports` sur l'appareil ou accessibles via Xcode Devices.
> La colonne `Binary Image` + `Address` indique le module fautif.

### 10.4 Le fameux crash « au lancement »

Séquence type :

```text
1. l'app démarre
2. ___mod_init_func appelle les stubs __BW_TEXT
3. stub exécute brk #0x4257
4. le handler BW doit remplir __bw_slots
5. si le patch a cassé les stubs → slots vides
6. dyld + runtime → SIGTRAP sec
```

```mermaid
sequenceDiagram
    participant L as laser
    participant M as mod_init_func
    participant S as BW stub
    participant H as Handler BW
    participant C as Crash

    L->>M: appelle init
    M->>S: saut stub
    S->>H: brk #0x4257
    H-->>S: remplit les slots
    Note over S,H: Si le patch a modifié les stubs, ceci échoue
    S->>L: continue le boot
    alt échec du handler
        H->>C: SIGTRAP
    end
```

### 10.5 Checklist de rollback

- [ ] Ne jamais écraser le backup.
- [ ] Garder l'IPA patché précédent avec son numéro de version.
- [ ] Si le nouveau build crash, revenir au précédent.
- [ ] Documenter la cause dans `log.txt`.
- [ ] Bump la version avant de re-tester.

```mermaid
flowchart LR
    A[Build N crash] --> B[Rollback build N-1]
    B --> C[Analyse log]
    C --> D[Build N+1 corrigé]
    D --> E{OK ?}
    E -->|Oui| F[Archive]
    E -->|Non| B
```

---

## 11. Feuille de route, FAQ, glossaire

### 11.1 Roadmap checkboxes

- [x] Analyse de l'IPA et des frameworks
- [x] Extraction et analyse de `Tale.dylib`
- [x] Déobfuscation via Unicorn
- [ ] Patch minimal stabilisé
- [ ] Repack direct validé
- [ ] Bypass paywall propre validé
- [ ] Overlay ESP in-game
- [ ] Logs auto-diagnostic complets
- [ ] Suite de tests sur appareil
- [ ] Documentation finale

### 11.2 FAQ

<details>
<summary>Pourquoi ne pas simplement remplacer Tale.dylib par le gadget officiel ?</summary>

Parce que le gadet officiel n'a pas les load commands, ni les tailles, ni le boot BW du gadget TaleStars. Le processus ne se lance pas. Il faut traiter `Tale.dylib` comme un binaire inviolable par défaut.

</details>

<details>
<summary>Est-ce que bloquer le WebSocket suffit à contourner le paywall ?</summary>

Non. Le gate local reste faux tant que le booléen `__authenticated__` n'est pas vrai. Bloquer le réseau ne fait qu'empêcher le mod de se charger.

</details>

<details>
<summary>Pourquoi les offsets changent-ils à chaque mise à jour ?</summary>

Parce que le compilateur réorganise les structures et les fonctions. Les champs peuvent garder un ordre proche mais les adresses et sizes changent. Un offset est toujours lié à une build.

</details>

<details>
<summary>Pourquoi un patch en mémoire plutôt qu'un patch disque ?</summary>

Parce qu'un patch disque persiste et casse la signature. Un patch mémoire est réversible au reboot et n'altère pas le hash du dylib.

</details>

<details>
<summary>Le serveur peut-il voir que je suis en train de tricher ?</summary>

Les cheats purement visuels (ESP) ne modifient pas les inputs envoyés. Les cheats qui changent la logique peuvent être rejetés ou signalés par anomalie. Tout dépend de ce que tu envoies au serveur.

</details>

<details>
<summary>Pourquoi mon app crash juste après l'installation ?</summary>

Vérifie la signature, le nombre de `Tale.dylib`, et la taille du dylib. La cause la plus fréquente est un dylib désigné par erreur ou un patch de branche trop agressif.

</details>

<details>
<summary>À quoi sert le log.txt ?</summary>

À écrire automatiquement ce qui a réussi et ce qui a échoué au démarrage. Sans lui, un crash iOS ne laisse presque rien d'exploitable.

</details>

### 11.3 Glossaire

| Terme | Définition |
|---|---|
| arm64 | architecture CPU des iPhone/iPad |
| dyld | chargeur dynamique d'iOS |
| Mach-O | format binaire exécutable Apple |
| load command | entrée décrivant une dépendance ou section |
| LC_LOAD_DYLIB | commande de chargement de dylib |
| Scid | framework de logique de bataille |
| laserx | framework réseau/crypto |
| Tale | conteneur du gadget de mods |
| Gadget | runtime Frida embarqué |
| BW | packer qui remplace les chaînes par des slots |
| __bw_slots | zone de slots remplis au runtime |
| state machine aplati | jeu de gros switch/tables de sauts |
| Noise_NK | protocole de handshake cryptographique |
| TALBC001 | type de paquet de protocole |
| entitlement | droit d'accès à un contenu |
| gate | contrôle local booléen d'authentification |
| ESP | surimpression de boîtes/étiquettes |
| view matrix | matrice de projection caméra |
| offset | distance dans une structure |
| xref | référence croisée vers une chaîne/adresse |
| pattern scan | recherche par signature d'octets |
| Frida | outil d'instrumentation dynamique |
| MSHookFunction | fonction de hook de Substrate |

### 11.4 Checklist par section

- [x] Outils installés
- [x] IPA extrait
- [x] Hashes calculés
- [x] Sections Mach-O listées
- [ ] Offsets validés
- [ ] Dylib compilée
- [ ] IPA repacké
- [ ] Test appareil effectué

### 11.5 Résumé visuel final

```mermaid
flowchart LR
    A[Original] --> B[Analyse]
    B --> C[Stratégie]
    C --> D[Patch minimal]
    D --> E[Test runtime]
    E --> F{Succès}
    F -->|Oui| G[Version bump + log]
    F -->|Non| B
    G --> H[Archive]
```

---

## 12. Annexes techniques

### 12.1 Commandes les plus utiles

```bash
# Mach-O
llvm-objdump --macho --private-headers <binaire>
llvm-objdump --macho --dylibs-used <binaire>
llvm-objdump -d --no-show-raw-insn <binaire>

# chaînes
strings -a -n 6 <binaire>

# hash & taille
sha256sum <fichier>
stat -c%s <fichier>

# zip
unzip -l <ipa>
unzip -t <ipa>

# signature ad-hoc
ldid -S <binaire>
```

### 12.2 Squelette de l'outil de diff local

```python
# work/diff_bytes.py — affiche les octets modifiés entre deux binaires
import sys

def read_bytes(path: str) -> bytes:
    with open(path, "rb") as fh:
        return fh.read()

def diff_ranges(a: bytes, b: bytes, limit: int = 50) -> None:
    if len(a) != len(b):
        print(f"TAILLE DIFFERE: {len(a)} vs {len(b)}")
        return
    shown = 0
    for i, (x, y) in enumerate(zip(a, b)):
        if x != y:
            print(f"0x{i:08x}: {x:02x} -> {y:02x}")
            shown += 1
            if shown >= limit:
                print("... (tronqué)")
                break
    if shown == 0:
        print("IDENTIQUES")

if __name__ == "__main__":
    diff_ranges(read_bytes(sys.argv[1]), read_bytes(sys.argv[2]))
```

### 12.3 Squelette de lecture Mach-O

```python
# work/macho_sections.py — liste les segments et sections d'un Mach-O 64
import struct
import sys

def list_sections(path: str) -> None:
    with open(path, "rb") as fh:
        data = fh.read()
    magic = struct.unpack_from("<I", data, 0)[0]
    if magic != 0xfeedfacf:
        print("pas un Mach-O 64 little-endian")
        return
    ncmds = struct.unpack_from("<I", data, 0x10)[0]
    off = 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        if cmd == 0x19:
            segname = data[off+8:off+24].split(b"\x00")[0].decode()
            vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, off+24)
            nsects = struct.unpack_from("<I", data, off+64)[0]
            print(f"SEG {segname} vm=0x{vmaddr:x} file=0x{fileoff:x} off=0x{filesize:x} nsects={nsects}")
        off += cmdsize

if __name__ == "__main__":
    list_sections(sys.argv[1])
```

### 12.4 Bloc LaTeX des formules clés

Projection :

$$
\begin{pmatrix} x' \\ y' \\ z' \\ w \end{pmatrix}
= M \cdot \begin{pmatrix} x \\ y \\ z \\ 1 \end{pmatrix}
$$

Atténuation par distance :

$$
\alpha(d) = \operatorname{clamp}\left(1 - \frac{d}{d_{\max}}, 0, 1\right)
$$

Triggerbot : seuil angulaire :

$$
\theta = \arccos\left(\frac{\vec{v} \cdot \vec{d}}{\lVert \vec{v} \rVert \lVert \vec{d} \rVert}\right)
$$

### 12.5 Format compact des logs

```
[2026-12-22 15:00:00] [boot] version=1.0.3
[2026-12-22 15:00:00] [boot] Tale.dylib taille=13823456
[2026-12-22 15:00:00] [boot] hooks installés=1
[2026-12-22 15:00:01] [gate] avant=0 -> force=1
[2026-12-22 15:00:01] [esp] tick boucle=20Hz
[2026-12-22 15:00:02] [OK] mod actif
```

### 12.6 Diagramme de maturité

```mermaid
flowchart LR
    A[Niveau 0 : pas d'analyse] --> B[Niveau 1 : offsets read-only]
    B --> C[Niveau 2 : overlay]
    C --> D[Niveau 3 : hooks runtime]
    D --> E[Niveau 4 : bypass gate]
    E --> F[Niveau 5 : auto-diagnostic]
```

### 12.7 Points de contrôle avant chaque build

```mermaid
flowchart TD
    A[Build] --> B[version bump]
    B --> C[log.txt reset]
    C --> D[un seul Tale.dylib]
    D --> E[hash vérifié]
    E --> F[taille vérifiée]
    F --> G[unzip -t]
    G --> H[install test]
```

### 12.8 Table d'observation des erreurs

| Code | Sévérité | Signification | Action |
|---|---|---|---|
| `E001` | bloquant | crash au boot | revenir en arrière |
| `E002` | bloquant | signature invalide | re-signer |
| `E003` | élevé | doublon dylib | corriger l'archive |
| `E004` | moyen | gate encore actif | hook |
| `E005` | moyen | offsets périmés | re-scan |
| `E006` | faible | log absent | vérifier chemin |
| `E007` | faible | lag | réduire fréquence |

### 12.9 Résultats de déobfuscation du Gadget (rappel)

| Élément | Valeur |
|---|---|
| Gadget | Frida 17.5.0 BW-packed |
| Fonctions totales | 46 958 |
| Déchiffreurs | 250 |
| Chaînes récupérées | 72 |
| Groupes xref | 72 |
| Endpoint | `endpoint.talemods.com/ws` |
| Protocole | `TALE-WS-NK/v2` |
| Suite | `Noise_NK_25519_AESGCM_SHA256` |

<details>
<summary>Liste partielle des chaînes récupérées</summary>

- `__authenticated__`
- `__embedded__`
- `Authenticated content expired`
- `Authenticated content is not bytecode`
- `Authenticated startup cancelled`
- `No embedded script`
- `FridaGadgetR7`
- `TF0F3CObserver`
- `checkCodePointer`
- `classFactory`
- `GET /mrp HTTP/1.1`
- `endpoint.talemods.com/ws`
- `TALBC001`, `TALCE001`, `TALIC001`, `TALIR001`
- `TALE-WS-NK/v2`

</details>

---

## 13. Guide de démarrage rapide (cheat de zéro)

### 13.1 En une page

```mermaid
flowchart TD
    A[1. Extraire l'IPA] --> B[2. Copier les offsets de référence]
    B --> C[3. Valider les offsets en runtime]
    C --> D[4. Compiler la dylib ESP]
    D --> E[5. Signer]
    E --> F[6. Repacker]
    F --> G[7. Installer]
    G --> H[8. Tester]
    H --> I{OK ?}
    I -->|Oui| J[9. Documenter + bump]
    I -->|Non| K[10. Lire log.txt]
    K --> C
```

### 13.2 Ordre recommandé pour un premier cheat

1. Vérifie l'IPA original et son hash.
2. Extrais l'IPA dans `work/ipa-orig`.
3. Liste les frameworks.
4. Lis `Info.plist`.
5. Confirme la version `70.877`.
6. Ouvre `Scid` dans Ghidra.
7. Cherche les chaînes liées à la bataille.
8. Note les offsets candidats.
9. Ouvre un shell Frida sur l'appareil.
10. Valide un offset à la fois.
11. Écris un ESP minimal sans écriture mémoire.
12. Compile avec Theos.
13. Signe.
14. Injecte.
15. Repack.
16. Installe.
17. Lance.
18. Lis `log.txt`.
19. Corrige.
20. Bump la version.

### 13.3 Commandes de build Theos

```bash
cd work/tweak
make clean
make package
ls .theos/obj/debug/
```

### 13.4 Vérification finale

```bash
# résumé de conformité avant de publier un IPA
python3 - <<'PY'
import zipfile, hashlib
ipa = "TaleStars_v12.1.patched.ipa"
with zipfile.ZipFile(ipa) as z:
    names = [n for n in z.namelist() if n.endswith("Tale.dylib")]
    print("Tale.dylib count:", len(names))
    for n in names:
        info = z.getinfo(n)
        print(n, info.file_size)
PY
```

### 13.5 Checklist finale du premier cheat

- [x] IPA extrait
- [x] offsets lus
- [x] ESP compile
- [x] dylib signée
- [x] IPA repacké
- [x] un seul Tale.dylib
- [ ] test appareil OK
- [ ] log.txt OK
- [ ] version bump OK

### 13.6 Résumé de la logique de projection en table

| Étape | Calcul | Condition de rejet |
|---|---|---|
| Mult view matrix | `w = m·p` | `w <= 0.1` |
| Division perspective | `x' = x/w`, `y' = y/w` | — |
| NDC → écran | `sx = (x'+1)/2 * W` | hors bornes |
| Flipping Y | `sy = (1-y')/2 * H` | hors bornes |
| Filtre distance | `d < max` | `d >= max` |
| Dessin | dessine boîte | — |

### 13.7 Mini glossaire de la crypto

| Élément | Rôle |
|---|---|
| X25519 | échange de clés éphémère |
| ChaChaPoly / AESGCM | chiffrement authentifié |
| SHA-256 | hash / nom de suite |
| Noise_NK | pattern de handshake |
| clé publique serveur | connue à l'avance (K) |
| clé éphémère | générée à chaque session (E) |
---

# Exemple

> [!IMPORTANT]
> Cette section regroupe des exemples complets et commentés : quatre cheats simples et le contournement propre du paywall.
> Tout est fourni à titre d'ingénierie et de recherche sur des appareils que tu contrôles.

---

## Exemple 1 — ESP minimal (Frida JS)

### 1.1 Principe

```mermaid
flowchart LR
    A[Lire view matrix] --> B[Lire acteurs]
    B --> C[Projection]
    C --> D[Filtre équipe/alive]
    D --> E[Dessine boîte]
```

### 1.2 Script

```js
// work/esp_min.js — ESP minimal, lecture seule
const MAX_ACTORS = 64;
const W = 1170, H = 2532;

function project(m, x, y, z) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (w <= 0.1) return null;
  const sx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  const sy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  const px = (sx * 0.5 + 0.5) * W;
  const py = (1 - (sy * 0.5 + 0.5)) * H;
  if (px < 0 || px > W || py < 0 || py > H) return null;
  return { x: px, y: py };
}

function tick(viewMatrix, actors) {
  const out = [];
  for (let i = 0; i < Math.min(actors.length, MAX_ACTORS); i++) {
    const a = actors[i];
    if (!a || a.alive === false) continue;
    if (a.team === viewMatrix.myTeam) continue;
    const p = project(viewMatrix.m, a.x, a.y, a.z);
    if (p) out.push(p);
  }
  return out;
}

rpc.exports = { tick };
```

### 1.3 Ce que fait le script, ligne par ligne

| Ligne | Effet |
|---|---|
| `MAX_ACTORS = 64` | borne dure contre les boucles longues |
| `w <= 0.1` | rejette ce qui est derrière la caméra |
| `px/py` | convertit en coordonnées écran |
| `alive` | ignore les morts |
| `team` | ignore les alliés |
| `rpc.exports` | expose la fonction au processus hôte |

---

## Exemple 2 — Triggerbot minimal (Frida JS)

### 2.1 Principe

```mermaid
flowchart TD
    A[Cible sous le réticule] --> B{Dans l'angle seuil ?}
    B -->|Non| C[Attendre]
    B -->|Oui| D{Ennemi vivant ?}
    D -->|Non| C
    D -->|Oui| E[Appelle attack_command]
```

### 2.2 Script

```js
// work/triggerbot.js — tire uniquement si la cible est sous le réticule
const ANGLE_THRESHOLD = 0.985; // cos(10°) environ

function dot(ax, ay, az, bx, by, bz) {
  return ax * bx + ay * by + az * bz;
}

function norm(ax, ay, az) {
  return Math.sqrt(ax * ax + ay * ay + az * az);
}

function isTargetInSight(cam, target) {
  const vx = target.x - cam.x;
  const vy = target.y - cam.y;
  const vz = target.z - cam.z;
  const n = norm(vx, vy, vz);
  if (n < 1e-4) return false;
  const d = dot(vx / n, vy / n, vz / n, cam.fx, cam.fy, cam.fz);
  return d >= ANGLE_THRESHOLD;
}

rpc.exports = { isTargetInSight };
```

### 2.3 Réglage de l'angle

$$
\cos(\theta) \ge \cos(\theta_{\text{seuil}})
$$

Plus `ANGLE_THRESHOLD` est proche de 1, plus le triggerbot est précis. Un seuil à `0.95` correspond à environ 18°, plus permissif.

```mermaid
graph LR
    A[0.99] --> B[Très précis]
    C[0.98] --> D[Précis]
    E[0.95] --> F[Permissif]
```

---

## Exemple 3 — Wallhack simple

### 3.1 Principe

Le jeu masque les joueurs dans les buissons via un drapeau `bush_flag` côté client. On le neutralise en lecture uniquement pour le rendu local.

```mermaid
flowchart TD
    A[Acteur] --> B{lisible ?}
    B -->|Non| Z[Skip]
    B -->|Oui| C{bush_flag == 1 ?}
    C -->|Oui| D[Forcer visibilité locale]
    C -->|Non| E[Normal]
    D --> F[Dessine]
    E --> F
```

### 3.2 Script

```js
// work/wallhack.js — masque le drapeau bush pour l'overlay
function visibleForOverlay(actor) {
  if (!actor) return false;
  if (!actor.alive) return false;
  if (actor.team === actor.myTeam) return false;
  // On ne modifie pas la mémoire du jeu : on ignore juste le drapeau.
  return true;
}

rpc.exports = { visibleForOverlay };
```

> [!NOTE]
> Ce wallhack ne touche pas au serveur et ne modifie pas la mémoire du jeu. Il filtre simplement ce que l'overlay dessine.

---

## Exemple 4 — Paywall : déobfuscation et bypass propre

### 4.1 Les chaînes cibles

| Chaîne | Rôle | Localisation probable |
|---|---|---|
| `__authenticated__` | clé du booléen de gate | `__BW_DATA` / state machine |
| `__embedded__` | marqueur de script embarqué | state machine |
| `Authenticated content expired` | message d'expiration | state machine |
| `Authenticated content is not bytecode` | rejet de format | state machine |
| `No embedded script` | pas de script | state machine |
| `TALBC001` / `TALCE001` / `TALIC001` / `TALIR001` | protocole | gadget |
| `endpoint.talemods.com/ws` | serveur | gadget |
| `Noise_NK_25519_AESGCM_SHA256` | crypto | laserx + gadget |

### 4.1.1 Localiser une chaîne

```mermaid
flowchart TD
    A[Chaîne] --> B[Adresse virtuelle dans __cstring]
    B --> C[ADRP + ADD]
    C --> D[Fonction]
    D --> E[Contexte du test]
    E --> F{Comparaison booléenne ?}
    F -->|Oui| G[Gate]
    F -->|Non| H[Log/message]
```

### 4.2 Script Unicorn de déobfuscation

```python
# work/deobf_paywall.py — émule un déchiffreur BW pour dumper sa sortie
# Note : ce script est un squelette ; les adresses doivent être renseignées
# depuis le binaire réel (elles changent à chaque build).
from unicorn import Uc, UC_ARCH_ARM64, UC_MODE_ARM, UC_HOOK_CODE
from unicorn.arm64_const import UC_ARM64_REG_PC

def emu_decryptor(code: bytes, base: int, out_addr: int) -> bytes:
    uc = Uc(UC_ARCH_ARM64, UC_MODE_ARM)
    uc.mem_map(base & ~0xFFF, len(code) + 0x1000)
    uc.mem_write(base, code)
    uc.mem_map(out_addr & ~0xFFF, 0x1000)

    trace = []
    def on_code(uc, address, size, user_data):
        trace.append(address)
        if len(trace) > 5000:  # borne dure
            uc.emu_stop()

    uc.hook_add(UC_HOOK_CODE, on_code)
    try:
        uc.emu_start(base, base + len(code))
    except Exception as exc:
        print("arrêt émulation:", exc)
    return bytes(uc.mem_read(out_addr, 256))
```

```bash
# exemple minimal d'usage
python3 work/deobf_paywall.py
```

### 4.3 Désassemblage arm64 attendu

```text
; Exemple de logique de gate (registres/offsets indicatifs)
;
;   adrp  x0, __authenticated___addr
;   add   x0, x0, #lo12(__authenticated__)
;   ldrb  w0, [x0]              ; <-- PAYWALL #1 lire is_authenticated
;   cbz   w0, deny              ; <-- PAYWALL #2 si faux, refuser
;   ldr   x1, [x19, #0x18]      ; <-- PAYWALL #3 charger le script
;   cmp   x1, #0
;   b.eq  no_script             ; <-- PAYWALL #4 pas de script
;   ...
; deny:
;   mov   w0, #0                ; <-- PAYWALL #5 retour faux
;   b     done
```

```mermaid
flowchart TD
    A[Entrée gate_check] --> B[Charge __authenticated__]
    B --> C{Valeur != 0 ?}
    C -->|Non| D[retour 0 = paywall]
    C -->|Oui| E{script != null ?}
    E -->|Non| F[retour 0 = pas de script]
    E -->|Oui| G{bytecode valide ?}
    G -->|Non| H[retour 0 = pas bytecode]
    G -->|Oui| I[retour 1 = premium]
```

### 4.4 Les trois niveaux de modification

#### Niveau 1 — hook `MSHookFunction` (recommandé)

```objc
// work/tweak_gate/Tweak.x
#import <Foundation/Foundation.h>
#import <substrate.h>

static int (*orig_gate_check)(void *ctx);

static int hook_gate_check(void *ctx) {
    return 1; // se faire passer pour premium
}

%ctor {
    void *sym = MSFindSymbol(NULL, "_gate_check");
    if (sym) {
        MSHookFunction(sym, (void *)hook_gate_check, (void **)&orig_gate_check);
    }
}
```

```diff
- unauthenticated = gate_check();
+ unauthenticated = 1; // hook
```

#### Niveau 2 — écriture runtime `is_authenticated = 1`

```js
// work/premium.js — écriture ponctuelle en mémoire (réversible au reboot)
function forcePremium(gateAddr) {
  if (!gateAddr) return false;
  try {
    gateAddr.writeU8(1);
    return gateAddr.readU8() === 1;
  } catch (e) {
    return false;
  }
}

rpc.exports = { forcePremium };
```

#### Niveau 3 — NOP de la branche en mémoire uniquement

```js
// work/nop_branch.js — remplace cbz par nop dans la mémoire du processus
const NOP = 0xd503201f;

function nopBranch(addr) {
  try {
    addr.writeU32(NOP);
    return true;
  } catch (e) {
    return false;
  }
}

rpc.exports = { nopBranch };
```

> [!CAUTION]
> Le NOP de branche n'est jamais écrit sur le disque. Au reboot, la mémoire est rechargée depuis le dylib original.

### 4.5 Pourquoi le lancement ne casse pas

```mermaid
flowchart TD
    A[Tale.dylib] --> B[Intact : même taille]
    A --> C[Intact : même SHA-256]
    A --> D[Intact : mêmes load commands]
    E[Hook séparé] --> F[Isolé du state machine]
    G[Un seul Tale.dylib] --> H[Pas de conflit de chargement]
    B --> I[Boot OK]
    C --> I
    D --> I
    F --> I
    H --> I
```

| Garantie | Façon de la vérifier |
|---|---|
| Taille identique | `stat -c%s Tale.dylib` |
| SHA-256 identique | `sha256sum Tale.dylib` |
| Un seul dylib | `find ... -name Tale.dylib | wc -l` |
| Handshake non touché | grep sur le diff |
| Build reproductible | version bump + `log.txt` |

### 4.6 Vérification avec `log.txt`

```text
[2026-12-22 15:10:00] [boot] version=1.1.0
[2026-12-22 15:10:00] [boot] Tale.dylib taille=13823456
[2026-12-22 15:10:00] [boot] hash ok
[2026-12-22 15:10:01] [gate] hook installé
[2026-12-22 15:10:01] [gate] avant=0 -> force=1
[2026-12-22 15:10:02] [OK] mod actif
```

### 4.7 Arbre de décision du bypass

```mermaid
flowchart TD
    A[Paywall présent] --> B{Comprendre le gate}
    B --> C[Chaînes xref]
    C --> D{Offset trouvé et validé ?}
    D -->|Non| E[Continuer l'analyse]
    D -->|Oui| F{Choisir le support}
    F -->|Runtime| G[Hook MSHookFunction]
    F -->|Disque| H{Patch minimal possible ?}
    H -->|Non| G
    H -->|Oui| I[Patch in-place + vérif hash]
    G --> J[Test appareil]
    I --> J
    J --> K{Lance ?}
    K -->|Non| L[Lire log.txt]
    L --> B
    K -->|Oui| M{Mod actif ?}
    M -->|Non| N[Vérifier retour hook]
    M -->|Oui| O[Ship]
    N --> G
```

### 4.8 Tableau des erreurs de bypass

| Erreur | Symptôme | Correction |
|---|---|---|
| Mauvais offset gate | mod inactif | re-vérifier xref |
| Hook sur fonction interne | crash | hooker la fonction exportée |
| NOP disque | crash au boot | repasser en hook runtime |
| Modification bytecode | paywall persiste | vérifier format du script |
| Signature oubliée | installation KO | `ldid -S --deep` |

### 4.9 Checklist du bypass propre

- [x] Gate identifié et confirmé
- [x] Méthode runtime choisie
- [x] Hook isolé dans dylib séparée
- [x] `Tale.dylib` intact
- [x] Un seul `Tale.dylib`
- [x] Log automatique activé
- [x] Version bumpée
- [ ] Test appareil confirmé

---

## Exemple 5 — Journal automatique unifié

### 5.1 Principe

```mermaid
flowchart TD
    A[Événement] --> B{Niveau}
    B -->|info| C[log.txt]
    B -->|warn| C
    B -->|error| C
    C --> D[Rotation / trim si > 256 Ko]
```

### 5.2 Script complet

```js
// work/logger.js — écrit chaque événement dans Documents/log.txt
const MAX_BYTES = 262144;

function log(level, tag, message) {
  try {
    const path = "/var/mobile/Documents/log.txt";
    const file = new File(path, "a");
    const ts = new Date().toISOString();
    file.write(`[${ts}] [${level}] [${tag}] ${message}\n`);
    file.close();
    // Trim simple si le fichier devient trop gros.
    if (file.stat().size > MAX_BYTES) {
      const f = new File(path, "r");
      const text = f.read();
      f.close();
      const w = new File(path, "w");
      w.write(text.slice(-(MAX_BYTES / 2)));
      w.close();
    }
  } catch (e) {
    // On ne fait jamais planter le processus pour un log raté.
  }
}

rpc.exports = { log };
```

---

## Exemple 6 — Test de non-régression du lancement

### 6.1 Principe

```mermaid
flowchart TD
    A[Build] --> B[Check un seul dylib]
    B --> C[Check taille]
    C --> D[Check hash]
    D --> E[Check unzip]
    E --> F{Tout OK ?}
    F -->|Oui| G[Installer]
    F -->|Non| H[Ne pas installer]
```

### 6.2 Script

```bash
#!/usr/bin/env bash
set -euo pipefail

IPA="${1:-TaleStars_v12.1.patched.ipa}"
TALE="Payload/laser.app/Frameworks/Tale.framework/Tale.dylib"

count=$(unzip -l "$IPA" | grep -c "$TALE" || true)
if [ "$count" -ne 1 ]; then
  echo "FAIL: Tale.dylib count=$count"
  exit 1
fi

tmp=$(mktemp -d)
unzip -o -q "$IPA" "$TALE" -d "$tmp"
size=$(stat -c%s "$tmp/$TALE")
echo "Tale.dylib size=$size"
if [ "$size" -ne 13823456 ]; then
  echo "FAIL: taille modifiée"
  exit 1
fi

unzip -t "$IPA" >/dev/null
echo "OK: IPA valide"
rm -rf "$tmp"
```

### 6.3 Sortie attendue

```text
Tale.dylib size=13823456
OK: IPA valide
```

---

## Exemple 7 — Visualisation du graphe d'attaque (données GeoJSON)

Pour documenter un trajet de reconnaissance ou une carte de serveur :

```geojson
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "properties": { "name": "endpoint.talemods.com" },
      "geometry": { "type": "Point", "coordinates": [-73.5673, 45.5017] }
    },
    {
      "type": "Feature",
      "properties": { "name": "relais local" },
      "geometry": { "type": "Point", "coordinates": [-73.5600, 45.5100] }
    }
  ]
}
```

### 7.1 Lien avec la géo

```mermaid
graph LR
    A[Client] --> B[Relais]
    B --> C[endpoint.talemods.com]
    C --> D[Backend]
```

---

## Exemple 8 — Raccourcis clavier d'inspection

| Action | Raccourci |
|---|---|
| Ouvrir le désassembleur | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>I</kbd> |
| Chercher une chaîne | <kbd>Ctrl</kbd> + <kbd>F</kbd> |
| Aller à une adresse | <kbd>G</kbd> |
| Xrefs sur une adresse | <kbd>X</kbd> |
| Renommer un symbole | <kbd>N</kbd> |
| Revenir en arrière | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> |

Appuie sur <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd> pour dupliquer une vue de désassemblage côte à côte.

---

## Exemple 9 — Calcul mathématique du cône de visée

Soit $\theta$ l'angle entre le vecteur caméra $\vec{v}$ et la direction cible $\vec{d}$ :

$$
\theta = \arccos\left(\frac{\vec{v} \cdot \vec{d}}{\lVert \vec{v} \rVert \, \lVert \vec{d} \rVert}\right)
$$

Le triggerbot tire si :

$$
\theta < \theta_{\text{seuil}} \quad \Longleftrightarrow \quad
\frac{\vec{v} \cdot \vec{d}}{\lVert \vec{v} \rVert \, \lVert \vec{d} \rVert} > \cos(\theta_{\text{seuil}})
$$

```mermaid
graph TD
    A[Vecteur caméra] --> B[Produit scalaire]
    C[Vecteur cible] --> B
    B --> D[Normalisation]
    D --> E{cos > seuil ?}
    E -->|Oui| F[Tire]
    E -->|Non| G[Attend]
```

---

## Exemple 10 — Journal de bord d'une session de patch

| Étape | Action | Résultat |
|---|---|---|
| 1 | Extraire IPA | OK |
| 2 | Vérifier un seul Tale.dylib | OK |
| 3 | Noter taille/hash | OK |
| 4 | Désassembler `Tale.dylib` | OK |
| 5 | Trouver chaînes gate | OK |
| 6 | Émuler déchiffreurs | OK |
| 7 | Choisir hook runtime | OK |
| 8 | Compiler tweak | OK |
| 9 | Signer | OK |
| 10 | Repack direct | OK |
| 11 | Vérifier archive | OK |
| 12 | Installer | OK |
| 13 | Lancer | OK |
| 14 | Mod actif | OK |

### 10.1 Diagramme final

```mermaid
flowchart LR
    A[IPA original] --> B[Analyse]
    B --> C[Stratégie hook]
    C --> D[Tweak + log]
    D --> E[Repack direct]
    E --> F[Vérif]
    F --> G[Ship]
```

---

## Exemple 11 — Template de fiche de build

```markdown
# Build TaleStars v12.1 — mod vX.Y.Z

- Date : 2026-12-22
- Base : 70.877
- Patch : <description>
- Fichier touché : Tale.dylib (in-place) / tweak séparée
- Taille Tale.dylib avant/après : 13823456 / 13823456
- SHA-256 avant/après : 32f0... / ...
- Un seul Tale.dylib : oui
- Log : Documents/log.txt
- Résultat lancement : OK / KO
- Notes :
```

---

## Exemple 12 — Table de correspondance des versions

| Version mod | Date | Changement | Statut |
|---|---|---|---|
| 1.0.0 | 2026-12-22 | analyse initiale | OK |
| 1.0.1 | 2026-12-22 | ajout logger | OK |
| 1.0.2 | 2026-12-22 | correctif injection | KO |
| 1.0.3 | 2026-12-22 | hook gate runtime | OK |

```mermaid
graph LR
    A[1.0.0] --> B[1.0.1] --> C[1.0.2 KO] --> D[1.0.3 OK]
```

---

## Exemple 13 — Résumé des commandes de vérification

```bash
# 1. Un seul Tale.dylib dans l'IPA
unzip -l TaleStars_v12.1.patched.ipa | grep -c "Tale.dylib"

# 2. Taille exacte
unzip -p TaleStars_v12.1.patched.ipa \
  Payload/laser.app/Frameworks/Tale.framework/Tale.dylib | wc -c

# 3. SHA-256
unzip -p TaleStars_v12.1.patched.ipa \
  Payload/laser.app/Frameworks/Tale.framework/Tale.dylib | sha256sum

# 4. Archive valide
unzip -t TaleStars_v12.1.patched.ipa >/dev/null && echo "archive OK"
```

---

## Exemple 14 — Arbre de décision final « est-ce que je publie ce build ? »

```mermaid
flowchart TD
    A[Build prêt] --> B{Un seul Tale.dylib ?}
    B -->|Non| Z[Ne pas publier]
    B -->|Oui| C{Taille identique ?}
    C -->|Non| Z
    C -->|Oui| D{Hash identique ?}
    D -->|Non| Z
    D -->|Oui| E{Archive valide ?}
    E -->|Non| Z
    E -->|Oui| F{Lance sur appareil ?}
    F -->|Non| Z
    F -->|Oui| G{log.txt OK ?}
    G -->|Non| Z
    G -->|Oui| H{Publié ?}
    H -->|Oui| I[Ship]
    Z --> J[Retour analyse]
```

---

## Exemple 15 — Glossaire des symboles de diagramme

| Forme | Signification |
|---|---|
| `[Texte]` | processus ou état |
| `{Question}` | décision |
| `([Texte])` | étape de démarrage/fin |
| `((Texte))` | cercle |
| `-->|label|` | transition étiquetée |
| `subgraph` | regroupement |

---

## Exemple 16 — Rappel des règles de sûreté opérationnelle

1. Ne jamais écraser le backup.
2. Toujours tester une modification sur une copie.
3. Toujours vérifier les hashes avant de repack.
4. Toujours loguer le moindre échec.
5. Toujours bumper la version.
6. Toujours revenir à l'IPA propre en cas de crash.
7. Ne jamais patcher un state machine en masse.
8. Préférer le hook runtime au patch disque.

---

## Exemple 17 — Synthèse : de l'analyse au ship

```mermaid
flowchart TD
    A[IPA] --> B[Analyse statique]
    B --> C[Comprendre logique]
    C --> D[Identifier gate/paywall]
    D --> E[Choisir méthode]
    E --> F[Hook runtime ou patch minimal]
    F --> G[Build + log]
    G --> H[Test]
    H --> I{OK}
    I -->|Oui| J[Bump + archive]
    I -->|Non| B
```

---

## Exemple 18 — Pack de commandes pour un test rapide

```bash
# test rapide : vérifier les hash de l'IPA et du dylib
sha256sum TaleStars_v12.1.ipa
unzip -p TaleStars_v12.1.ipa \
  Payload/laser.app/Frameworks/Tale.framework/Tale.dylib | sha256sum

# test rapide : vérifier l'intégrité zip
unzip -t TaleStars_v12.1.ipa | tail -n 1
```

---

## Exemple 19 — Tableau des versions de Frida

| Frida | Compatible gadget | Remarque |
|---|---|---|
| 17.x | Gadget 17.x | courant |
| 16.x | Gadget 16.x | ancien |
| 15.x | Gadget 15.x | legacy |

---

## Exemple 20 — Conclusion

Tout le pipeline est ici : de l'extraction IPA au test de lancement, de la lecture des offsets aux hooks runtime, du paywall au bypass propre avec log automatique. Le fichier `TUTORIAL.md` est fait pour être relu à chaque nouvelle build : commence par la section correspondante, applique les étapes, vérifie les hashes, lis `log.txt`, puis bumpe la version.
---

## 14. Le protocole Tale de bout en bout

### 14.1 Vue d'ensemble des paquets

```mermaid
sequenceDiagram
    participant G as Gadget Tale
    participant W as Serveur WS
    participant L as laserx

    G->>L: demande de clé publique serveur
    L-->>G: clé publique + suite Noise
    G->>W: TALBC001 (begin)
    W-->>G: TALCE001 (challenge)
    G->>W: TALIC001 (init)
    W-->>G: TALIR001 (init response)
    G->>W: paquet chiffré (script)
    W-->>G: ACK
    G->>G: vérifie __authenticated__ + bytecode
```

### 14.2 Les types de paquets

| Type | Direction | Rôle |
|---|---|---|
| `TALBC001` | gadget → serveur | début de session |
| `TALCE001` | serveur → gadget | challenge / clé éphémère |
| `TALIC001` | gadget → serveur | initialisation / preuve |
| `TALIR001` | serveur → gadget | réponse d'initialisation |

```mermaid
graph TD
    A[TALBC001] --> B[TALCE001]
    B --> C[TALIC001]
    C --> D[TALIR001]
    D --> E{authentifié ?}
    E -->|Oui| F[script reçu]
    E -->|Non| G[fermeture]
```

### 14.3 Découpage du handshake Noise_NK

```mermaid
flowchart LR
    A[clé serveur connue] --> B[génère éphémère]
    B --> C[DH + HKDF]
    C --> D[handshake state]
    D --> E[cipher state]
    E --> F[transport chiffré AESGCM]
```

| Étape | Math | Sortie |
|---|---|---|
| Envoi e | génération X25519 | clé publique éphémère |
| DH(s, e) | multiplication courbe | secret partagé |
| HKDF | dérivation | clés de chiffrement |
| Transport | AES-GCM | paquets chiffrés |

### 14.4 Où lire le trafic sans casser le gate

```bash
# Frida : observer les appels de réception sans modifier le flux
frida-trace -U -f com.supercell.laser -i "recv" -i "gcm_decrypt"
```

```mermaid
flowchart TD
    A[Observer] --> B{Touche au gate ?}
    B -->|Non| C[Lecture seule autorisée]
    B -->|Oui| D[Ne pas modifier]
```

---

## 15. Le state machine BW en détail

### 15.1 Structure d'un état

```text
┌────────────────────────────────────────┐
│ State machine : table de transitions   │
├────────────────────────────────────────┤
│ index 0 : pointeur vers routine        │
│ index 1 : pointeur vers routine        │
│ ...                                    │
│ index N : pointeur vers routine        │
├────────────────────────────────────────┤
│ slot 0x50 : données remplies runtime   │
└────────────────────────────────────────┘
```

```mermaid
graph TD
    A[Entrée] --> B{Initialisé ?}
    B -->|Non| C[Appel stub brk]
    B -->|Oui| D[Lit l'index]
    D --> E[Table de sauts]
    E --> F[Routine correspondante]
    F --> G[Décide suite]
```

### 15.2 Pourquoi un tel packer

```mermaid
flowchart LR
    A[Code source] --> B[Compiler]
    B --> C[Aplatir les fonctions]
    C --> D[Chiffrer les chaînes]
    D --> E[Stubs brk + slots]
    E --> F[Runtime : reconstruire]
```

### 15.3 Ce qu'il ne faut PAS faire

```diff
- // NOP en masse de 6 branches dans le state machine
- 0x1389a0: 0xD503201F
- 0x138ef8: 0xD503201F
- 0x13b65c: 0xD503201F
- 0x13d8d0: 0xD503201F
- 0x13e3b8: 0xD503201F
- 0x13e628: 0xD503201F
+ // Hook runtime ciblé ou patch minimal vérifié
```

### 15.4 Ce qu'il faut faire

```mermaid
flowchart TD
    A[Comprendre le gate] --> B[Valider l'offset]
    B --> C[Choisir hook runtime]
    C --> D[Log avant/après]
    D --> E[Test lancement]
    E --> F{Succès}
    F -->|Oui| G[Version bump]
    F -->|Non| A
```

---

## 16. Méthodes avancées d'offset

### 16.1 Comparaison entre deux builds

```mermaid
graph LR
    A[Scid build N] --> B[hash / diff]
    C[Scid build N+1] --> B
    B --> D{Sections stables}
    D -->|Oui| E[réutiliser offsets]
    D -->|Non| F[re-scanner ciblé]
```

```bash
# diff grossier des tailles et hashes
stat -c%s work/ipa-orig/Payload/laser.app/Frameworks/Scid.framework/Scid
sha256sum work/ipa-orig/Payload/laser.app/Frameworks/Scid.framework/Scid
```

### 16.2 Pattern scan robuste

```python
# work/pattern_scan.py — recherche un motif d'octets dans un binaire
def find_all(data: bytes, needle: bytes, limit: int = 20):
    results = []
    start = 0
    while True:
        idx = data.find(needle, start)
        if idx == -1:
            break
        results.append(idx)
        start = idx + 1
        if len(results) >= limit:
            break
    return results


def scan_file(path: str, pattern: bytes):
    with open(path, "rb") as fh:
        data = fh.read()
    return find_all(data, pattern)
```

### 16.3 Chaîne xref → offset

```mermaid
flowchart TD
    A[Chaîne] --> B[adrp/add]
    B --> C[Fonction]
    C --> D[ldr [xN, #imm]]
    D --> E[imm = offset]
    E --> F[Valider]
```

### 16.4 Vérifier un offset par lecture contrôlée

```js
// work/validate_offset.js — lit une valeur et la compare à l'attendu
function validate(base, offset, expected) {
  try {
    const value = base.add(offset).readU32();
    return value === expected;
  } catch (e) {
    return false;
  }
}

rpc.exports = { validate };
```

---

## 17. Structures de données utiles

### 17.1 Modèle d'un acteur

| Champ | Type | Offset | Notes |
|---|---|---|---|
| vtable | ptr | `0x00` | classe |
| pos | vec3 | `0x08` | x, y, z float |
| team | u8 | `0x1C` | 0/1 |
| hp | i16 | `0x20` | points de vie |
| max_hp | i16 | `0x24` | max |
| bush | u8 | `0x28` | drapeau |
| alive | u8 | `0x2C` | 0/1 |
| name | ptr | `0x30` | chaîne |

### 17.2 Modèle de la bataille

```mermaid
graph TD
    A[LogicBattle] --> B[entity list]
    B --> C[actors 0..N]
    A --> D[view matrix]
    A --> E[tick counter]
    A --> F[local player]
```

### 17.3 Modèle caméra

| Champ | Signification |
|---|---|
| view matrix | 4×4 flottants |
| fov | champ de vision |
| position | vec3 |
| forward | vec3 normalisé |

### 17.4 Représentation mémoire d'une matrice

```text
Index mémoire :   0    1    2    3
Ligne 0        [ m0   m1   m2   m3  ]
Ligne 1        [ m4   m5   m6   m7  ]
Ligne 2        [ m8   m9   m10  m11 ]
Ligne 3        [ m12  m13  m14  m15 ]
```

---

## 18. Boîte à outils de diagnostic

### 18.1 Décision « où est le problème »

```mermaid
flowchart TD
    A[App crash] --> B{Avant UI ?}
    B -->|Oui| C[Problème boot]
    B -->|Non| D[Problème runtime]
    C --> E{Log présent ?}
    E -->|Oui| F[Lire erreur]
    E -->|Non| G[Tweak non chargé / signature]
    D --> H{Mod actif ?}
    H -->|Non| I[Gate / hook]
    H -->|Oui| J[Lecture mémoire / offsets]
```

### 18.2 Fichiers de logs utiles

| Fichier | Contenu |
|---|---|
| `Documents/log.txt` | logs du tweak |
| `DiagnosticReports/*.ips` | crash logs iOS |
| Console Xcode | logs système |

### 18.3 Retirer les logs sans casser le build

```bash
rm -f work/ipa-patched/Payload/laser.app/Documents/log.txt
```

### 18.4 Table de diagnostic rapide

| Erreur | Module | Correctif |
|---|---|---|
| SIGTRAP à `brk` | BW | revenir backup |
| `EXC_BAD_ACCESS` lecture | ESP | borner les pointeurs |
| `dlerror` load | injection | vérifier load commands |
| install fail | signature | `ldid -S --deep` |

---

## 19. Bonnes pratiques de versionnage

### 19.1 Convention

```mermaid
graph LR
    A[majeur.mineur.correctif] --> B[1.0.0 initial]
    B --> C[1.1.0 nouvelle feature]
    C --> D[1.1.1 correctif]
```

### 19.2 Changelog

| Version | Date | Contenu |
|---|---|---|
| 1.0.0 | 2026-12-22 | analyse + patch minimal |
| 1.0.1 | 2026-12-22 | ajout du logger |
| 1.1.0 | 2026-12-22 | hook gate runtime |

### 19.3 Nommage des fichiers

```text
TaleStars_v12.1_mod_1.0.0.ipa
TaleStars_v12.1_mod_1.0.1.ipa
TaleStars_v12.1_mod_1.1.0.ipa
```

---

## 20. Synthèse des syntaxes Markdown utilisées

| Syntaxe | Où dans ce document |
|---|---|
| Diagrammes Mermaid | partout |
| Callouts `> [!NOTE]` | sections 0, 7, 8, 13 |
| Accordéons `<details>` | sections 8.7, 11.2, 12.9 |
| Cases à cocher | sections 7.4, 10.5, 11.1, 13.5 |
| Math LaTeX | sections 4.4, 8.6, 9, 12.4, exemples |
| Bloc diff | sections 7.6, 15.3, exemple 4 |
| Bloc geojson | exemple 7 |
| Touches `<kbd>` | exemple 8 |
| Tableaux | tout le document |

### 20.1 Exemple de callout combo

> [!NOTE]
> Une note informative.

> [!TIP]
> Une astuce actionnable.

> [!IMPORTANT]
> Un détail critique.

> [!WARNING]
> Une prudence à avoir.

> [!CAUTION]
> Un danger immédiat.

### 20.2 Exemple de checklist opérationnelle

- [x] Analyse
- [x] Patch minimal
- [ ] Test appareil
- [ ] Publication

### 20.3 Dernier diagramme

```mermaid
graph TD
    A[Début] --> B{Prêt à shipper ?}
    B -->|Oui| C[Version bump]
    B -->|Non| D[Continuer l'analyse]
    C --> E[Archive]
    D --> A
```
---

## 21. Modèles prêts à copier

### 21.1 Modèle de rapport de recherche

```markdown
# Rapport d'analyse — TaleStars 70.877

## Résumé
- Objectif : <décrire>
- Cible : Tale.dylib / Scid / laserx
- Build : 70.877

## Méthode
1. Extraction de l'IPA
2. Analyse Mach-O
3. Repérage des chaînes
4. Xrefs et offsets candidats
5. Validation runtime

## Résultats
- Gate :
- Paywall :
- Offsets :

## Risques
- <liste>

## Suite
- <étapes>
```

### 21.2 Modèle de fiche de hook

```objc
// Modèle de hook Substrate avec log et fallback sûr.
#import <substrate.h>

static void *(*orig_target)(void *a, void *b);

static void *hook_target(void *a, void *b) {
    if (orig_target == NULL) {
        return NULL; // fail closed : pas de crash si l'original manque
    }
    return orig_target(a, b);
}

%ctor {
    void *sym = MSFindSymbol(NULL, "_target");
    if (sym != NULL) {
        MSHookFunction(sym, (void *)hook_target, (void **)&orig_target);
    }
}
```

### 21.3 Modèle de capture de crash

```mermaid
flowchart TD
    A[Exception] --> B{Type}
    B -->|SIGSEGV| C[Adresse fautive]
    B -->|SIGTRAP| D[BRK / assertion]
    B -->|SIGABRT| E[abort()]
    C --> F[Backtrace]
    D --> F
    E --> F
    F --> G[log.txt + .ips]
```

### 21.4 Modèle de test unitaire d'offset

```js
// work/test_offsets.js — vérifie une table d'offsets contre des valeurs attendues
const CHECKS = [
  // { name: "hp", offset: 0x20, expected: 1000 },
];

function runChecks(base) {
  const failures = [];
  for (const c of CHECKS) {
    try {
      const actual = base.add(c.offset).readU32();
      if (actual !== c.expected) {
        failures.push(`${c.name}: attendu ${c.expected}, lu ${actual}`);
      }
    } catch (e) {
      failures.push(`${c.name}: lecture impossible`);
    }
  }
  return failures;
}

rpc.exports = { runChecks };
```

### 21.5 Modèle de note de version

```text
VERSION 1.2.0 — 2026-12-22
- ajout : support du hook gate
- correctif : bornes sur les acteurs ESP
- correctif : log rotatif
- testé sur : iOS 17.x, build 70.877
- statut : OK
```

---

## 22. Analyse des risques techniques

### 22.1 Matrice risques / impacts

```mermaid
graph TD
    A[Risques] --> B[Crash au lancement]
    A --> C[Mod inactif]
    A --> D[Détection comportementale]
    A --> E[Corruption IPA]
    B --> F[Impact élevé]
    C --> G[Impact moyen]
    D --> H[Impact variable]
    E --> I[Impact élevé]
```

### 22.2 Mesures de mitigation

| Risque | Mitigation |
|---|---|
| Crash au lancement | backup + vérif hashes |
| Mod inactif | hook du gate, log |
| Détection | rester en lecture seule |
| Corruption IPA | copie de travail séparée |
| Offsets périmés | re-scan à chaque build |
| Signature | `ldid -S --deep` |

### 22.3 Arbre de décision de mitigation

```mermaid
flowchart TD
    A[Modification prévue] --> B{Touche au binaire protégé ?}
    B -->|Non| C[Appliquer]
    B -->|Oui| D{Peut-on faire un hook runtime ?}
    D -->|Oui| E[Hook]
    D -->|Non| F{Patch minimal vérifiable ?}
    F -->|Oui| G[Backup + patch + vérif]
    F -->|Non| H[Abandonner]
```

---

## 23. Journal de test exemple

### 23.1 Tableau de test

| # | Test | Attendu | Obtenu | Statut |
|---|---|---|---|---|
| 1 | Lancement | écran titre | écran titre | PASS |
| 2 | Chargement log | `log.txt` créé | créé | PASS |
| 3 | Gate hook | premium | premium | PASS |
| 4 | ESP | boîtes | boîtes | PASS |
| 5 | Crash en partie | aucun | aucun | PASS |

### 23.2 Graphe de progression des tests

```mermaid
flowchart LR
    T1[Test 1] --> T2[Test 2]
    T2 --> T3[Test 3]
    T3 --> T4[Test 4]
    T4 --> T5[Test 5]
    T5 --> R[Release]
```

### 23.3 Séquence de validation finale

```mermaid
sequenceDiagram
    participant Dev as Toi
    participant IPA as IPA final
    participant Dev2 as Device
    participant Log as log.txt

    Dev->>IPA: vérifier un seul Tale.dylib
    IPA-->>Dev: OK
    Dev->>IPA: vérifier taille + hash
    IPA-->>Dev: OK
    Dev->>Dev2: installer
    Dev2->>Log: lance
    Log-->>Dev: "OK mod actif"
    Dev->>Dev: bump version
```

---

## 24. FAQ avancée

<details>
<summary>Comment savoir si mon hook est appelé ?</summary>

Ajoute une ligne `logLine(@"hook appelé")` au début de la fonction hookée, puis relance l'app et consulte `Documents/log.txt`. Si la ligne n'apparaît pas, le hook n'a jamais été exécuté.

</details>

<details>
<summary>Comment vérifier qu'un dylib est bien signé ?</summary>

Utilise `ldid -h` sur le binaire ; la commande affiche les entités de signature. Une sortie vide indique un binaire non signé.

</details>

<details>
<summary>Pourquoi vérifier la taille du dylib et pas seulement son hash ?</summary>

Parce qu'un outil de patch peut changer la taille avant de produire un hash différent. La taille est le premier contrôle rapide pour détecter une altération de structure.

</details>

<details>
<summary>Comment repérer un state machine flattened ?</summary>

Cherche un long bloc de code sans appels de fonction, un grand nombre de tables de sauts (`br xN`), et un ou deux gros switchs à l'origine de toute la logique.

</details>

<details>
<summary>Que faire si le déchiffrement Unicorn boucle ?</summary>

La routine attend probablement une entrée que tu ne fournis pas. Ajoute une borne d'instructions, puis inspecte les registres au moment où elle dépasse la limite.

</details>

<details>
<summary>Comment isoler la cause d'un crash au boot ?</summary>

Reviens à l'IPA propre, confirme qu'il lance, puis introduis une seule modification à la fois. Chaque build doit changer une seule chose.

</details>

---

## 25. Glossaire étendu

| Terme | Définition |
|---|---|
| adrp | instruction arm64 : calcule une page d'adresse |
| add lo12 | complète une adresse page+offset |
| cbz | branche si zéro |
| cbnz | branche si non-zéro |
| ldrb | charge un octet |
| ldr | charge un mot |
| br | branche vers registre |
| brk | point d'arrêt logiciel |
| nop | aucune opération |
| hkdf | dérivation de clé |
| x25519 | courbe elliptique |
| aes-gcm | chiffrement authentifié |
| sigtrap | signal d'arrêt de debug |
| exc_bad_access | accès mémoire invalide |
| lc_load_dylib | load command de dépendance |
| rpath | chemin de recherche de dylib |
| dyld | chargement dynamique iOS |
| mmap | mapping mémoire |
| rpm | read process memory |
| wpm | write process memory |
| rpc | appel distant frida |
| ctor | constructeur de module |
| dlsym | recherche de symbole |

---

## 26. Arbre de décision « faut-il patcher le disque ou hooker ? »

```mermaid
flowchart TD
    A[Besoin de changer un comportement] --> B{Le code est-il dans Tale.dylib ?}
    B -->|Non| C[Module normal : patch ou hook possible]
    B -->|Oui| D{Protégé par BW ?}
    D -->|Non| E[Patch in-place vérifiable]
    D -->|Oui| F[Hook runtime uniquement]
    C --> G{Taille du binaire critique ?}
    G -->|Oui| F
    G -->|Non| E
    E --> H[Vérifier hash + taille]
    F --> I[Log + version bump]
    H --> I
```

---

## 27. Pour aller plus loin

### 27.1 Pistes d'approfondissement

- Analyse dynamique complète du tick de bataille.
- Journalisation des packets côté serveur pour comprendre l'autorité.
- Étude du protocole Noise en local pour reproduire un client de test.
- Optimisation de l'overlay pour limiter la charge GPU.
- Automatisation de la vérification de build dans un script unique.
- Comparaison des builds pour détecter les offsets automatiquement.

### 27.2 Feuille de route long terme

```mermaid
flowchart LR
    A[Build stable] --> B[Automatisation tests]
    B --> C[Analyse protocolaire]
    C --> D[Documentation complète]
    D --> E[Mode recherche avancée]
```

### 27.3 Dernier mot

```mermaid
graph TD
    A[Comprendre] --> B[Valider]
    B --> C[Patcher proprement]
    C --> D[Vérifier]
    D --> E[Documenter]
    E --> F[Recommencer]
```
