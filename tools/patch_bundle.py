#!/usr/bin/env python3
"""Patch an extracted Brawl Stars .app bundle in place.

- Removes TaleStars-only artifacts (Frameworks/Tale.framework, res/tale).
- Injects our own LMS.framework from the official Frida gadget binary.
- Repoints (or adds) the LC_LOAD_DYLIB for the mod runtime to @rpath/LMS.framework/LMS.
- Drops the bundled agent into LMS.framework/Resources and writes gadget config.

Does not touch game assets, TaleStars code, licensing, or backend config.
"""
import argparse
import os
import pathlib
import plistlib
import re
import shutil
import struct
import sys

LC_LOAD_DYLIB = 0x0C
LC_LOAD_WEAK_DYLIB = 0x80000018
LC_REEXPORT_DYLIB = 0x8000001F
LC_LAZY_LOAD_DYLIB = 0x20
LC_LOAD_UPWARD_DYLIB = 0x80000023
DYLIB_CMDS = {LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB, LC_REEXPORT_DYLIB, LC_LAZY_LOAD_DYLIB, LC_LOAD_UPWARD_DYLIB}

MH_MAGIC_64 = 0xFEEDFACF
FAT_MAGIC = 0xCAFEBABE
FAT_MAGIC_64 = 0xCAFEBABF
CPU_TYPE_ARM64 = 0x0100000C

TARGET_RPATH = "@rpath/LMS.framework/LMS"
TALE_NEEDLE = b"Tale.framework/Tale.dylib"

FRAMEWORK_PLIST = {
    "CFBundleIdentifier": "com.lemmodstars.runtime",
    "CFBundleName": "LMS",
    "CFBundleDisplayName": "LMS",
    "CFBundleExecutable": "LMS",
    "CFBundlePackageType": "FMWK",
    "CFBundleInfoDictionaryVersion": "6.0",
    "CFBundleVersion": "1",
    "CFBundleShortVersionString": "1.0",
    "MinimumOSVersion": "15.0",
    "CFBundleSupportedPlatforms": ["iPhoneOS"],
    "DTPlatformName": "iphoneos",
}

GADGET_CONFIG = {
    "interaction": {
        "type": "script",
        "path": "agent.js",
        "on_change": "ignore",
    },
    "runtime": "qjs",
}


def align8(n: int) -> int:
    return (n + 7) & ~7


def patch_thin(data: bytearray, base: int) -> bool:
    magic, cputype, _cpusub, _filetype, ncmds, sizeofcmds, _flags, _res = struct.unpack_from("<IIIIIIII", data, base)
    if magic != MH_MAGIC_64:
        raise SystemExit(f"unsupported Mach-O magic {magic:#x} at {base:#x}")
    if cputype != CPU_TYPE_ARM64:
        raise SystemExit(f"unexpected cputype {cputype:#x} at {base:#x}")

    off = base + 32
    end = off + sizeofcmds
    patched = False
    already = False
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        if cmdsize < 8:
            raise SystemExit(f"invalid load command size at {off:#x}")
        if cmd in DYLIB_CMDS:
            name_off = struct.unpack_from("<I", data, off + 8)[0]
            start = off + name_off
            stop = data.find(b"\x00", start, off + cmdsize)
            if stop < 0:
                stop = off + cmdsize
            name = bytes(data[start:stop])
            if TALE_NEEDLE in name or name.endswith(b"/Tale.framework/Tale.dylib"):
                room = (off + cmdsize) - start
                replacement = TARGET_RPATH.encode("ascii") + b"\x00"
                if len(replacement) > room:
                    raise SystemExit("not enough room in existing load command for LMS rpath")
                data[start:start + room] = replacement + b"\x00" * (room - len(replacement))
                patched = True
            elif name == TARGET_RPATH.encode("ascii"):
                already = True
        off += cmdsize

    if patched or already:
        return True

    # No TaleStars load command: add our own in the header padding if there is room.
    first_section = None
    off = base + 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        if cmd == 0x19 and cmdsize >= 72:  # LC_SEGMENT_64
            segname = bytes(data[off + 8:off + 24]).split(b"\x00", 1)[0]
            fileoff = struct.unpack_from("<Q", data, off + 40)[0]
            if segname == b"__TEXT" and fileoff == 0:
                nsects = struct.unpack_from("<I", data, off + 64)[0]
                sect_off = off + 72
                if nsects > 0:
                    first_section = struct.unpack_from("<I", data, sect_off + 48)[0]
                break
        off += cmdsize
    if first_section is None:
        raise SystemExit("could not locate first section for load-command padding")

    name = TARGET_RPATH.encode("ascii") + b"\x00"
    cmdsize = align8(24 + len(name))
    if end + cmdsize > base + first_section:
        raise SystemExit("no room in Mach-O header to add LC_LOAD_DYLIB")
    cmd_off = end
    data[cmd_off:cmd_off + cmdsize] = b"\x00" * cmdsize
    struct.pack_into("<IIIIII", data, cmd_off, LC_LOAD_DYLIB, cmdsize, 24, 2, 0x00010000, 0x00010000)
    data[cmd_off + 24:cmd_off + 24 + len(name)] = name
    struct.pack_into("<II", data, base + 16, ncmds + 1, sizeofcmds + cmdsize)
    return True


