"""Canonical operator entrypoint for JOCO OS maintenance tasks.

Examples:
    venv/bin/python scripts/joco.py sync full
    venv/bin/python scripts/joco.py sync incremental
    venv/bin/python scripts/joco.py vacuum
    venv/bin/python scripts/joco.py audit
    venv/bin/python scripts/joco.py selfcheck
    venv/bin/python scripts/joco.py init-db
"""
import argparse
import asyncio
import os
import sqlite3
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)


def _db_path() -> str:
    from app.config import settings

    url = str(settings.DATABASE_URL)
    if url.startswith("sqlite"):
        return os.path.join(ROOT, url.rsplit("/", 1)[-1])
    return os.path.join(ROOT, "joco_fleet.db")


async def cmd_sync(mode: str) -> None:
    from app.database import AsyncSessionLocal, init_db
    from app.services.legacy_syncer import LegacyFleetSyncer, token_manager

    await init_db()
    await token_manager.login()
    async with AsyncSessionLocal() as db:
        if mode == "full":
            result = await LegacyFleetSyncer.full_sync(db)
        else:
            result = await LegacyFleetSyncer.incremental_sync(db)
    print(f"sync {mode} complete: {result}")


def cmd_vacuum() -> None:
    db = _db_path()
    before = os.path.getsize(db) / 1e6
    print(f"DB before: {before:.0f} MB")
    print("This locks the DB and needs roughly 2x free disk. Stop the server first.")
    con = sqlite3.connect(db, timeout=300)
    try:
        con.execute("PRAGMA auto_vacuum=INCREMENTAL")
        started = time.time()
        con.execute("VACUUM")
        con.commit()
        print(f"VACUUM done in {time.time() - started:.0f}s")
    finally:
        con.close()
    print(f"DB after: {os.path.getsize(db) / 1e6:.0f} MB")


def cmd_audit() -> None:
    db = _db_path()
    if not os.path.exists(db):
        sys.exit(f"Database not found at {db}")
    con = sqlite3.connect(db)
    con.row_factory = sqlite3.Row
    cur = con.cursor()

    def count(table: str):
        try:
            return cur.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        except sqlite3.OperationalError:
            return "(missing)"

    def scalar(sql: str):
        row = cur.execute(sql).fetchone()
        return row[0] if row and row[0] is not None else 0

    print(f"DB: {db} ({os.path.getsize(db) / 1e6:.0f} MB)")
    for table in ("bikes", "stations", "station_ports", "rentals", "fleet_events", "customers"):
        print(f"  {table:<16} {count(table)}")
    print(f"  {'rentable':<16} {scalar('SELECT COUNT(*) FROM bikes WHERE is_available = 1')}")
    print(f"  {'low_battery':<16} {scalar('SELECT COUNT(*) FROM bikes WHERE battery_pct < 20')}")
    con.close()


async def cmd_selfcheck() -> None:
    from app.services.legacy_syncer import LegacyConfig, request_with_auth_retry

    resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/stations", params={"index": 0})
    print(f"legacy GET /stations -> {resp.status_code}")
    if resp.status_code < 400:
        data = resp.json().get("data") or []
        print(f"  {len(data)} stations on the first page")
    sys.exit(0 if resp.status_code < 400 else 1)


async def cmd_init_db() -> None:
    from app.database import init_db

    await init_db()
    print("schema ready")


def main() -> None:
    parser = argparse.ArgumentParser(prog="joco", description="JOCO OS operator tasks")
    sub = parser.add_subparsers(dest="command", required=True)

    p_sync = sub.add_parser("sync", help="run the legacy syncer against the local mirror")
    p_sync.add_argument("mode", choices=["full", "incremental"], nargs="?", default="incremental")

    sub.add_parser("vacuum", help="reclaim SQLite space (stop the server first)")
    sub.add_parser("audit", help="print mirror table counts")
    sub.add_parser("selfcheck", help="probe the legacy API with a read-only GET")
    sub.add_parser("init-db", help="create tables from the models")

    args = parser.parse_args()
    if args.command == "sync":
        asyncio.run(cmd_sync(args.mode))
    elif args.command == "vacuum":
        cmd_vacuum()
    elif args.command == "audit":
        cmd_audit()
    elif args.command == "selfcheck":
        asyncio.run(cmd_selfcheck())
    elif args.command == "init-db":
        asyncio.run(cmd_init_db())


if __name__ == "__main__":
    main()
