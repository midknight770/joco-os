# app/routers/insights.py
"""Derived insight layer endpoints (Pillars 1-5): believed states, SLA,
station forecasts, fleet health and replay. Extracted from app.main to keep it
small; behaviour is unchanged."""
import json
import logging
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import desc, func, select, or_, cast, String
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Bike, BikeInsight, FlagSla, FleetEvent, StationForecast
from app.services.insights import (
    refresh_insights,
    FLAG_SLA_MINUTES,
    FORECAST_HOURS,
    STOCKOUT_THRESHOLD,
)

logger = logging.getLogger("joco.insights.api")

router = APIRouter(tags=["Insights"])


BELIEVED_STATES = [
    "FLAGGED_COLLECT", "FLAGGED_INSPECT", "FLAGGED_SERVICE_ON_SITE",
    "ADMIN_DOCKED", "IN_TRANSIT", "RENTABLE", "DOCKED_UNRENTABLE",
    "LOST_SUSPECT", "ABANDONED_SUSPECT", "IDLE_UNDOCKED", "OFFLINE", "IDLE",
]


@router.get("/api/v1/insights/bikes", status_code=status.HTTP_200_OK, tags=["Insights"])
async def get_bike_insights(
    state: Optional[str] = None,
    anomalies_only: bool = False,
    min_confidence: float = 0.0,
    search: Optional[str] = None,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
):
    """Pillar 1/4 — believed state, confidence, health and anomalies per bike."""
    limit = min(max(limit, 1), 500)
    stmt = select(BikeInsight)
    if state and state.upper() != "ALL":
        stmt = stmt.where(BikeInsight.believed_state == state.upper())
    if min_confidence > 0:
        stmt = stmt.where(BikeInsight.confidence >= min_confidence)
    if search and search.strip():
        like = f"%{search.strip()}%"
        stmt = stmt.where(or_(BikeInsight.bike_name.ilike(like), cast(BikeInsight.bike_id, String).ilike(like)))
    rows = (await db.execute(stmt.order_by(desc(BikeInsight.anomaly_score), BikeInsight.bike_name).limit(limit))).scalars().all()
    if anomalies_only:
        rows = [r for r in rows if json.loads(r.anomalies or "[]")]

    dist_rows = (await db.execute(
        select(BikeInsight.believed_state, func.count(BikeInsight.bike_id))
        .group_by(BikeInsight.believed_state)
    )).all()
    distribution = {s: n for s, n in dist_rows}
    changed = (await db.execute(
        select(func.count(BikeInsight.bike_id))
        .where(BikeInsight.prev_state.isnot(None), BikeInsight.prev_state != BikeInsight.believed_state)
    )).scalar() or 0

    return {
        "distribution": distribution,
        "changed_since_last": changed,
        "total": sum(distribution.values()),
        "items": [
            {
                "bike_id": r.bike_id,
                "bike_name": r.bike_name,
                "believed_state": r.believed_state,
                "confidence": r.confidence,
                "health_score": r.health_score,
                "anomaly_score": r.anomaly_score,
                "signals": json.loads(r.signals or "[]"),
                "anomalies": json.loads(r.anomalies or "[]"),
                "flag_type": r.flag_type,
                "is_in_rental": bool(r.is_in_rental),
                "battery_pct": r.battery_pct,
                "is_online": bool(r.is_online),
                "service_state_code": r.service_state_code,
                "station_id": r.station_id,
                "coordinates": {"lat": r.last_lat, "lng": r.last_lng} if r.last_lat is not None else None,
                "address": r.address,
                "prev_state": r.prev_state,
                "state_changed_at": r.state_changed_at.isoformat() if r.state_changed_at else None,
            }
            for r in rows
        ],
    }


@router.get("/api/v1/insights/bikes/{bike_id}", status_code=status.HTTP_200_OK, tags=["Insights"])
async def get_bike_insight(bike_id: int, db: AsyncSession = Depends(get_db)):
    r = await db.get(BikeInsight, bike_id)
    if not r:
        raise HTTPException(status_code=404, detail="No insight for this bike yet")
    return {
        "bike_id": r.bike_id,
        "bike_name": r.bike_name,
        "believed_state": r.believed_state,
        "confidence": r.confidence,
        "health_score": r.health_score,
        "anomaly_score": r.anomaly_score,
        "signals": json.loads(r.signals or "[]"),
        "anomalies": json.loads(r.anomalies or "[]"),
        "evidence": json.loads(r.evidence or "[]"),
        "flag_type": r.flag_type,
        "prev_state": r.prev_state,
        "state_changed_at": r.state_changed_at.isoformat() if r.state_changed_at else None,
        "computed_at": r.computed_at.isoformat() if r.computed_at else None,
    }


