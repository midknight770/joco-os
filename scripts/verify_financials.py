"""Read-only accuracy check: mirror financials vs the legacy source of truth.

Compares the local mirror's customer `outstanding_debt` and rental
`overage_total` against what legacy reports right now. Legacy is only ever
read (GET). Run with the backend stopped or running; it opens its own session.

    venv/bin/python scripts/verify_financials.py [n]
"""
import asyncio
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from dotenv import load_dotenv

load_dotenv(os.path.join(ROOT, ".env"))

from sqlalchemy import desc, select

from app.database import AsyncSessionLocal
from app.models import Customer, Rental
from app.services.legacy_syncer import LegacyConfig, request_with_auth_retry, token_manager


def _unwrap(body):
    if isinstance(body, dict) and "data" in body:
        return body["data"]
    return body


async def check_customers(n):
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(Customer.id, Customer.outstanding_debt)
            .where(Customer.outstanding_debt > 0)
            .order_by(desc(Customer.outstanding_debt))
            .limit(n)
        )).all()
    print(f"\n== CUSTOMER DEBT (top {len(rows)}) ==")
    mismatch = missing = 0
    for cid, local in rows:
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/dashboard/customers/{cid}")
        legacy = None
        if resp.status_code == 200:
            data = _unwrap(resp.json())
            if isinstance(data, dict):
                legacy = data.get("outstandingDebt")
        if legacy is None:
            missing += 1
            print(f"  #{cid:<8} local=${local} legacy=<none status={resp.status_code}>")
            continue
        ok = abs(float(legacy) - float(local or 0)) < 0.01
        if not ok:
            mismatch += 1
        print(f"  #{cid:<8} local=${local} legacy=${legacy} {'OK' if ok else 'MISMATCH'}")
    print(f"  -> mismatches={mismatch} missing={missing} of {len(rows)}")


async def check_rentals(n):
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(Rental.id, Rental.bike_id, Rental.overage_total)
            .where(Rental.overage_total.isnot(None))
            .order_by(desc(Rental.overage_total))
            .limit(n)
        )).all()
    print(f"\n== RENTAL OVERAGE (top {len(rows)}) ==")
    if not rows:
        print("  (no rentals with overage_total in the mirror)")
        return
    mismatch = missing = 0
    for rid, bike_id, local in rows:
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/dashboard/rentals/{rid}")
        legacy = None
        if resp.status_code == 200:
            data = _unwrap(resp.json())
            if isinstance(data, dict):
                overage = data.get("overagePurchases") or []
                legacy = round(sum(float(p.get("totalPaid") or 0) for p in overage), 2) if overage else 0.0
        if legacy is None:
            missing += 1
            print(f"  rental {rid:<8} local=${local} legacy=<none status={resp.status_code}>")
            continue
        ok = abs(float(legacy) - float(local or 0)) < 0.01
        if not ok:
            mismatch += 1
        print(f"  rental {rid:<8} bike #{bike_id} local=${local} legacy=${legacy} {'OK' if ok else 'MISMATCH'}")
    print(f"  -> mismatches={mismatch} missing={missing} of {len(rows)}")


async def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 8
    if not await token_manager.login():
        print("legacy login failed")
        return
    await check_customers(n)
    await check_rentals(n)


if __name__ == "__main__":
    asyncio.run(main())
