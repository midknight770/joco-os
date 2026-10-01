# app/routers/fleet.py
"""Fleet triage endpoints: misplaced bikes, rentable summary, collect
attribution, the flag queue, trip watch and low-battery events."""
import json
import logging
import re
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.constants import (
    ATTENTION_SERVICE_STATES,
    DockStatus,
    FLAG_LABELS as DOMAIN_FLAG_LABELS,
    LOW_BATTERY_PCT,
    RENTABLE_DOCK_STATES,
    RETRIEVE_SERVICE_STATES,
    ServiceState,
)
from app.models import Bike, FleetEvent, Station, StationPort, TripReportRow
from app.services.api_shared import (
    broadcast_event,
    cache_get as _cache_get,
    cache_set as _cache_set,
    RESPONSE_CACHE as _RESPONSE_CACHE,
)
from app.services.legacy_syncer import LegacyFleetSyncer
from app.services.spatial_engine import SpatialIntelligenceEngine, StationGeofence
from app.services.trip_watch import (
    CALL_OUTCOMES,
    generate_trip_report,
    get_latest_trip_report,
    get_trip_report_history,
)

logger = logging.getLogger("joco.fleet")

router = APIRouter(tags=["Fleet Audit"])


@router.get("/api/v1/fleet/misplaced", status_code=status.HTTP_200_OK, tags=["Spatial"])
async def get_misplaced_bikes(db: AsyncSession = Depends(get_db)):
    """All legacy-admin-docked bikes, mirroring legacy's
    'Dock Status: Admin docked' filter (dock status only). Rows carry
    ``misplaced: true`` for the stationless subset — legacy's separate
    "Misplaced bikes" list — so the UI can toggle between the two."""
    cached = _cache_get("misplaced")
    if cached is not None:
        return cached
    st_res = await db.execute(select(Station))
    stations = st_res.scalars().all()
    geofences = [
        StationGeofence(
            station_id=s.id,
            name=s.name,
            lat=float(s.lat or 40.7580),
            lng=float(s.lng or -73.9855)
        )
        for s in stations
    ]

    b_res = await db.execute(select(Bike))
    bikes = b_res.scalars().all()

    misplaced_list = []
    for b in bikes:
        if (b.legacy_dock_status or "").upper() != DockStatus.ADMIN_DOCKED.value:
            continue
        classification = SpatialIntelligenceEngine.classify_bike_position(
            bike_name=b.name,
            dock_status=b.dock_status,
            lat=float(b.last_lat) if b.last_lat else None,
            lng=float(b.last_lng) if b.last_lng else None,
            stations=geofences
        )
        misplaced_list.append({
            "bike_id": b.id,
            "bike_name": b.name,
            "classification": "MISPLACED" if b.station_id is None else "ADMIN_DOCKED",
            "misplaced": b.station_id is None,
            "dock_status": b.dock_status,
            "legacy_dock_status": b.legacy_dock_status,
            "station_id": b.station_id,
            "address": b.address,
            "battery_pct": b.battery_pct if b.battery_pct is not None else 0,
            "is_online": b.is_online,
            "last_online": b.last_online.isoformat() if b.last_online else None,
            "service_state_code": b.service_state_code,
            "odometer_km": b.odometer_km,
            "lock_state": b.lock_state,
            "coordinates": classification.coordinates,
            "nearest_station_id": classification.nearest_station_id,
            "nearest_station_name": classification.nearest_station_name,
            "distance_to_station_meters": classification.distance_to_station_meters
        })

    misplaced_list.sort(key=lambda m: (not m["misplaced"], m["bike_name"] or ""))
    return _cache_set("misplaced", misplaced_list)


