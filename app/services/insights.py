# app/services/insights.py
"""Derived insight layer — the "race strategy" computes on top of the mirror.

Pillars:
  1. Bike State Estimator  — believed state + confidence + evidence per bike
  2. SLA & accountability   — aging / breach per open support flag
  3. Station forecasting    — demand curve + projected stockout/overcapacity
  4. Anomaly & health       — per-bike telemetry health score + anomalies
  5. Replay                 — timeline queries over fleet_events (endpoint-side)

Everything derives from the local mirror (legacy stays read-only). Snapshot
tables are rebuilt on a schedule and read by endpoints, so the hot path is a
cheap SELECT instead of a full recompute.
"""
import json
import logging
import math
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Dict, List, Optional

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Bike, BikeInsight, FlagSla, FleetEvent, MaintenanceTicket, Rental, Station,
    StationForecast, StationPort, TripReportRow,
)
from app.constants import (
    ATTENTION_SERVICE_STATES,
    DockStatus,
    RENTABLE_DOCK_STATES,
)

logger = logging.getLogger("joco.insights")

FLAG_STATES = set(ATTENTION_SERVICE_STATES)
# Pillar 2 — SLA windows per flag type (minutes).
FLAG_SLA_MINUTES = {
    "COLLECT": 24 * 60,
    "SERVICE_ON_SITE": 48 * 60,
    "INSPECT": 72 * 60,
    "ADMIN_DOCK": 96 * 60,
}
CRITICAL_MULTIPLIER = 2  # breached for > 2x SLA => critical
FORECAST_HOURS = 12
STOCKOUT_THRESHOLD = 2       # projected rentable at/below this => stockout
HISTORY_DAYS = 28
GPS_STALE_HOURS = 6
OFFLINE_LOST_HOURS = 24
ABANDONED_STATIONARY_HOURS = 12