@router.get("/api/v1/insights/fleet", status_code=status.HTTP_200_OK, tags=["Insights"])
async def get_fleet_insights(db: AsyncSession = Depends(get_db)):
    """Pillar 4 — fleet anomaly feed + telemetry-stream health."""
    now = datetime.utcnow()
    dist_rows = (await db.execute(
        select(BikeInsight.believed_state, func.count(BikeInsight.bike_id))
        .group_by(BikeInsight.believed_state)
    )).all()
    distribution = {s: n for s, n in dist_rows}

    anomaly_counts = defaultdict(int)
    top = []
    for r in (await db.execute(
        select(BikeInsight).where(BikeInsight.anomaly_score > 0)
        .order_by(desc(BikeInsight.anomaly_score)).limit(30)
    )).scalars().all():
        for a in json.loads(r.anomalies or "[]"):
            anomaly_counts[a] += 1
        top.append({
            "bike_id": r.bike_id, "bike_name": r.bike_name,
            "believed_state": r.believed_state, "health_score": r.health_score,
            "anomaly_score": r.anomaly_score, "anomalies": json.loads(r.anomalies or "[]"),
            "station_id": r.station_id,
        })

    # telemetry-stream health: last 24h volume vs the 7-day daily mean
    daily = (await db.execute(
        select(func.date(FleetEvent.source_timestamp).label("d"), func.count(FleetEvent.id))
        .where(FleetEvent.source_timestamp >= now - timedelta(days=7))
        .group_by("d")
    )).all()
    volumes = {str(d): n for d, n in daily}
    last24 = (await db.execute(
        select(func.count(FleetEvent.id)).where(FleetEvent.source_timestamp >= now - timedelta(hours=24))
    )).scalar() or 0
    prior = [v for d, v in volumes.items() if d < now.date().isoformat()]
    baseline = (sum(prior) / len(prior)) if prior else 0
    ratio = round(last24 / baseline, 2) if baseline else None

    return {
        "distribution": distribution,
        "total": sum(distribution.values()),
        "anomaly_counts": dict(sorted(anomaly_counts.items(), key=lambda kv: -kv[1])),
        "top_anomalies": top,
        "stream_health": {
            "last_24h_events": last24,
            "daily_baseline": int(baseline),
            "ratio": ratio,
            "status": "OK" if (ratio is None or ratio >= 0.5) else "DROPOUT_SUSPECT",
            "daily_volumes": volumes,
        },
    }


@router.get("/api/v1/insights/sla", status_code=status.HTTP_200_OK, tags=["Insights"])
async def get_flag_sla(
    breached_only: bool = False,
    limit: int = 200,
    db: AsyncSession = Depends(get_db),
):
    """Pillar 2 — aging/SLA for every open support flag."""
    limit = min(max(limit, 1), 500)
    stmt = select(FlagSla)
    if breached_only:
        stmt = stmt.where(FlagSla.breached.is_(True))
    rows = (await db.execute(
        stmt.order_by(desc(FlagSla.critical), desc(FlagSla.age_minutes)).limit(limit)
    )).scalars().all()
    all_rows = (await db.execute(select(FlagSla))).scalars().all()
    return {
        "summary": {
            "open": len(all_rows),
            "breached": sum(1 for r in all_rows if r.breached),
            "critical": sum(1 for r in all_rows if r.critical),
            "untouched": sum(1 for r in all_rows if r.action_count == 0),
            "sla_minutes": FLAG_SLA_MINUTES,
        },
        "items": [
            {
                "bike_id": r.bike_id,
                "bike_name": r.bike_name,
                "flag_type": r.flag_type,
                "opened_at": r.opened_at.isoformat() if r.opened_at else None,
                "age_minutes": r.age_minutes,
                "age_hours": round((r.age_minutes or 0) / 60.0, 1),
                "sla_minutes": r.sla_minutes,
                "breached": bool(r.breached),
                "critical": bool(r.critical),
                "action_count": r.action_count,
                "service_state_code": r.service_state_code,
                "station_id": r.station_id,
            }
            for r in rows
        ],
    }


