# app/routers/ops.py
"""Supervisor analytics derived from the local mirror.

- Battery-depletion ETA (range + live speed)
- Per-bike reliability trends (week-over-week command failures)
- Fleet economics (utilisation, accounts receivable + overage revenue)
- Prometheus-style /metrics

Everything reads the mirror; legacy is never touched.
"""
import json
import logging
import time
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends
from fastapi.responses import PlainTextResponse
from sqlalchemy import case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Bike, Customer, FleetEvent, Rental, SyncState
from app.services.legacy_syncer import LegacyConfig, request_with_auth_retry

logger = logging.getLogger("joco.ops")

router = APIRouter(prefix="/api/v1/ops", tags=["Ops Analytics"])
metrics_router = APIRouter(tags=["Ops"])

_CACHE = {}
_TTL_SECONDS = 30.0
_STARTED_AT = time.time()

FAILURE_EVENTS = (
    "UNLOCK_DEVICE_UNREACHABLE",
    "LOCK_DEVICE_UNREACHABLE",
    "UNLOCK_FAILED",
    "LOCK_ATTEMPT_FAILED",
    "LOCK_FAILED",
    "UNDOCK_ATTEMPT_FAILED",
    "VEHICLE_COMMAND_FAILED",
)
COMMAND_EVENTS = FAILURE_EVENTS + (
    "UNLOCK_SUCCESS",
    "LOCK_SUCCESS",
    "UNDOCK_SUCCESS",
    "DOCK_COMPLETE",
    "VEHICLE_COMMAND_SUCCESS",
)
RETIRED_STATES = {"RETIRED", "DEFLEETED", "UNREPAIRABLE"}
FALLBACK_SPEED_KMH = 15.0
MOVING_SPEED_MIN_KMH = 3.0
SANE_DISTANCE_MIN_M = 1
SANE_DISTANCE_MAX_M = 50000


def _cache_get(key):
    hit = _CACHE.get(key)
    if hit is not None and (time.time() - hit[0]) < _TTL_SECONDS:
        return hit[1]
    return None


def _cache_set(key, value):
    _CACHE[key] = (time.time(), value)
    return value


def estimate_eta_minutes(range_km, speed_kmh):
    """Minutes of ride left, and whether the bike is actually moving.

    Parked bikes fall back to a typical city e-bike average so the estimate
    stays meaningful; callers surface `moving` so the UI can label it."""
    if range_km is None:
        return None, False
    speed = float(speed_kmh or 0.0)
    moving = speed >= MOVING_SPEED_MIN_KMH
    effective = speed if moving else FALLBACK_SPEED_KMH
    return int(round(float(range_km) / effective * 60)), moving


@router.get("/battery-eta")
async def battery_eta(db: AsyncSession = Depends(get_db)):
    """Estimated ride time left per bike from mirrored range + current speed.

    Parked bikes return range only: an ETA is meaningless unless the bike is
    actually moving, so `eta_min` is null and `moving` is false."""
    cached = _cache_get("battery-eta")
    if cached is not None:
        return cached
    bikes = (await db.execute(select(Bike))).scalars().all()
    rows = []
    for b in bikes:
        if b.battery_pct is None:
            continue
        speed = float(b.speed_kmh or 0.0)
        eta_min, moving = estimate_eta_minutes(b.estimated_range_km, speed)
        rows.append({
            "bike_id": b.id,
            "name": b.name,
            "battery_pct": b.battery_pct,
            "range_km": round(float(b.estimated_range_km), 1) if b.estimated_range_km else None,
            "speed_kmh": round(speed, 1),
            "moving": moving,
            "eta_min": eta_min,
            "is_in_rental": bool(b.is_in_rental),
            "is_online": bool(b.is_online),
            "service_state_code": b.service_state_code,
        })
    rows.sort(key=lambda r: (r["eta_min"] if r["eta_min"] is not None else 10 ** 9))
    return _cache_set("battery-eta", {"count": len(rows), "items": rows[:200]})


