"""Benchmark: sequential vs bounded-concurrent legacy fetches.

Read-only GETs only (no DB writes, no legacy writes). Times the same set of
/vehicles/{id} calls both ways to show the wall-clock win from overlapping
network I/O — the pattern the detail sweeps now use.

    venv/bin/python scripts/bench_fetch.py [count] [concurrency]
"""
import asyncio
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from dotenv import load_dotenv

load_dotenv(os.path.join(ROOT, ".env"))

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.models import Bike
from app.services.legacy_syncer import LegacyFleetSyncer, token_manager


async def main():
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    concurrency = int(sys.argv[2]) if len(sys.argv) > 2 else 6

    async with AsyncSessionLocal() as db:
        ids = (await db.execute(select(Bike.id).order_by(Bike.id).limit(count))).scalars().all()
    if not ids:
        print("No bikes in the mirror — nothing to benchmark.")
        return

    if not await token_manager.login():
        print("Legacy login failed — check .env credentials.")
        return

    t0 = time.perf_counter()
    for bid in ids:
        await LegacyFleetSyncer.fetch_vehicle_detail_payload(bid)
    seq = time.perf_counter() - t0

    t0 = time.perf_counter()
    await LegacyFleetSyncer._gather_bounded(
        ids, LegacyFleetSyncer.fetch_vehicle_detail_payload, concurrency
    )
    con = time.perf_counter() - t0

    speedup = (seq / con) if con else 0.0
    print(f"vehicles={len(ids)}  concurrency={concurrency}")
    print(f"  sequential : {seq:6.2f}s  ({seq / len(ids) * 1000:5.0f} ms/call)")
    print(f"  concurrent : {con:6.2f}s  ({con / len(ids) * 1000:5.0f} ms/call)")
    print(f"  speedup    : {speedup:.1f}x")


if __name__ == "__main__":
    asyncio.run(main())