@router.get("/api/v1/insights/stations/forecast", status_code=status.HTTP_200_OK, tags=["Insights"])
async def get_station_forecasts(
    alerts_only: bool = False,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
):
    """Pillar 3 — demand curve + projected stockout/overcapacity per station."""
    limit = min(max(limit, 1), 200)
    rows = (await db.execute(select(StationForecast))).scalars().all()
    alerts = [r for r in rows if r.stockout_at or r.overcapacity_at]
    rows.sort(key=lambda r: (r.stockout_at is None, r.stockout_at or datetime.max))
    selected = alerts if alerts_only else rows[:limit]
    return {
        "summary": {
            "stations": len(rows),
            "stockout_alerts": sum(1 for r in rows if r.stockout_at),
            "overcapacity_alerts": sum(1 for r in rows if r.overcapacity_at),
            "horizon_hours": FORECAST_HOURS,
            "stockout_threshold": STOCKOUT_THRESHOLD,
        },
        "items": [
            {
                "station_id": r.station_id,
                "name": r.name,
                "total_docks": r.total_docks,
                "occupied_now": r.occupied_now,
                "rentable_now": r.rentable_now,
                "stockout_at": r.stockout_at.isoformat() if r.stockout_at else None,
                "overcapacity_at": r.overcapacity_at.isoformat() if r.overcapacity_at else None,
                "already_low": bool(r.already_low),
                "confidence": r.confidence,
                "history_rentals": r.history_rentals,
                "forecast": json.loads(r.forecast or "[]"),
                "computed_at": r.computed_at.isoformat() if r.computed_at else None,
            }
            for r in selected
        ],
    }


@router.post("/api/v1/insights/refresh", status_code=status.HTTP_200_OK, tags=["Insights"])
async def refresh_insights_now(forecasts: bool = True, db: AsyncSession = Depends(get_db)):
    """Recompute the derived layer on demand."""
    return await refresh_insights(db, forecasts=forecasts)


@router.get("/api/v1/replay", status_code=status.HTTP_200_OK, tags=["Insights"])
async def replay_entity(
    entity_type: str = "bike",
    entity_id: str = "",
    hours: int = 24,
    limit: int = 500,
    db: AsyncSession = Depends(get_db),
):
    """Pillar 5 — session replay: chronological event timeline for a bike or
    station over a window, with positions, for scrub-style review.

    Accepts either the numeric id or the bike code / station id, because
    operators type the code they see on the bike."""
    hours = min(max(hours, 1), 24 * 14)
    limit = min(max(limit, 1), 1000)
    since = datetime.utcnow() - timedelta(hours=hours)

    entity_id = (entity_id or "").strip()
    resolved_from = None
    if entity_type == "bike" and entity_id and not entity_id.isdigit():
        bike = (await db.execute(
            select(Bike).where(func.upper(Bike.name) == entity_id.upper()).limit(1)
        )).scalar_one_or_none()
        if bike is None:
            return {
                "entity_type": entity_type,
                "entity_id": entity_id,
                "resolved": False,
                "events": 0,
                "positions": 0,
                "timeline": [],
            }
        resolved_from = entity_id
        entity_id = str(bike.id)

    stmt = select(FleetEvent).where(FleetEvent.source_timestamp >= since)
    if entity_type == "bike":
        stmt = stmt.where(FleetEvent.entity_id == str(entity_id))
    else:
        stmt = stmt.where(FleetEvent.payload.like(f'%"stationId": {entity_id},%'))
    events = (await db.execute(stmt.order_by(FleetEvent.source_timestamp.desc()).limit(limit))).scalars().all()

    timeline = []
    for ev in events:
        try:
            payload = json.loads(ev.payload) if ev.payload else {}
        except Exception:
            payload = {}
        pos = payload.get("pos") or {}
        timeline.append({
            "id": ev.id,
            "event_type": ev.event_type,
            "message": payload.get("message"),
            "station_id": payload.get("stationId"),
            "rental_id": payload.get("rentalId"),
            "customer_id": payload.get("customerId"),
            "lat": pos.get("lat"),
            "lng": pos.get("lon") or pos.get("lng"),
            "timestamp": ev.source_timestamp.isoformat() if ev.source_timestamp else None,
        })
    positions = [{"lat": t["lat"], "lng": t["lng"], "at": t["timestamp"]} for t in timeline if t["lat"] is not None]
    return {
        "entity_type": entity_type,
        "entity_id": entity_id,
        "resolved": True,
        "resolved_from": resolved_from,
        "hours": hours,
        "events": len(timeline),
        "positions": len(positions),
        "timeline": timeline,
    }


