#!/usr/bin/env python3
"""Bundle mod/touch.js + mod/combat.js + mod/world.js + mod/core.js + mod/agent.js into one Frida script."""
import argparse
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CJS_GUARD = 'if (typeof module !== "undefined" && module.exports)'
ORDER = ["touch.js", "combat.js", "world.js", "core.js", "agent.js"]


def strip_cjs_exports(text: str) -> str:
    idx = text.find(CJS_GUARD)
    if idx >= 0:
        text = text[:idx]
    return text.rstrip() + "\n"


def build(root: pathlib.Path, out: pathlib.Path) -> pathlib.Path:
    parts = []
    for name in ORDER:
        src = root / "mod" / name
        if not src.is_file():
            raise SystemExit(f"missing module: {src}")
        parts.append(f"// ---- {name} ----\n" + strip_cjs_exports(src.read_text(encoding="utf-8")))
    banner = (
        "// LeModStars runtime bundle (generated; edit mod/*.js sources).\n"
        "// Client-side assist only: synthesized touches, read-only memory reads.\n"
        "// No network calls, no login, no telemetry.\n"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(banner + "\n".join(parts), encoding="utf-8", newline="\n")
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(ROOT))
    ap.add_argument("--out", default=str(ROOT / "build" / "agent.js"))
    args = ap.parse_args()
    out = build(pathlib.Path(args.root), pathlib.Path(args.out))
    print(f"built {out} ({out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
