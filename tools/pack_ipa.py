#!/usr/bin/env python3
"""Minimal cross-platform IPA unpack/pack helper (preserves zip entry modes)."""
import argparse
import os
import pathlib
import stat
import sys
import zipfile


def unpack(ipa: pathlib.Path, dest: pathlib.Path):
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(ipa) as z:
        for info in z.infolist():
            target = dest / info.filename
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            mode = (info.external_attr >> 16) & 0xFFFF
            if stat.S_ISLNK(mode):
                link = z.read(info).decode("utf-8")
                if target.exists() or target.is_symlink():
                    target.unlink()
                os.symlink(link, target)
                continue
            with z.open(info) as src, open(target, "wb") as dst:
                while True:
                    chunk = src.read(1024 * 1024)
                    if not chunk:
                        break
                    dst.write(chunk)
            if mode & 0o111:
                try:
                    os.chmod(target, 0o755)
                except OSError:
                    pass


def pack(src: pathlib.Path, ipa: pathlib.Path):
    ipa.parent.mkdir(parents=True, exist_ok=True)
    tmp = ipa.with_suffix(ipa.suffix + ".tmp")
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as z:
        for dirpath, dirnames, filenames in os.walk(src):
            dirnames.sort()
            filenames.sort()
            rel_dir = pathlib.Path(dirpath).relative_to(src)
            parts = rel_dir.parts
            if parts:
                zi = zipfile.ZipInfo("/".join(parts) + "/")
                zi.external_attr = (0o40755 << 16)
                z.writestr(zi, b"")
            for fn in filenames:
                full = pathlib.Path(dirpath) / fn
                rel = "/".join(parts + (fn,))
                if full.is_symlink():
                    zi = zipfile.ZipInfo(rel)
                    zi.external_attr = (stat.S_IFLNK | 0o777) << 16
                    z.writestr(zi, os.readlink(full))
                    continue
                mode = 0o755 if os.access(full, os.X_OK) else 0o644
                zi = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.external_attr = (stat.S_IFREG | mode) << 16
                with open(full, "rb") as f, z.open(zi, "w", force_zip64=True) as dst:
                    while True:
                        chunk = f.read(1024 * 1024)
                        if not chunk:
                            break
                        dst.write(chunk)
    os.replace(tmp, ipa)


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    u = sub.add_parser("unpack")
    u.add_argument("ipa")
    u.add_argument("dest")
    p = sub.add_parser("pack")
    p.add_argument("src")
    p.add_argument("ipa")
    args = ap.parse_args()
    if args.cmd == "unpack":
        unpack(pathlib.Path(args.ipa), pathlib.Path(args.dest))
    else:
        pack(pathlib.Path(args.src), pathlib.Path(args.ipa))
    return 0


if __name__ == "__main__":
    sys.exit(main())
