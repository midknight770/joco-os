#!/usr/bin/env python3
"""Build a compact, anonymized, state-only demo snapshot of the JOCO OS mirror.

Reads the live database READ-ONLY, copies it, drops the append-only history
(`fleet_events`, `rental_tracks`, closed rentals), anonymizes customer names and
emails (everything else is kept verbatim), then VACUUMs and gzips the result.

    venv/bin/python scripts/export_demo.py
    venv/bin/python scripts/export_demo.py --source joco_fleet.db --out demo/joco_demo.db
"""
import argparse
import gzip
import os
import random
import shutil
import sqlite3
import sys

FIRST_NAMES = [
    "Alex", "Sam", "Jordan", "Taylor", "Morgan", "Casey", "Riley", "Jamie",
    "Avery", "Quinn", "Cameron", "Drew", "Hayden", "Reese", "Skyler", "Emerson",
    "Rowan", "Sawyer", "Parker", "Charlie", "Amari", "Kai", "Noor", "Priya",
    "Diego", "Mateo", "Lucas", "Maya", "Layla", "Omar", "Yara", "Ivan",
    "Nina", "Theo", "Zara", "Leo", "Mila", "Hugo", "Iris", "Elena",
]

LAST_NAMES = [
    "Rivera", "Bennett", "Hayes", "Nguyen", "Okafor", "Silva", "Rossi",
    "Kowalski", "Haddad", "Costa", "Novak", "Dubois", "Weber", "Moreau",
    "Fischer", "Andersson", "Petrov", "Yamamoto", "Kim", "Patel", "Osei",
    "Mensah", "Diallo", "Traore", "Ferrari", "Marino", "Bauer", "Lindqvist",
    "Santos", "Reyes", "Flores", "Cruz", "Ortiz", "Mehta", "Chowdhury",
    "Ivanov", "Sokolov", "Larsen", "Bianchi", "Cohen",
]


def parse_args():
    ap = argparse.ArgumentParser(description="Export an anonymized, state-only demo snapshot.")
    ap.add_argument("--source", default="joco_fleet.db", help="live database (read-only)")
    ap.add_argument("--out", default="demo/joco_demo.db", help="output path (will be gzipped)")
    ap.add_argument("--keep-raw", action="store_true", help="keep the uncompressed .db next to the .gz")
    return ap.parse_args()


def copy_database(source: str, out: str) -> None:
    src = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    try:
        try:
            src.execute("VACUUM INTO ?", (out,))
        except sqlite3.OperationalError:
            dst = sqlite3.connect(out)
            src.backup(dst)
            dst.close()
    finally:
        src.close()


def anonymize(con: sqlite3.Connection) -> None:
    rng = random.Random(20261001)
    for (cid,) in con.execute("select id from customers").fetchall():
        con.execute(
            "update customers set first_name=?, last_name=?, email=? where id=?",
            (rng.choice(FIRST_NAMES), rng.choice(LAST_NAMES), f"rider.{cid}@example.com", cid),
        )
    con.execute(
        "update trip_report_rows "
        "set customer_email = 'rider.' || coalesce(rental_id, id) || '@example.com'"
    )


def prune(con: sqlite3.Connection) -> None:
    con.execute("PRAGMA foreign_keys=OFF")
    con.executescript(
        """
        DELETE FROM fleet_events;
        DELETE FROM rental_tracks;
        DELETE FROM rentals WHERE status NOT IN ('ACTIVE', 'RESERVED');
        DELETE FROM sync_state;
        """
    )


def summarize(con: sqlite3.Connection, out: str) -> None:
    size = os.path.getsize(out)
    print(f"demo snapshot: {out}  ({size / 1e6:.1f} MB uncompressed)")
    tables = [
        r[0] for r in con.execute(
            "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name"
        )
    ]
    for t in tables:
        n = con.execute(f"select count(*) from '{t}'").fetchone()[0]
        if n:
            print(f"  {t:<24}{n:>10,}")


def main() -> int:
    args = parse_args()
    if not os.path.exists(args.source):
        sys.exit(f"source database not found: {args.source}")

    out = args.out
    gz = out + ".gz"
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    for path in (out, gz):
        if os.path.exists(path):
            os.remove(path)

    print(f"copying {args.source} -> {out} (consistent snapshot)…")
    copy_database(args.source, out)

    con = sqlite3.connect(out)
    try:
        prune(con)
        anonymize(con)
        con.commit()
        con.execute("VACUUM")
        con.commit()
        summarize(con, out)
    finally:
        con.close()

    with open(out, "rb") as fi, gzip.open(gz, "wb", compresslevel=9) as fo:
        shutil.copyfileobj(fi, fo, length=1 << 20)
    if not args.keep_raw:
        os.remove(out)
    print(f"compressed: {gz}  ({os.path.getsize(gz) / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