def patch_binary(path: pathlib.Path) -> str:
    data = bytearray(path.read_bytes())
    if len(data) < 32:
        raise SystemExit(f"{path} is too small to be Mach-O")
    magic = struct.unpack_from(">I", data, 0)[0]
    if magic in (FAT_MAGIC, FAT_MAGIC_64):
        nfat = struct.unpack_from(">I", data, 4)[0]
        if magic == FAT_MAGIC:
            entries = [struct.unpack_from(">iiIII", data, 8 + i * 20) for i in range(nfat)]
        else:
            entries = [struct.unpack_from(">iiQQII", data, 8 + i * 32) for i in range(nfat)]
        hits = 0
        for _cputype, _cpusub, off, _size, _align in [(e[0], e[1], e[2], e[3], e[4]) for e in entries]:
            if patch_thin(data, off):
                hits += 1
        if not hits:
            raise SystemExit("no arm64 slice patched")
    else:
        if not patch_thin(data, 0):
            raise SystemExit("failed to patch Mach-O")
    path.write_bytes(data)
    return TARGET_RPATH


def remove_path(p: pathlib.Path) -> bool:
    if p.is_symlink() or p.is_file():
        p.unlink()
        return True
    if p.is_dir():
        shutil.rmtree(p)
        return True
    return False


def install_framework(app: pathlib.Path, gadget: pathlib.Path, agent: pathlib.Path, version: str) -> pathlib.Path:
    fw_dir = app / "Frameworks" / "LMS.framework"
    remove_path(fw_dir)
    fw_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(gadget, fw_dir / "LMS")
    os.chmod(fw_dir / "LMS", 0o755)

    plist = dict(FRAMEWORK_PLIST)
    plist["CFBundleShortVersionString"] = version
    with open(fw_dir / "Info.plist", "wb") as f:
        plistlib.dump(plist, f, fmt=plistlib.FMT_XML)

    resources = fw_dir / "Resources"
    resources.mkdir(exist_ok=True)
    agent_bytes = agent.read_bytes()
    (resources / "agent.js").write_bytes(agent_bytes)
    (fw_dir / "agent.js").write_bytes(agent_bytes)
    import json
    cfg = json.dumps(GADGET_CONFIG, indent=2) + "\n"
    (resources / "config.json").write_text(cfg, encoding="utf-8")
    (fw_dir / "LMS.config").write_text(cfg, encoding="utf-8")
    return fw_dir


def clean_tale_artifacts(app: pathlib.Path) -> list[str]:
    removed = []
    candidates = [
        app / "Frameworks" / "Tale.framework",
        app / "res" / "tale",
        app / "Tale.framework",
    ]
    for p in candidates:
        if remove_path(p):
            removed.append(str(p.relative_to(app)))
    # Remove any nested framework whose executable is named Tale.dylib.
    fw_root = app / "Frameworks"
    if fw_root.is_dir():
        for fw in fw_root.glob("*.framework"):
            if fw.name == "LMS.framework":
                continue
            if (fw / "Tale.dylib").exists() or fw.name.lower().startswith("tale"):
                if remove_path(fw):
                    removed.append(str(fw.relative_to(app)))
    return removed


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True, help="extracted Payload/*.app directory")
    ap.add_argument("--gadget", required=True, help="Frida gadget arm64/universal dylib")
    ap.add_argument("--agent", required=True, help="bundled agent.js")
    ap.add_argument("--version", default="0.3.0")
    args = ap.parse_args()

    app = pathlib.Path(args.app)
    gadget = pathlib.Path(args.gadget)
    agent = pathlib.Path(args.agent)
    if not app.is_dir():
        raise SystemExit(f"app dir not found: {app}")
    if not gadget.is_file():
        raise SystemExit(f"gadget not found: {gadget}")
    if not agent.is_file():
        raise SystemExit(f"agent bundle not found: {agent}")

    with open(app / "Info.plist", "rb") as f:
        info = plistlib.load(f)
    exe_name = info.get("CFBundleExecutable", "laser")
    exe = app / exe_name
    if not exe.is_file():
        raise SystemExit(f"executable not found: {exe}")

    removed = clean_tale_artifacts(app)
    install_framework(app, gadget, agent, args.version)
    target = patch_binary(exe)
    print("removed:", ", ".join(removed) if removed else "(none)")
    print("codedir:", target)
    print("executable:", exe.name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
