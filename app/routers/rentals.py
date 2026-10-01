# app/routers/rentals.py
"""Rental endpoints: the live feed, paged rental lists, per-rental detail and
per-bike rental history."""
import logging
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.config import settings
from app.models import Bike, Customer, Rental, RentalTrack
from app.services.api_shared import (
    broadcast_event,
    cache_get as _cache_get,
    cache_set as _cache_set,
    serialize_rental as _serialize_rental,
)
from app.services.legacy_syncer import LegacyFleetSyncer
from app.services.legacy_syncer import (
    LegacyConfig,
    request_with_auth_retry,
)

logger = logging.getLogger("joco.rentals")

router = APIRouter(tags=["Rentals"])


def _extract_total(body):
    """Pull the aggregate count out of legacy's `{total: N}` response."""
    if not isinstance(body, dict):
        return None
    for key in ("total", "totalElements", "totalCount", "count", "totalRecords"):
        value = body.get(key)
        if isinstance(value, int):
            return value
    page = body.get("page")
    if isinstance(page, dict):
        for key in ("totalElements", "total", "totalCount"):
            value = page.get(key)
            if isinstance(value, int):
                return value
    return _extract_total(body.get("data"))


@router.get("/api/v1/legacy/counts", status_code=status.HTTP_200_OK, tags=["Legacy"])
async def get_legacy_counts(refresh: bool = False, db: AsyncSession = Depends(get_db)):
    """Authoritative aggregate counts from legacy — one cheap call each.

    The mirror stays the fast default; `refresh=true` reconciles it against
    legacy (read-only GET `/dashboard/*/count`) and returns both so drift is
    visible."""
    cache_key = "legacy-counts"
    if not refresh:
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached

    mirror_bikes = int((await db.execute(select(func.count()).select_from(Bike))).scalar() or 0)
    mirror_active = int((
        await db.execute(
            select(func.count()).select_from(Rental).where(Rental.status == "ACTIVE")
        )
    ).scalar() or 0)
    mirror_customers = int((await db.execute(select(func.count()).select_from(Customer))).scalar() or 0)

    async def _legacy_count(path, params):
        try:
            resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}{path}", params=params)
            if resp.status_code == 200:
                return _extract_total(resp.json())
        except Exception as e:
            logger.warning(f"legacy count {path} failed: {e}")
        return None

    legacy_bikes = await _legacy_count("/dashboard/vehicles/count", {"branchId": 1})
    legacy_active = await _legacy_count(
        "/dashboard/rentals/count", {"branchId": 1, "status": "ACTIVE"}
    )
    legacy_customers = await _legacy_count("/dashboard/customers/count", None)

    def _pair(legacy, mirror):
        return {
            "legacy": legacy,
            "mirror": mirror,
            "value": legacy if legacy is not None else mirror,
            "drift": (mirror - legacy) if legacy is not None else None,
            "source": "legacy" if legacy is not None else "mirror",
        }

    threshold = max(1, int(getattr(settings, "RENTAL_RECONCILE_DRIFT_THRESHOLD", 25)))
    auto_reconciled = False
    active_pair = _pair(legacy_active, mirror_active)

    # Auto-reconcile: if the mirror has drifted past the threshold, fix it now
    # (close stale ACTIVE rentals + flag the affected bikes out-of-sync) instead
    # of only reporting the drift.
    if (
        refresh
        and active_pair["drift"] is not None
        and abs(active_pair["drift"]) >= threshold
    ):
        try:
            result = await LegacyFleetSyncer.reconcile_active_rentals(db)
            auto_reconciled = True
            mirror_active = int((
                await db.execute(
                    select(func.count()).select_from(Rental).where(Rental.status == "ACTIVE")
                )
            ).scalar() or 0)
            active_pair = _pair(legacy_active, mirror_active)
            active_pair["reconciled"] = result
        except Exception as e:
            logger.warning(f"auto-reconcile failed: {e}")

    return _cache_set(cache_key, {
        "vehicles": _pair(legacy_bikes, mirror_bikes),
        "active_rentals": active_pair,
        "customers": _pair(legacy_customers, mirror_customers),
        "auto_reconcile_threshold": threshold,
        "auto_reconciled": auto_reconciled,
        "generated_at": datetime.utcnow().isoformat(),
    })


@router.get("/api/v1/rentals/active", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_active_rentals(db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Rental).where(Rental.status == "ACTIVE").order_by(desc(Rental.started_at))
    )
    return [_serialize_rental(r) for r in result.scalars().all()]