def _age_minutes(ts: Optional[datetime], now: datetime) -> Optional[int]:
    if ts is None:
        return None
    return max(0, int((now - ts).total_seconds() // 60))


def _age_hours(ts, now):
    m = _age_minutes(ts, now)
    return None if m is None else round(m / 60.0, 1)


async def compute_bike_insights(db: AsyncSession) -> Dict:
    """Pillar 1 + 4: believed state with confidence/evidence, health & anomalies."""
    now = datetime.utcnow()

    bikes = (await db.execute(select(Bike))).scalars().all()
    if not bikes:
        return {"bikes": 0}

    port_rows = (await db.execute(select(StationPort))).scalars().all()
    port_state = {p.id: p.state for p in port_rows}
    occupied_bike_ids = {p.vehicle_id for p in port_rows if p.state == "OCCUPIED" and p.vehicle_id}

    # unlock/lock failures in the last 7 days, per bike (single grouped query)
    since = now - timedelta(days=7)
    fail_rows = (await db.execute(
        select(FleetEvent.entity_id, func.count(FleetEvent.id))
        .where(
            FleetEvent.source_timestamp >= since,
            FleetEvent.event_type.in_(["UNLOCK_FAILED", "LOCK_DEVICE_UNREACHABLE", "UNLOCK_DEVICE_UNREACHABLE"]),
        )
        .group_by(FleetEvent.entity_id)
    )).all()
    failures = {}
    for eid, n in fail_rows:
        try:
            failures[int(eid)] = n
        except (TypeError, ValueError):
            continue

    prev = {r.bike_id: r for r in (await db.execute(select(BikeInsight))).scalars().all()}

    await db.execute(delete(BikeInsight))

    count = 0
    for b in bikes:
        local = (b.service_state_code or "").upper()
        legacy = (b.legacy_service_state_code or "").upper()
        flag = None
        if local in FLAG_STATES:
            flag = local
        elif legacy in FLAG_STATES:
            flag = legacy

        admin_docked = (b.legacy_dock_status or "").upper() == DockStatus.ADMIN_DOCKED.value
        docked = b.dock_status in RENTABLE_DOCK_STATES
        gps_age_h = _age_hours(b.updated_at, now)
        online_age_h = _age_hours(b.last_online, now)
        moved_age_h = _age_hours(b.last_moved_at, now) or _age_hours(b.updated_at, now)
        batt = b.battery_pct or 0
        unlocks = failures.get(b.id, 0)

        evidence = []
        signals = []
        anomalies = []

        if b.has_contradiction:
            signals.append("CONTRADICTION")
            anomalies.append("CONTRADICTION")
        if b.is_locally_pinned:
            signals.append("LOCAL_PIN")
        if admin_docked:
            signals.append("ADMIN_DOCK")

        # dock dispute (Pillar 4)
        if docked and b.port_id:
            pstate = port_state.get(b.port_id)
            if pstate is None:
                anomalies.append("DOCK_DISPUTE_MISSING_PORT")
            elif pstate != "OCCUPIED":
                anomalies.append("DOCK_DISPUTE_VACANT_PORT")
        elif not docked and b.port_id and port_state.get(b.port_id) == "OCCUPIED" and b.id not in occupied_bike_ids:
            anomalies.append("DOCK_DISPUTE_OCCUPIED_PORT")

        if b.is_online is False:
            anomalies.append("IOT_OFFLINE")
        if batt == 0:
            anomalies.append("BATTERY_ZERO")
        if docked and gps_age_h is not None and gps_age_h > 48:
            anomalies.append("TELEMETRY_STALE")
        if unlocks >= 3:
            anomalies.append("UNLOCK_FAILURES")
        if b.has_contradiction:
            pass

        evidence.append({"signal": "service_state", "value": b.service_state_code, "age_hours": gps_age_h})
        evidence.append({"signal": "dock_status", "value": b.dock_status, "port_id": b.port_id})
        evidence.append({"signal": "battery", "value": batt})
        evidence.append({"signal": "iot_online", "value": b.is_online, "age_hours": online_age_h})
        evidence.append({"signal": "position_age_hours", "value": gps_age_h})
        evidence.append({"signal": "last_moved_age_hours", "value": moved_age_h})

        # ---- believed state (priority order) ----
        confidence = 0.5
        if flag == "COLLECT":
            state, confidence = "FLAGGED_COLLECT", 0.95
        elif flag == "INSPECT":
            state, confidence = "FLAGGED_INSPECT", 0.95
        elif flag == "SERVICE_ON_SITE":
            state, confidence = "FLAGGED_SERVICE_ON_SITE", 0.9
        elif admin_docked:
            state, confidence = "ADMIN_DOCKED", 0.9
        elif b.is_in_rental:
            state, confidence = "IN_TRANSIT", 0.9
        elif b.is_available:
            state, confidence = "RENTABLE", 0.9
        elif docked and not b.is_in_rental:
            state, confidence = "DOCKED_UNRENTABLE", 0.8
        elif b.is_online is False and (online_age_h is None or online_age_h > OFFLINE_LOST_HOURS):
            # Only call it LOST with corroborating evidence — a quiet IoT module
            # alone is common and not a lost bike.
            strong = (batt == 0) or (gps_age_h is not None and gps_age_h > OFFLINE_LOST_HOURS)
            state, confidence = ("LOST_SUSPECT", 0.5) if strong else ("OFFLINE", 0.7)
        elif not docked and not b.is_in_rental:
            stationary = moved_age_h is not None and moved_age_h > ABANDONED_STATIONARY_HOURS
            if stationary and batt < 20:
                state, confidence = "ABANDONED_SUSPECT", 0.6
            elif gps_age_h is not None and gps_age_h > OFFLINE_LOST_HOURS:
                state, confidence = "LOST_SUSPECT", 0.55
            else:
                state, confidence = "IDLE_UNDOCKED", 0.6
        elif b.is_online is False:
            state, confidence = "OFFLINE", 0.7
        else:
            state, confidence = "IDLE", 0.5

        # evidence-driven confidence adjustments
        if state in ("LOST_SUSPECT",):
            supporting = 0
            if b.is_online is False:
                supporting += 1
            if batt == 0:
                supporting += 1
            if online_age_h is not None and online_age_h > OFFLINE_LOST_HOURS:
                supporting += 1
            if gps_age_h is not None and gps_age_h > OFFLINE_LOST_HOURS:
                supporting += 1
            confidence = min(0.95, 0.4 + 0.15 * supporting)
        if anomalies:
            confidence = max(0.3, confidence - 0.05 * len(set(anomalies)))

        # health score (Pillar 4): 100 minus weighted anomalies
        penalty = {
            "DOCK_DISPUTE_MISSING_PORT": 25,
            "DOCK_DISPUTE_VACANT_PORT": 20,
            "DOCK_DISPUTE_OCCUPIED_PORT": 15,
            "IOT_OFFLINE": 15,
            "BATTERY_ZERO": 20,
            "TELEMETRY_STALE": 10,
            "UNLOCK_FAILURES": 10,
            "CONTRADICTION": 10,
        }
        health = max(0.0, 100.0 - sum(penalty.get(a, 5) for a in set(anomalies)))
        anomaly_score = round(1.0 - health / 100.0, 3)

        prior = prev.get(b.id)
        changed = prior is not None and prior.believed_state != state
        db.add(BikeInsight(
            bike_id=b.id,
            bike_name=b.name,
            believed_state=state,
            confidence=round(confidence, 3),
            health_score=round(health, 1),
            anomaly_score=anomaly_score,
            signals=json.dumps(sorted(set(signals))),
            anomalies=json.dumps(sorted(set(anomalies))),
            evidence=json.dumps(evidence),
            flag_type=flag,
            is_in_rental=bool(b.is_in_rental),
            battery_pct=b.battery_pct,
            is_online=bool(b.is_online),
            service_state_code=b.service_state_code,
            station_id=b.station_id,
            last_lat=b.last_lat,
            last_lng=b.last_lng,
            address=b.address,
            prev_state=prior.believed_state if prior else None,
            state_changed_at=now if (changed or prior is None) else (prior.state_changed_at if prior else now),
            computed_at=now,
        ))
        count += 1

    await db.commit()
    logger.info(f"🧠 Bike insights: {count} bikes scored")
    return {"bikes": count}


async def compute_flag_sla(db: AsyncSession) -> Dict:
    """Pillar 2: aging, SLA breach and human-action counts for open flags."""
    now = datetime.utcnow()

    bikes = (await db.execute(select(Bike))).scalars().all()
    flag_bikes = []
    for b in bikes:
        local = (b.service_state_code or "").upper()
        legacy = (b.legacy_service_state_code or "").upper()
        flag = None
        if local in FLAG_STATES:
            flag = local
        elif legacy in FLAG_STATES:
            flag = legacy
        if flag is None and (b.legacy_dock_status or "").upper() == DockStatus.ADMIN_DOCKED.value:
            flag = "ADMIN_DOCK"
        if flag:
            flag_bikes.append((b, flag))

    await db.execute(delete(FlagSla))
    if not flag_bikes:
        await db.commit()
        return {"flags": 0}

    ids = [b.id for b, _ in flag_bikes]
    events = (await db.execute(
        select(FleetEvent)
        .where(
            FleetEvent.entity_id.in_([str(i) for i in ids]),
            FleetEvent.event_type == "SERVICE_STATE_UPDATED",
        )
        .order_by(FleetEvent.source_timestamp.desc())
    )).scalars().all()

    opened = {}
    for ev in events:
        try:
            bid = int(ev.entity_id)
        except (TypeError, ValueError):
            continue
        try:
            payload = json.loads(ev.payload) if ev.payload else {}
        except Exception:
            payload = {}
        message = (payload.get("message") or "")
        # "updated service state of ##X##(bike:1) from A to B"
        target = None
        if " to " in message:
            target = message.rsplit(" to ", 1)[-1].strip().upper().replace(" ", "_")
        if target not in FLAG_STATES:
            if "admin-docked" in message.lower():
                target = "ADMIN_DOCK"
            else:
                continue
        key = (bid, target)
        if key not in opened:
            opened[key] = ev.source_timestamp

    # human actions: trip-report annotations + maintenance tickets, per bike
    actions = defaultdict(list)
    for row in (await db.execute(
        select(TripReportRow.bike_id, TripReportRow.report_id)
        .where(TripReportRow.call_outcome.isnot(None))
    )).all():
        actions[row[0]].append(row[1])
    for row in (await db.execute(select(MaintenanceTicket.bike_id))).all():
        actions[row[0]].append(0)

    n = 0
    for b, flag in flag_bikes:
        opened_at = opened.get((b.id, flag))
        if opened_at is None and flag == "ADMIN_DOCK":
            opened_at = b.updated_at
        age_min = _age_minutes(opened_at, now)
        sla = FLAG_SLA_MINUTES.get(flag, 72 * 60)
        breached = age_min is not None and age_min > sla
        critical = age_min is not None and age_min > sla * CRITICAL_MULTIPLIER
        acts = actions.get(b.id, [])
        db.add(FlagSla(
            bike_id=b.id,
            bike_name=b.name,
            flag_type=flag,
            opened_at=opened_at,
            age_minutes=age_min,
            sla_minutes=sla,
            breached=breached,
            critical=critical,
            action_count=len(acts),
            last_action_at=None,
            service_state_code=b.service_state_code,
            station_id=b.station_id,
            computed_at=now,
        ))
        n += 1
    await db.commit()
    logger.info(f"🧠 Flag SLA: {n} open flags scored")
    return {"flags": n}


async def compute_station_forecasts(db: AsyncSession) -> Dict:
    """Pillar 3: hour-of-week demand curves + projected stockout/overcapacity."""
    now = datetime.utcnow()
    since = now - timedelta(days=HISTORY_DAYS)

    stations = (await db.execute(select(Station))).scalars().all()
    if not stations:
        return {"stations": 0}

    # net flow per station per weekday-hour: starts_out vs ends_in
    flow = defaultdict(lambda: {"out": 0, "in": 0, "weeks": set()})
    rows = (await db.execute(
        select(Rental.started_at, Rental.start_station_id, Rental.ended_at, Rental.end_station_id)
        .where(Rental.started_at >= since)
    )).all()
    for started_at, start_sid, ended_at, end_sid in rows:
        if started_at and start_sid:
            key = (start_sid, started_at.weekday(), started_at.hour)
            flow[key]["out"] += 1
            flow[key]["weeks"].add(started_at.isocalendar()[1])
        if ended_at and end_sid:
            key = (end_sid, ended_at.weekday(), ended_at.hour)
            flow[key]["in"] += 1
            flow[key]["weeks"].add(ended_at.isocalendar()[1])

    # current stock per station, port-based (same rule as the station BFF)
    port_rows = (await db.execute(select(StationPort))).scalars().all()
    port_to_station = {p.id: p.station_id for p in port_rows}
    bikes = (await db.execute(select(Bike))).scalars().all()
    rentable_by_station = defaultdict(int)
    for b in bikes:
        if not b.is_available or not b.port_id:
            continue
        sid = port_to_station.get(b.port_id)
        if sid is not None:
            rentable_by_station[sid] += 1

    await db.execute(delete(StationForecast))

    n = 0
    for s in stations:
        occ = sum(1 for p in port_rows if p.station_id == s.id and p.state == "OCCUPIED")
        rent = rentable_by_station.get(s.id, 0)
        total = s.total_docks or 0

        # hour-of-week means
        curve = {}
        history = 0
        for dow in range(7):
            for hour in range(24):
                f = flow.get((s.id, dow, hour))
                if not f:
                    continue
                weeks = max(1, len(f["weeks"]))
                curve[f"{dow}-{hour}"] = {
                    "out": round(f["out"] / weeks, 2),
                    "in": round(f["in"] / weeks, 2),
                }
                history += f["out"] + f["in"]

        # project the next FORECAST_HOURS using the curve
        already_low = bool(total and rent <= STOCKOUT_THRESHOLD)
        projectable = history >= 5 and total > 0
        projected = rent
        forecast = []
        stockout_at = None
        overcapacity_at = None
        cursor = now
        for step in range(FORECAST_HOURS):
            cursor = cursor + timedelta(hours=1)
            key = f"{cursor.weekday()}-{cursor.hour}"
            f = curve.get(key, {"out": 0.0, "in": 0.0})
            projected = projected - f["out"] + f["in"]
            projected = max(0.0, min(float(total or 0), projected))
            forecast.append({
                "at": cursor.isoformat(),
                "hour": cursor.hour,
                "demand_out": f["out"],
                "demand_in": f["in"],
                "projected_rentable": round(projected, 1),
            })
            if projectable and stockout_at is None and not already_low and projected <= STOCKOUT_THRESHOLD:
                stockout_at = cursor
            if projectable and overcapacity_at is None and projected >= total:
                overcapacity_at = cursor

        confidence = round(min(0.95, history / 120.0), 2) if history else 0.2
        db.add(StationForecast(
            station_id=s.id,
            name=s.name,
            total_docks=total,
            occupied_now=occ,
            rentable_now=rent,
            forecast=json.dumps(forecast),
            demand_curve=json.dumps(curve),
            stockout_at=stockout_at,
            overcapacity_at=overcapacity_at,
            already_low=already_low,
            history_rentals=history,
            confidence=confidence,
            computed_at=now,
        ))
        n += 1

    await db.commit()
    logger.info(f"🧠 Station forecasts: {n} stations scored")
    return {"stations": n}


async def refresh_insights(db: AsyncSession, forecasts: bool = True) -> Dict:
    """Rebuild the derived layer (Pillars 1–3)."""
    result = {}
    result["bike_insights"] = await compute_bike_insights(db)
    result["flag_sla"] = await compute_flag_sla(db)
    if forecasts:
        result["station_forecasts"] = await compute_station_forecasts(db)
    return result
