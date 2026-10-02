#!/usr/bin/env python3
"""Extract the bundled demo snapshot into a working database.

    venv/bin/python scripts/seed_demo.py                       # -> demo/joco_demo.db
    venv/bin/python scripts/seed_demo.py --dest joco_fleet.db --force
"""
import argparse
import gzip
import os
import shutil
import sys


def main() -> int:
    ap = argparse.ArgumentParser(description="Extract the JOCO OS demo snapshot.")
    ap.add_argument("--snapshot", default="demo/joco_demo.db.gz")
    ap.add_argument("--dest", default="demo/joco_demo.db")
    ap.add_argument("--force", action="store_true", help="overwrite an existing destination")
    args = ap.parse_args()

    if not os.path.exists(args.snapshot):
        sys.exit(f"missing snapshot: {args.snapshot}")
    if os.path.exists(args.dest) and not args.force:
        sys.exit(f"{args.dest} already exists — pass --force to overwrite")

    os.makedirs(os.path.dirname(args.dest) or ".", exist_ok=True)
    with gzip.open(args.snapshot, "rb") as fi, open(args.dest, "wb") as fo:
        shutil.copyfileobj(fi, fo, length=1 << 20)

    print(f"wrote {args.dest} ({os.path.getsize(args.dest) / 1e6:.1f} MB) from {args.snapshot}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