@router.get("/api/v1/fleet/rentable-summary", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_rentable_summary(db: AsyncSession = Depends(get_db)):
    """Reconcile rentable bikes against physical dock occupancy.

    A bike is 'confirmed' only when its own port_id points at a station port
    whose state is OCCUPIED. Rentable bikes that fail that test are reported
    with a reason rather than silently dropped.
    """
    cached = _cache_get("rentable-summary")
    if cached is not None:
        return cached
    rentable_bikes = (
        await db.execute(select(Bike).where(Bike.is_available.is_(True)))
    ).scalars().all()
    ports = (await db.execute(select(StationPort))).scalars().all()
    port_state = {p.id: p.state for p in ports}

    confirmed = 0
    vacant_port = 0
    no_port = 0
    dangling_port = 0
    unconfirmed = []

    for bike in rentable_bikes:
        state = None
        reason = None
        if not bike.port_id:
            no_port += 1
            reason = "NO_PORT_ID"
        else:
            state = port_state.get(bike.port_id)
            if state is None:
                dangling_port += 1
                reason = "PORT_NOT_IN_INVENTORY"
            elif state == "OCCUPIED":
                confirmed += 1
            else:
                vacant_port += 1
                reason = "LINKED_TO_VACANT_PORT"

        if reason:
            unconfirmed.append({
                "id": bike.id,
                "name": bike.name,
                "reason": reason,
                "port_id": bike.port_id,
                "port_state": state,
                "dock_status": bike.dock_status,
                "station_id": bike.station_id,
                "service_state_code": bike.service_state_code,
                "battery_pct": bike.battery_pct,
                "is_online": bike.is_online,
                "last_online": bike.last_online.isoformat() if bike.last_online else None,
                "last_docked_at": bike.last_docked_at.isoformat() if bike.last_docked_at else None,
                "coordinates": (
                    {"lat": float(bike.last_lat), "lng": float(bike.last_lng)}
                    if bike.last_lat is not None and bike.last_lng is not None
                    else None
                ),
            })

    unconfirmed.sort(key=lambda b: (b["reason"], b["name"] or ""))

    rentable = len(rentable_bikes)
    return _cache_set("rentable-summary", {
        "rentable": rentable,
        "confirmed_at_occupied_dock": confirmed,
        "not_confirmed": rentable - confirmed,
        "breakdown": {
            "linked_to_vacant_port": vacant_port,
            "no_port_id": no_port,
            "port_not_in_inventory": dangling_port,
        },
        "bikes": unconfirmed,
    })


_FLAG_TO_RE = {
    "COLLECT": re.compile(r"\bto\s+collect\b", re.IGNORECASE),
    "INSPECT": re.compile(r"\bto\s+inspect\b", re.IGNORECASE),
    "LOST": re.compile(r"\bto\s+lost\b", re.IGNORECASE),
}
_COLLECT_ACTOR_RE = re.compile(r"##([^#]+)##\(user:(\d+)\)")
_STATE_CHANGE_RE = re.compile(
    r"updated service state of .*?\sfrom\s(.+?)\sto\s(.+?)\s*$", re.IGNORECASE
)

RETRIEVE_STATES = tuple(sorted(RETRIEVE_SERVICE_STATES))

# Support-set service states that constitute an open retrieval flag.
# Collect / Service On Site / Inspect are three distinct support workflows.
FLAG_TARGET_STATES = {state: DOMAIN_FLAG_LABELS[state] for state in ATTENTION_SERVICE_STATES}
FLAG_LABELS = dict(DOMAIN_FLAG_LABELS)
FLAG_FRESH_HOURS = 1
FLAG_URGENCY_AGE_WEIGHT = 0.6
FLAG_URGENCY_BATTERY_WEIGHT = 0.4


@router.get("/api/v1/fleet/collect-events", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_collect_events(db: AsyncSession = Depends(get_db)):
    """Retrieve/verify queue attribution.

    For every bike currently in Collect / Inspect / Lost, the latest
    SERVICE_STATE_UPDATED event that moved it *into* that state — i.e. when
    support flagged it and who did it. The event stream is the only source for
    this (it is not on the vehicle payload), and LOST is derived locally so it
    may legitimately have no event — those rows come back unattributed rather
    than dropped."""
    cached = _cache_get("collect-events")
    if cached is not None:
        return cached
    bikes = (await db.execute(select(Bike))).scalars().all()
    target_ids = [
        b.id for b in bikes
        if (b.service_state_code or "").upper() in RETRIEVE_STATES
        or (b.legacy_service_state_code or "").upper() in RETRIEVE_STATES
    ]
    if not target_ids:
        return {"events": {}}

    rows = (await db.execute(
        select(FleetEvent)
        .where(
            FleetEvent.entity_id.in_([str(i) for i in target_ids]),
            FleetEvent.event_type == "SERVICE_STATE_UPDATED",
            or_(
                FleetEvent.payload.like("%Collect%"),
                FleetEvent.payload.like("%Inspect%"),
                FleetEvent.payload.like("%Lost%"),
            ),
        )
        .order_by(FleetEvent.source_timestamp.desc())
    )).scalars().all()

    events = {}
    for ev in rows:
        if ev.entity_id in events:
            continue
        try:
            payload = json.loads(ev.payload) if ev.payload else {}
        except Exception:
            payload = {}
        message = payload.get("message") or ""
        flag_type = next((s for s, rx in _FLAG_TO_RE.items() if rx.search(message)), None)
        if not flag_type:
            continue
        actor_name, actor_id = None, None
        m = _COLLECT_ACTOR_RE.search(message)
        if m:
            actor_name = m.group(1).strip()
            try:
                actor_id = int(m.group(2))
            except ValueError:
                actor_id = None
        events[ev.entity_id] = {
            "flag_type": flag_type,
            "reported_at": ev.source_timestamp.isoformat() if ev.source_timestamp else None,
            "reported_by": actor_name,
            "reported_by_id": actor_id,
        }

    keyed = {}
    for eid, value in events.items():
        try:
            keyed[str(int(eid))] = value
        except ValueError:
            continue
    return _cache_set("collect-events", {"events": keyed})


@router.get("/api/v1/fleet/flag-queue", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_flag_queue(
    refresh_events: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Open support flags, all mirrored read-only from legacy.

    - Attributed flags: bikes currently in ``Collect``, ``Service On Site`` or
      ``Inspect``, with the latest service-state event that set them (who + when).
      Ranked by a blended age+battery urgency (oldest-dominant).
    - Admin Docks: bikes with legacy ``ADMIN_DOCKED``. Legacy gives no reliable
      flagger or flag time for these, so they are returned separately, ranked by
      battery ascending, and flagged as unattributed.
    ``refresh_events=true`` first backfills per-bike event history for a bounded
    stalest-first slice of flagged bikes (repairs events dropped when the app was
    offline longer than the 6h stream lookback)."""
    cached = _cache_get("flag-queue")
    if cached is not None and not refresh_events:
        return cached

    if refresh_events:
        try:
            await LegacyFleetSyncer.sync_flag_events_sweep(db, per_run=15)
        except Exception:
            pass

    now = datetime.utcnow()
    bikes = (await db.execute(select(Bike))).scalars().all()

    stations_res = await db.execute(select(Station))
    station_coords = {
        s.id: (float(s.lat), float(s.lng))
        for s in stations_res.scalars().all()
        if s.lat is not None and s.lng is not None
    }

    def coords_for(b):
        if b.dock_status in RENTABLE_DOCK_STATES and b.station_id in station_coords:
            return station_coords[b.station_id]
        if b.last_lat is not None and b.last_lng is not None:
            return (float(b.last_lat), float(b.last_lng))
        return (None, None)

    def location_for(b):
        if b.dock_status == DockStatus.DOCKED.value and b.station_id:
            return f"Station #{b.station_id}"
        if (b.legacy_dock_status or "").upper() == DockStatus.ADMIN_DOCKED.value:
            return f"Admin docked · Station #{b.station_id}" if b.station_id else "Admin docked (no station)"
        if b.address:
            return b.address
        return "Free-floating (street)"

    service_flags = {}
    admin_docks = []
    for b in bikes:
        local = (b.service_state_code or "").upper()
        legacy = (b.legacy_service_state_code or "").upper()
        states = []
        for state in (ServiceState.COLLECT.value, ServiceState.SERVICE_ON_SITE.value, ServiceState.INSPECT.value):
            if local == state or legacy == state:
                states.append(state)
        if states:
            service_flags[b.id] = states
        if (b.legacy_dock_status or "").upper() == DockStatus.ADMIN_DOCKED.value:
            admin_docks.append(b)

    event_meta = {}
    if service_flags:
        rows = (await db.execute(
            select(FleetEvent)
            .where(
                FleetEvent.entity_id.in_([str(i) for i in service_flags.keys()]),
                FleetEvent.event_type == "SERVICE_STATE_UPDATED",
            )
            .order_by(FleetEvent.source_timestamp.desc())
        )).scalars().all()
        for ev in rows:
            try:
                payload = json.loads(ev.payload) if ev.payload else {}
            except Exception:
                payload = {}
            message = payload.get("message") or ""
            m = _STATE_CHANGE_RE.search(message)
            if not m:
                continue
            target = m.group(2).strip().upper().replace(" ", "_")
            if target not in FLAG_TARGET_STATES:
                continue
            try:
                bid = int(ev.entity_id)
            except (TypeError, ValueError):
                continue
            key = (bid, target)
            if key in event_meta:
                continue
            actor = _COLLECT_ACTOR_RE.search(message)
            event_meta[key] = {
                "flagged_at": ev.source_timestamp,
                "flagged_by": actor.group(1).strip() if actor else None,
                "flagged_by_id": int(actor.group(2)) if actor and actor.group(2).isdigit() else None,
            }

    fresh_window = timedelta(hours=FLAG_FRESH_HOURS)

    attributed = []
    for b in bikes:
        states = service_flags.get(b.id)
        if not states:
            continue
        flags = []
        for st in states:
            meta = event_meta.get((b.id, st), {})
            flagged_at = meta.get("flagged_at")
            flags.append({
                "flag_type": st,
                "label": FLAG_LABELS[st],
                "flagged_by": meta.get("flagged_by"),
                "flagged_by_id": meta.get("flagged_by_id"),
                "flagged_at": flagged_at.isoformat() if flagged_at else None,
                "is_fresh": bool(flagged_at and (now - flagged_at) <= fresh_window),
            })
        primary = (
            "COLLECT" if "COLLECT" in states
            else "SERVICE_ON_SITE" if "SERVICE_ON_SITE" in states
            else "INSPECT"
        )
        primary_meta = event_meta.get((b.id, primary), {})
        flagged_at = primary_meta.get("flagged_at")
        batt = b.battery_pct if b.battery_pct is not None else None
        lat, lng = coords_for(b)
        low_batt = batt is not None and batt < LOW_BATTERY_PCT
        offline = b.is_online is False
        attributed.append({
            "bike_id": b.id,
            "name": b.name,
            "flags": flags,
            "primary_flag": primary,
            "flagged_at": flagged_at.isoformat() if flagged_at else None,
            "flagged_by": primary_meta.get("flagged_by"),
            "flagged_by_id": primary_meta.get("flagged_by_id"),
            "is_fresh": bool(flagged_at and (now - flagged_at) <= fresh_window),
            "battery_pct": batt,
            "is_online": bool(b.is_online),
            "last_online": b.last_online.isoformat() if b.last_online else None,
            "service_state_code": b.service_state_code,
            "legacy_service_state_code": b.legacy_service_state_code,
            "address": b.address,
            "location_label": location_for(b),
            "station_id": b.station_id,
            "port_id": b.port_id,
            "coordinates": {"lat": lat, "lng": lng} if lat is not None else None,
            "corroborated": bool(low_batt or offline),
            "_age_seconds": (now - flagged_at).total_seconds() if flagged_at else None,
        })

    max_age = max((e["_age_seconds"] or 0) for e in attributed) if attributed else 0
    for e in attributed:
        age = e.pop("_age_seconds") or 0
        norm_age = (age / max_age) if max_age > 0 else 0.0
        batt = e["battery_pct"] if e["battery_pct"] is not None else 100
        batt_risk = (100 - min(max(batt, 0), 100)) / 100.0
        e["urgency"] = round(
            FLAG_URGENCY_AGE_WEIGHT * norm_age
            + FLAG_URGENCY_BATTERY_WEIGHT * batt_risk,
            4,
        )

    attributed.sort(key=lambda x: x["urgency"], reverse=True)

    admin_out = []
    for b in admin_docks:
        lat, lng = coords_for(b)
        batt = b.battery_pct if b.battery_pct is not None else None
        admin_out.append({
            "bike_id": b.id,
            "name": b.name,
            "flag_type": "ADMIN_DOCK",
            "service_state_code": b.service_state_code,
            "battery_pct": batt,
            "is_online": bool(b.is_online),
            "last_online": b.last_online.isoformat() if b.last_online else None,
            "address": b.address,
            "location_label": location_for(b),
            "station_id": b.station_id,
            "port_id": b.port_id,
            "coordinates": {"lat": lat, "lng": lng} if lat is not None else None,
            "flagged_by": None,
            "flagged_at": None,
            "corroborated": bool((batt is not None and batt < LOW_BATTERY_PCT) or b.is_online is False),
        })
    admin_out.sort(key=lambda x: (x["battery_pct"] if x["battery_pct"] is not None else 100))

    flagged_ids = {e["bike_id"] for e in attributed} | {a["bike_id"] for a in admin_out}
    result = {
        "generated_at": now.isoformat(),
        "fresh_window_hours": FLAG_FRESH_HOURS,
        "summary": {
            "total": len(flagged_ids),
            "collect": sum(1 for e in attributed if e["primary_flag"] == "COLLECT"),
            "service_on_site": sum(1 for e in attributed if e["primary_flag"] == "SERVICE_ON_SITE"),
            "inspect": sum(1 for e in attributed if e["primary_flag"] == "INSPECT"),
            "admin_dock": len(admin_out),
            "fresh": sum(1 for e in attributed if e["is_fresh"]),
        },
        "attributed": attributed,
        "admin_docks": admin_out,
    }
    return _cache_set("flag-queue", result)


FLAG_POSITION_REFRESH_COOLDOWN_SECONDS = 60
FLAG_POSITION_REFRESH_MAX_BIKES = 40
_flag_position_refresh_state = {"last": None}


@router.post("/api/v1/fleet/flag-queue/refresh-positions", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def refresh_flag_positions(db: AsyncSession = Depends(get_db)):
    """Refresh positions for flagged bikes the same way the legacy map module
    does: bounded per-bike detail GETs (read-only), stalest undocked bike first.

    Docked bikes are skipped — their dot is the dock's coordinates and cannot
    drift. Bounded to FLAG_POSITION_REFRESH_MAX_BIKES per call with a cooldown so
    this can never hammer legacy."""
    now = datetime.utcnow()
    last = _flag_position_refresh_state["last"]
    if last is not None:
        remaining = int(FLAG_POSITION_REFRESH_COOLDOWN_SECONDS - (now - last).total_seconds())
        if remaining > 0:
            return {
                "refreshed": 0,
                "failed": 0,
                "skipped_cooldown_seconds": remaining,
                "message": f"Cooldown active — try again in {remaining}s",
            }

    bikes = (await db.execute(select(Bike))).scalars().all()

    def _flagged(b):
        local = (b.service_state_code or "").upper()
        legacy = (b.legacy_service_state_code or "").upper()
        return (
            local in FLAG_TARGET_STATES
            or legacy in FLAG_TARGET_STATES
            or (b.legacy_dock_status or "").upper() == DockStatus.ADMIN_DOCKED.value
        )

    flagged = [b for b in bikes if _flagged(b)]
    undocked = [b for b in flagged if b.dock_status not in RENTABLE_DOCK_STATES]
    undocked.sort(key=lambda b: b.updated_at or datetime.min)  # stalest first
    targets = undocked[:FLAG_POSITION_REFRESH_MAX_BIKES]

    refreshed = failed = 0
    for b in targets:
        try:
            if await LegacyFleetSyncer.fetch_vehicle_detail_and_apply(db, b.id) is not None:
                refreshed += 1
            else:
                failed += 1
        except Exception:
            failed += 1

    _flag_position_refresh_state["last"] = datetime.utcnow()
    _RESPONSE_CACHE.clear()
    await broadcast_event("FLAG_POSITIONS_REFRESHED", {
        "refreshed": refreshed,
        "failed": failed,
        "timestamp": datetime.utcnow().isoformat(),
    })
    return {
        "refreshed": refreshed,
        "failed": failed,
        "requested": len(targets),
        "total_flagged": len(flagged),
        "undocked_flagged": len(undocked),
        "skipped_docked": len(flagged) - len(undocked),
        "cooldown_seconds": FLAG_POSITION_REFRESH_COOLDOWN_SECONDS,
    }


class TripRowAnnotation(BaseModel):
    call_outcome: Optional[str] = None
    outcome_notes: Optional[str] = None


@router.get("/api/v1/fleet/trip-watch", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_trip_watch(include_history: bool = True, db: AsyncSession = Depends(get_db)):
    """Latest Trip Watch snapshot — the locally-generated 6-hour recovery
    report. Read-only mirror of the WhatsApp report the support team maintains
    by hand; legacy is never written."""
    latest = await get_latest_trip_report(db)
    if latest is None:
        return {"report": None, "needs_recovery": [], "no_action": [], "history": []}
    if include_history:
        latest["history"] = await get_trip_report_history(db, limit=10)
    return latest


@router.post("/api/v1/fleet/trip-watch/generate", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def regenerate_trip_watch(db: AsyncSession = Depends(get_db)):
    """Generate a fresh Trip Watch snapshot on demand (local computation only)."""
    result = await generate_trip_report(db, trigger="manual")
    result["history"] = await get_trip_report_history(db, limit=10)
    return result


@router.patch("/api/v1/fleet/trip-watch/rows/{row_id}", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def annotate_trip_row(row_id: int, annotation: TripRowAnnotation, db: AsyncSession = Depends(get_db)):
    """Attach a call-outcome to a report row. Local-only annotation; the legacy
    API is never written."""
    outcome = (annotation.call_outcome or "").upper() or None
    if outcome is not None and outcome != "OTHER" and outcome not in CALL_OUTCOMES:
        raise HTTPException(
            status_code=422,
            detail=f"call_outcome must be one of {sorted(list(CALL_OUTCOMES) + ['OTHER'])}",
        )
    row = await db.get(TripReportRow, row_id)
    if not row:
        raise HTTPException(status_code=404, detail="Trip report row not found")
    row.call_outcome = outcome
    row.outcome_notes = annotation.outcome_notes
    await db.commit()
    return {
        "status": "annotated",
        "row_id": row.id,
        "call_outcome": row.call_outcome,
        "outcome_notes": row.outcome_notes,
    }



_LOW_BATT_RE = re.compile(r"battery low \((\d+)%\)", re.IGNORECASE)


@router.get("/api/v1/fleet/low-battery-events", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_low_battery_events(db: AsyncSession = Depends(get_db)):
    """For each currently low-battery bike, the latest VEHICLE_LOW_BATTERY event —
    i.e. when it last reported low and the % it reported then. System event, so
    there is no human actor."""
    cached = _cache_get("low-battery-events")
    if cached is not None:
        return cached
    bikes = (await db.execute(select(Bike))).scalars().all()
    low_ids = [b.id for b in bikes if (b.battery_pct or 0) < 20]
    if not low_ids:
        return {"events": {}}

    rows = (await db.execute(
        select(FleetEvent)
        .where(
            FleetEvent.entity_id.in_([str(i) for i in low_ids]),
            FleetEvent.event_type == "VEHICLE_LOW_BATTERY",
        )
        .order_by(FleetEvent.source_timestamp.desc())
    )).scalars().all()

    events = {}
    for ev in rows:
        if ev.entity_id in events:
            continue
        try:
            payload = json.loads(ev.payload) if ev.payload else {}
        except Exception:
            payload = {}
        message = payload.get("message") or ""
        m = _LOW_BATT_RE.search(message)
        events[ev.entity_id] = {
            "went_low_at": ev.source_timestamp.isoformat() if ev.source_timestamp else None,
            "battery_at_event": int(m.group(1)) if m else None,
        }

    keyed = {}
    for eid, value in events.items():
        try:
            keyed[str(int(eid))] = value
        except ValueError:
            continue
    return _cache_set("low-battery-events", {"events": keyed})