@router.get("/bike-trends/{bike_id}")
async def bike_trends(bike_id: int, weeks: int = 4, db: AsyncSession = Depends(get_db)):
    """Week-over-week reliability: command volume vs failures (unreachable
    locks/unlocks and failed commands), straight from the event stream."""
    weeks = min(max(weeks, 2), 12)
    cached = _cache_get(f"bike-trends:{bike_id}:{weeks}")
    if cached is not None:
        return cached
    now = datetime.utcnow()
    start = now - timedelta(weeks=weeks)
    rows = (await db.execute(
        select(FleetEvent.event_type, FleetEvent.source_timestamp)
        .where(FleetEvent.entity_id == str(bike_id))
        .where(FleetEvent.source_timestamp >= start)
        .where(FleetEvent.event_type.in_(COMMAND_EVENTS))
    )).all()
    series = [
        {"week_start": (now - timedelta(weeks=weeks - i)).isoformat(), "commands": 0, "failures": 0}
        for i in range(weeks)
    ]
    for et, ts in rows:
        if ts is None:
            continue
        idx = int((ts - start).total_seconds() // (7 * 86400))
        if idx < 0 or idx >= weeks:
            continue
        series[idx]["commands"] += 1
        if et in FAILURE_EVENTS:
            series[idx]["failures"] += 1
    for s in series:
        s["fail_rate"] = round(s["failures"] / s["commands"], 3) if s["commands"] else 0.0

    trend = "stable"
    if len(series) >= 2:
        prev, cur = series[-2]["failures"], series[-1]["failures"]
        if cur > prev * 1.5 and cur >= 3:
            trend = "worsening"
        elif prev > cur * 1.5 and prev >= 3:
            trend = "improving"
    return _cache_set(
        f"bike-trends:{bike_id}:{weeks}",
        {"bike_id": bike_id, "weeks": weeks, "trend": trend, "series": series},
    )


@router.get("/economics")
async def economics(days: int = 30, db: AsyncSession = Depends(get_db)):
    """Utilisation economics from the rentals mirror.

    The mirror has no price/amount fields, so value is expressed as
    utilisation (rental minutes vs available time) and distance, not revenue."""
    days = min(max(days, 1), 120)
    cached = _cache_get(f"economics:{days}")
    if cached is not None:
        return cached
    since = datetime.utcnow() - timedelta(days=days)
    rows = (await db.execute(
                select(
                    Rental.bike_id,
                    func.count(Rental.id),
                    func.coalesce(func.sum(Rental.duration_minutes), 0),
                    func.coalesce(
                        func.sum(
                            case(
                                (Rental.distance_meters.between(SANE_DISTANCE_MIN_M, SANE_DISTANCE_MAX_M), Rental.distance_meters),
                                else_=0,
                            )
                        ),
                        0,
                    ),
                    func.max(Rental.started_at),
                )
        .where(Rental.started_at >= since)
        .where(Rental.bike_id.isnot(None))
        .group_by(Rental.bike_id)
    )).all()
    per_bike = {
        r[0]: {"rentals": r[1], "minutes": int(r[2] or 0), "meters": int(r[3] or 0), "last_at": r[4]}
        for r in rows
    }
    bikes = (await db.execute(select(Bike))).scalars().all()
    window_min = days * 24 * 60
    items = []
    for b in bikes:
        if (b.service_state_code or "").upper() in RETIRED_STATES:
            continue
        d = per_bike.get(b.id, {"rentals": 0, "minutes": 0, "meters": 0, "last_at": None})
        items.append({
            "bike_id": b.id,
            "name": b.name,
            "service_state_code": b.service_state_code,
            "rentals": d["rentals"],
            "minutes": d["minutes"],
            "distance_km": round(d["meters"] / 1000.0, 1),
            "utilisation_pct": round(d["minutes"] / window_min * 100, 2) if window_min else 0.0,
            "last_rental_at": d["last_at"].isoformat() if d["last_at"] else None,
        })
    items.sort(key=lambda r: r["utilisation_pct"])
    total_minutes = sum(i["minutes"] for i in items)
    summary = {
        "days": days,
        "bikes": len(items),
        "total_rentals": sum(i["rentals"] for i in items),
        "total_rental_minutes": total_minutes,
        "total_distance_km": round(sum(i["distance_km"] for i in items), 1),
        "avg_utilisation_pct": round(total_minutes / (len(items) * window_min) * 100, 2)
        if items and window_min else 0.0,
        "idle_bikes": sum(1 for i in items if i["rentals"] == 0),
    }

    # ---- Financials: accounts receivable (debt) + overage revenue ----
    debtors, total_outstanding = (await db.execute(
        select(
            func.count(Customer.id),
            func.coalesce(func.sum(Customer.outstanding_debt), 0.0),
        ).where(Customer.outstanding_debt > 0)
    )).first()
    debtors = int(debtors or 0)
    total_outstanding = float(total_outstanding or 0.0)
    top_debt = (await db.execute(
        select(Customer.id, Customer.first_name, Customer.last_name, Customer.outstanding_debt)
        .where(Customer.outstanding_debt > 0)
        .order_by(desc(Customer.outstanding_debt))
        .limit(15)
    )).all()
    mirror_customers = int((await db.execute(select(func.count(Customer.id)))).scalar() or 0)
    legacy_customers = None
    try:
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/dashboard/customers/count")
        if resp.status_code == 200:
            legacy_customers = (resp.json() or {}).get("total")
    except Exception as e:
        logger.warning(f"legacy customer count failed: {e}")

    debt = {
        "total_outstanding": round(total_outstanding, 2),
        "debtors": debtors,
        "avg_debt": round(total_outstanding / debtors, 2) if debtors else 0.0,
        "customers_mirror": mirror_customers,
        "customers_legacy": legacy_customers,
        "coverage_pct": round(mirror_customers / legacy_customers * 100, 2) if legacy_customers else None,
        "top": [
            {
                "customer_id": cid,
                "name": " ".join(x for x in [first, last] if x) or f"Customer #{cid}",
                "debt": round(float(amount or 0.0), 2),
            }
            for cid, first, last, amount in top_debt
        ],
    }

    week_rows = (await db.execute(
        select(Rental.started_at, Rental.overage_total)
        .where(Rental.started_at >= since)
        .where(Rental.overage_total.isnot(None))
    )).all()

    def _weekkey(dt):
        iso = dt.isocalendar()
        return f"{iso[0]}-W{iso[1]:02d}"

    over_weekly: dict = {}
    for started_at, overage in week_rows:
        if overage is None or started_at is None:
            continue
        key = _weekkey(started_at)
        over_weekly[key] = over_weekly.get(key, 0.0) + float(overage)

    # Subscription revenue: the pass CATALOG gives the price per pass type in a
    # single legacy call (the rental list/customer feeds omit pricing). Revenue =
    # distinct pass purchases x catalog base price, attributed to the earliest
    # rental of each purchase. basePrice is pre-tax/pre-discount, so it is an
    # ESTIMATE. A bounded background job (sync_rental_pass_prices) refines
    # purchases to exact, post-tax ``totalPaid``; we use exact where present and
    # fall back to the catalog estimate otherwise.
    catalog: dict = {}
    try:
        resp = await request_with_auth_retry(
            "GET",
            f"{LegacyConfig.BASE}/dashboard/passes",
            params={"size": 100, "branchId": 1, "skipCount": "true"},
        )
        if resp.status_code == 200:
            for p in (resp.json().get("data") or []):
                if p.get("name"):
                    catalog[p["name"]] = float(p.get("basePrice") or 0)
            if catalog:
                row = await db.get(SyncState, "pass_catalog_cache")
                if not row:
                    row = SyncState(key="pass_catalog_cache")
                    db.add(row)
                row.value = json.dumps(catalog)
                await db.commit()
    except Exception as e:
        logger.warning(f"pass catalog fetch failed: {e}")

    # Offline resilience (e.g. demo mode): fall back to the last known catalog.
    if not catalog:
        row = await db.get(SyncState, "pass_catalog_cache")
        if row and row.value:
            try:
                cached = json.loads(row.value)
                if isinstance(cached, dict):
                    catalog = {k: float(v) for k, v in cached.items()}
            except Exception:
                catalog = {}

    purchase_rows = (await db.execute(
        select(Rental.purchase_id, Rental.pass_name, Rental.started_at, Rental.pass_total_paid)
        .where(Rental.started_at >= since)
        .where(Rental.purchase_id.isnot(None))
    )).all()
    purchases: dict = {}
    for pid, pname, started_at, paid in purchase_rows:
        if started_at is None:
            continue
        cur = purchases.get(pid)
        if cur is None:
            purchases[pid] = {"at": started_at, "name": pname, "paid": paid}
        else:
            if started_at < cur["at"]:
                cur["at"] = started_at
                cur["name"] = pname
            if paid is not None and cur["paid"] is None:
                cur["paid"] = paid
    sub_weekly: dict = {}
    priced_purchases = 0
    exact_purchases = 0
    for p in purchases.values():
        paid = p["paid"]
        if paid is not None:
            price = float(paid)
            exact_purchases += 1
            priced_purchases += 1
        elif p["name"] in catalog:
            price = catalog[p["name"]]
            priced_purchases += 1
        else:
            continue
        key = _weekkey(p["at"])
        sub_weekly[key] = sub_weekly.get(key, 0.0) + price

    weeks = sorted(set(sub_weekly) | set(over_weekly))
    revenue_weekly = [
        {
            "week": k,
            "subscription": round(sub_weekly.get(k, 0.0), 2),
            "overage": round(over_weekly.get(k, 0.0), 2),
            "total": round(sub_weekly.get(k, 0.0) + over_weekly.get(k, 0.0), 2),
        }
        for k in weeks
    ]
    subscription_total = round(sum(sub_weekly.values()), 2)
    overage_total = round(sum(over_weekly.values()), 2)
    purchases_total = int((await db.execute(
        select(func.count(func.distinct(Rental.purchase_id)))
        .where(Rental.started_at >= since)
        .where(Rental.purchase_id.isnot(None))
    )).scalar() or 0)
    revenue = {
        "subscription_total": subscription_total,
        "overage_total": overage_total,
        "total": round(subscription_total + overage_total, 2),
        "purchases_priced": priced_purchases,
        "purchases_exact": exact_purchases,
        "purchases_total": purchases_total,
        "catalog_passes": len(catalog),
        "weekly": revenue_weekly,
        "best_week": max(revenue_weekly, key=lambda w: w["total"], default=None),
        "source": "subscription = distinct pass purchases (exact post-tax totalPaid where backfilled, else pass-catalog base price ex-tax); overage = per-rental extra charges",
    }

    return _cache_set(
        f"economics:{days}",
        {
            "summary": summary,
            "debt": debt,
            "revenue": revenue,
            "worst": items[:25],
            "best": items[-25:][::-1],
        },
    )


@metrics_router.get("/metrics", response_class=PlainTextResponse)
async def metrics(db: AsyncSession = Depends(get_db)):
    """Prometheus-style metrics: fleet composition, rentals, sync freshness."""
    cached = _cache_get("metrics")
    if cached is not None:
        return cached
    lines = [
        "# HELP joco_uptime_seconds Process uptime.",
        "# TYPE joco_uptime_seconds gauge",
        f"joco_uptime_seconds {round(time.time() - _STARTED_AT, 1)}",
    ]
    state_rows = (await db.execute(
        select(Bike.service_state_code, func.count(Bike.id)).group_by(Bike.service_state_code)
    )).all()
    lines.append("# HELP joco_bikes_total Bikes by service state.")
    lines.append("# TYPE joco_bikes_total gauge")
    for state, n in state_rows:
        lines.append(f'joco_bikes_total{{state="{state or "UNKNOWN"}"}} {n}')
    active = (
        await db.execute(select(func.count()).select_from(Rental).where(Rental.status == "ACTIVE"))
    ).scalar() or 0
    lines.append("# TYPE joco_active_rentals gauge")
    lines.append(f"joco_active_rentals {active}")
    total_bikes = (
        await db.execute(select(func.count()).select_from(Bike))
    ).scalar() or 0
    with_iot = (
        await db.execute(
            select(func.count()).select_from(Bike).where(Bike.iot_battery_pct.isnot(None))
        )
    ).scalar() or 0
    ratio = round(with_iot / total_bikes, 4) if total_bikes else 0.0
    lines.append("# HELP joco_iot_battery_coverage_ratio Share of bikes with iotBatteryPct.")
    lines.append("# TYPE joco_iot_battery_coverage_ratio gauge")
    lines.append(f"joco_iot_battery_coverage_ratio {ratio}")
    lines.append("# TYPE joco_iot_battery_missing gauge")
    lines.append(f"joco_iot_battery_missing {max(0, total_bikes - with_iot)}")
    stale_cutoff = datetime.utcnow() - timedelta(minutes=30)
    undocked_stale = (
        await db.execute(
            select(func.count())
            .select_from(Bike)
            .where(or_(Bike.dock_status.is_(None), ~Bike.dock_status.in_(("DOCKED", "DOCKED_UNASSIGNED"))))
            .where(or_(Bike.last_online.is_(None), Bike.last_online < stale_cutoff))
        )
    ).scalar() or 0
    lines.append("# HELP joco_undocked_stale_positions Undocked bikes with no position in 30m.")
    lines.append("# TYPE joco_undocked_stale_positions gauge")
    lines.append(f"joco_undocked_stale_positions {undocked_stale}")
    wm = await db.get(SyncState, "event_stream_watermark")
    if wm is not None and wm.value:
        try:
            age = (datetime.utcnow() - datetime.fromisoformat(wm.value)).total_seconds()
            lines.append("# TYPE joco_event_stream_lag_seconds gauge")
            lines.append(f"joco_event_stream_lag_seconds {round(max(0.0, age), 1)}")
        except Exception:
            pass
    payload = "\n".join(lines) + "\n"
    _CACHE["metrics"] = (time.time(), payload)
    return payload
