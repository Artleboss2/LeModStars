#!/usr/bin/env python3
"""Verify a packaged LeModStars IPA has our runtime and no TaleStars artifacts."""
import argparse
import plistlib
import re
import struct
import sys
import zipfile

TARGET_RPATH = b"@rpath/LMS.framework/LMS\x00"
LC_LOAD_DYLIB = 0x0C
LC_LOAD_WEAK_DYLIB = 0x80000018
LC_REEXPORT_DYLIB = 0x8000001F
LC_LAZY_LOAD_DYLIB = 0x20
LC_LOAD_UPWARD_DYLIB = 0x80000023
DYLIB_CMDS = {LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB, LC_REEXPORT_DYLIB, LC_LAZY_LOAD_DYLIB, LC_LOAD_UPWARD_DYLIB}
TALE_PATH_RE = re.compile(r"(^|/)(Tale\.framework|tale|tale_fonts|tale121)(/|$)", re.I)
TALE_NEEDLE = b"Tale.framework/Tale.dylib"


def check_thin(data: bytes, base: int):
    magic, _cpu, _sub, _ft, ncmds, sizeofcmds, _flags, _res = struct.unpack_from("<IIIIIIII", data, base)
    if magic != 0xFEEDFACF:
        raise ValueError(f"not thin arm64 Mach-O at {base:#x}")
    off = base + 32
    end = off + sizeofcmds
    names = []
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        if cmd in DYLIB_CMDS:
            noff = struct.unpack_from("<I", data, off + 8)[0]
            room = (off + cmdsize) - (off + noff)
            names.append(data[off + noff:off + noff + room].split(b"\x00", 1)[0])
        off += cmdsize
    if end > len(data):
        raise ValueError("sizeofcmds extends past end of file")
    return names


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("ipa")
    args = ap.parse_args()
    errors = []
    with zipfile.ZipFile(args.ipa) as z:
        names = z.namelist()
        for n in names:
            if TALE_PATH_RE.search(n):
                errors.append(f"TaleStars path left in IPA: {n}")
        apps = sorted({n.split("/")[1] for n in names if n.startswith("Payload/") and n.count("/") >= 2 and n.endswith(".app/Info.plist")})
        if not apps:
            apps = sorted({n.split("/")[1] for n in names if n.startswith("Payload/") and len(n.split("/")) == 2 and n.endswith(".app")})
        if len(apps) != 1:
            print(f"expected 1 app under Payload/, found {apps}")
            return 1
        app = f"Payload/{apps[0]}"
        try:
            info = plistlib.loads(z.read(f"{app}/Info.plist"))
        except KeyError:
            print(f"missing {app}/Info.plist")
            return 1
        if info.get("CFBundleIdentifier") != "com.supercell.laser":
            errors.append(f"CFBundleIdentifier mismatch: {info.get('CFBundleIdentifier')!r} (must stay official client so it connects to Brawl Stars servers)")
        exe = info.get("CFBundleExecutable", "laser")
        try:
            binary = z.read(f"{app}/{exe}")
        except KeyError:
            print(f"missing executable {app}/{exe}")
            return 1
        for marker in (b"talemods.com", b"TaleStars", b"TALBC001"):
            if marker in binary:
                errors.append(f"main executable still contains TaleStars marker: {marker!r}")
        magic = struct.unpack_from(">I", binary, 0)[0]
        if magic in (0xCAFEBABE, 0xCAFEBABF):
            nfat = struct.unpack_from(">I", binary, 4)[0]
            entries = []
            for i in range(nfat):
                if magic == 0xCAFEBABE:
                    cputype, _sub, off, _size, _align = struct.unpack_from(">iiIII", binary, 8 + i * 20)
                else:
                    cputype, _sub, off, _size, _align = struct.unpack_from(">iiQQII", binary, 8 + i * 32)
                if cputype == 0x0100000C:
                    entries.append(off)
        else:
            entries = [0]
        if not entries:
            errors.append("no arm64 slice in main executable")
        found_lms = False
        for off in entries:
            try:
                dylibs = check_thin(binary, off)
            except Exception as e:
                errors.append(str(e))
                continue
            for d in dylibs:
                if TALE_NEEDLE in d:
                    errors.append(f"main executable still links TaleStars: {d!r}")
                if d == TARGET_RPATH:
                    found_lms = True
        if not found_lms:
            errors.append("main executable does not load @rpath/LMS.framework/LMS")

        fw = f"{app}/Frameworks/LMS.framework"
        required = [f"{fw}/LMS", f"{fw}/Info.plist", f"{fw}/Resources/config.json", f"{fw}/Resources/agent.js"]
        for r in required:
            if r not in names:
                errors.append(f"missing {r}")

        # Ensure no stray TaleStars framework directories remain.
        fw_dirs = sorted({n.split("/")[3] for n in names if n.startswith(f"{app}/Frameworks/") and n.count("/") > 4 and n.split("/")[4] == ""})
        for d in fw_dirs:
            if d.lower().startswith("tale"):
                errors.append(f"TaleStars framework directory remains: {d}")

    if errors:
        for e in errors:
            print("FAIL:", e)
        return 1
    print(f"OK: {args.ipa} ({apps[0]}, exe={exe}, LMS runtime present, no TaleStars path)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