@router.get("/api/v1/rentals/feed", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_rentals_feed(
    limit: int = 50, status: Optional[str] = None, db: AsyncSession = Depends(get_db)
):
    """The latest rentals as they happen: ACTIVE first, then newest starts.

    `status` filters server-side to one legacy lifecycle state (ACTIVE,
    COMPLETED, RESERVED, RESERVATION_EXPIRED, RESERVATION_CANCELLED, FAILED,
    CANCELLED). The response always carries a `status_counts` breakdown so the
    cockpit can show every state."""
    limit = min(max(limit, 1), 2000)
    status = status.upper() if status and status.upper() != "ALL" else None
    cache_key = f"rentals-feed:{limit}:{status or 'all'}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    stmt = select(Rental)
    if status:
        stmt = stmt.where(Rental.status == status).order_by(desc(Rental.started_at)).limit(limit)
    else:
        stmt = stmt.order_by(desc(Rental.status == "ACTIVE"), desc(Rental.started_at)).limit(limit)
    rentals = (await db.execute(stmt)).scalars().all()

    bike_ids = {r.bike_id for r in rentals if r.bike_id}
    cust_ids = {r.customer_id for r in rentals if r.customer_id}
    bikes = {}
    if bike_ids:
        bikes = {
            b.id: b for b in
            (await db.execute(select(Bike).where(Bike.id.in_(list(bike_ids))))).scalars().all()
        }
    customers = {}
    if cust_ids:
        customers = {
            c.id: c for c in
            (await db.execute(select(Customer).where(Customer.id.in_(list(cust_ids))))).scalars().all()
        }

    counts_rows = (await db.execute(
        select(Rental.status, func.count()).group_by(Rental.status)
    )).all()
    status_counts = {(s or "UNKNOWN"): int(c) for s, c in counts_rows}
    true_active = status_counts.get("ACTIVE", 0)

    now = datetime.utcnow()
    items = []
    for r in rentals:
        item = _serialize_rental(r)
        b = bikes.get(r.bike_id)
        c = customers.get(r.customer_id)
        item["bike_name"] = b.name if b else None
        item["customer_name"] = " ".join(
            x for x in [(c.first_name if c else None), (c.last_name if c else None)] if x
        ) or None
        item["customer_email"] = c.email if c else None
        if r.status == "ACTIVE":
            item["duration_minutes_live"] = (
                int((now - r.started_at).total_seconds() // 60) if r.started_at else None
            )
        else:
            item["duration_minutes_live"] = r.duration_minutes
        items.append(item)

    return _cache_set(cache_key, {
        "active_count": true_active,
        "page_active_count": sum(1 for r in rentals if r.status == "ACTIVE"),
        "status_counts": status_counts,
        "status_filter": status or "ALL",
        "generated_at": now.isoformat(),
        "items": items,
    })


@router.get("/api/v1/rentals", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def list_rentals(
    status_filter: Optional[str] = None,
    bike_id: Optional[int] = None,
    customer_id: Optional[int] = None,
    limit: int = 100,
    offset: int = 0,
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Rental)
        .order_by(desc(Rental.started_at))
        .limit(min(limit, 500))
        .offset(offset)
    )
    if status_filter:
        stmt = stmt.where(Rental.status == status_filter.upper())
    if bike_id:
        stmt = stmt.where(Rental.bike_id == bike_id)
    if customer_id:
        stmt = stmt.where(Rental.customer_id == customer_id)

    result = await db.execute(stmt)
    return [_serialize_rental(r) for r in result.scalars().all()]


@router.get("/api/v1/rentals/{rental_id}", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_rental(rental_id: int, db: AsyncSession = Depends(get_db)):
    rental = await db.get(Rental, rental_id)
    if not rental:
        raise HTTPException(status_code=404, detail="Rental not found")
    data = _serialize_rental(rental)
    track = await db.get(RentalTrack, rental_id)
    data["polyline"] = track.polyline if track else None
    return data


@router.get("/api/v1/vehicles/{bike_id}/rentals", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_vehicle_rentals(
    bike_id: int,
    limit: int = 50,
    offset: int = 0,
    refresh: bool = True,
    db: AsyncSession = Depends(get_db),
):
    limit = min(limit, 200)

    if refresh:
        try:
            await LegacyFleetSyncer.sync_vehicle_rentals(
                db, bike_id, max_pages=10, resume=False, broadcast_callback=broadcast_event
            )
        except Exception:
            pass

    async def local_count():
        return (
            await db.execute(
                select(func.count()).select_from(Rental).where(Rental.bike_id == bike_id)
            )
        ).scalar() or 0

    count = await local_count()
    needed = offset + limit
    attempts = 0
    while count < needed and attempts < 3:
        try:
            res = await LegacyFleetSyncer.sync_vehicle_rentals(
                db, bike_id, max_pages=5, resume=True, broadcast_callback=broadcast_event
            )
        except Exception:
            break
        if res.get("done") or res.get("exhausted") or res.get("synced", 0) == 0:
            break
        count = await local_count()
        attempts += 1

    result = await db.execute(
        select(Rental)
        .where(Rental.bike_id == bike_id)
        .order_by(desc(Rental.started_at))
        .limit(limit)
        .offset(offset)
    )
    rentals = result.scalars().all()

    cust_ids = {r.customer_id for r in rentals if r.customer_id}
    customers = {}
    if cust_ids:
        rows = (await db.execute(select(Customer).where(Customer.id.in_(cust_ids)))).scalars().all()
        customers = {c.id: c for c in rows}

    out = []
    for r in rentals:
        c = customers.get(r.customer_id)
        name = " ".join(
            x for x in [
                (c.first_name if c else None),
                (c.last_name if c else None),
            ] if x
        ) or None
        item = _serialize_rental(r)
        item["customer_name"] = name
        item["customer_email"] = c.email if c else None
        out.append(item)

    return {
        "bike_id": bike_id,
        "total_local": count,
        "limit": limit,
        "offset": offset,
        "has_more": len(out) == limit,
        "items": out,
    }
