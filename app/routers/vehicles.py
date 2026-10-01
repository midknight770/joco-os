# app/routers/vehicles.py
"""Vehicle endpoints: the fleet list, per-bike detail, activity stream, damages
and the GPS trail."""
import json
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Bike, FleetEvent, Station, VehicleDamage
from app.services.api_shared import (
    cache_get as _cache_get,
    cache_set as _cache_set,
    serialize_damage as _serialize_damage,
)
from app.services.legacy_syncer import LegacyFleetSyncer
from app.services.trail import build_bike_trail

logger = logging.getLogger("joco.vehicles")

router = APIRouter(tags=["Fleet"])


@router.get("/api/v1/vehicles", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_vehicles(limit: int = 3000, offset: int = 0, db: AsyncSession = Depends(get_db)):
    limit = min(max(limit, 1), 5000)
    offset = max(offset, 0)
    cache_key = f"vehicles:{limit}:{offset}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached
    res = await db.execute(
        select(Bike).order_by(Bike.updated_at.desc()).limit(limit).offset(offset)
    )
    bikes = res.scalars().all()

    stations_res = await db.execute(select(Station))
    station_coords = {
        s.id: (float(s.lat), float(s.lng))
        for s in stations_res.scalars().all()
        if s.lat is not None and s.lng is not None
    }

    vehicles_output = []
    for b in bikes:
        if getattr(b, 'in_custody_of', None) or getattr(b, 'dock_status', '') == "IN_VAN":
            loc_label, loc_type = f"🚐 In Van ({b.in_custody_of or 'Driver'})", "IN_VAN"
        elif getattr(b, 'is_in_rental', False):
            loc_label, loc_type = "🚴 Active Customer Trip", "IN_RENTAL"
        elif b.dock_status == "DOCKED" and b.station_id:
            loc_label, loc_type = f"📍 Station #{b.station_id}", "DOCKED_STATION"
        elif b.dock_status == "DOCKED_UNASSIGNED":
            loc_label, loc_type = "📍 Docked (Street Fixture)", "DOCKED_UNASSIGNED"
        elif getattr(b, 'last_lat', None) and getattr(b, 'last_lng', None):
            loc_label, loc_type = f"🏙️ Street ({b.last_lat:.4f}, {b.last_lng:.4f})", "FREE_FLOATING"
        else:
            loc_label, loc_type = "🏙️ Free-Floating (Street)", "FREE_FLOATING"

        # Location source of truth: a docked bike is located at its dock (it
        # cannot move while locked); an undocked bike is located by its own GPS.
        if b.dock_status in ("DOCKED", "DOCKED_UNASSIGNED") and b.station_id in station_coords:
            coord_lat, coord_lng = station_coords[b.station_id]
        elif b.last_lat is not None and b.last_lng is not None:
            coord_lat, coord_lng = float(b.last_lat), float(b.last_lng)
        else:
            coord_lat, coord_lng = None, None

        vehicles_output.append({
            "id": b.id,
            "name": b.name,
            "vin": b.vin,
            "iot_imei": b.iot_imei,
            "ble_key": b.ble_key,
            "ble_broadcast_name": b.ble_broadcast_name,
            "firmware_id": b.firmware_id,
            "iccid": b.iccid,
            "branch_name": b.branch_name or "New York City",
            "address": b.address,
            "service_state_code": b.service_state_code,
            "legacy_service_state_code": b.legacy_service_state_code or "FUNCTIONAL",
            "is_locally_pinned": bool(b.is_locally_pinned),
            "local_override_source": b.local_override_source,
            "local_override_reason": b.local_override_reason,
            "has_contradiction": bool(b.has_contradiction),
            "is_admin_locked": bool(b.is_admin_locked),
            "admin_lock_reason": b.admin_lock_reason,
            "sync_state": getattr(b, "sync_state", "IN_SYNC") or "IN_SYNC",
            "sync_state_reason": getattr(b, "sync_state_reason", None),
            "sync_state_at": b.sync_state_at.isoformat() if getattr(b, "sync_state_at", None) else None,
            "dock_status": b.dock_status,
            "legacy_dock_status": b.legacy_dock_status,
            "in_custody_of": getattr(b, 'in_custody_of', None),
            "station_id": b.station_id,
            "port_id": b.port_id,
            "location_label": loc_label,
            "location_type": loc_type,
            "battery_pct": b.battery_pct if b.battery_pct is not None else 0,
            "iot_battery_pct": b.iot_battery_pct,
            "estimated_range_km": getattr(b, 'estimated_range_km', 0.0) or round((b.battery_pct or 0) * 0.55, 1),
            "odometer_km": getattr(b, 'odometer_km', 0.0),
            "speed_kmh": getattr(b, 'speed_kmh', 0.0),
            "lock_state": getattr(b, 'lock_state', 'LOCKED'),
            "hub_lock_state": getattr(b, 'hub_lock_state', 'LOCKED'),
            "is_battery_locked": bool(getattr(b, 'is_battery_locked', True)),
            "charging_state": getattr(b, 'charging_state', 'NOT_CHARGING'),
            "is_in_rental": getattr(b, 'is_in_rental', False),
            "rental_state": b.rental_state,
            "customer_id": b.customer_id,
            "last_docked_at": b.last_docked_at.isoformat() if b.last_docked_at else None,
            "last_locked_at": b.last_locked_at.isoformat() if b.last_locked_at else None,
            "last_moved_at": b.last_moved_at.isoformat() if b.last_moved_at else None,
            "is_available": b.is_available,
            "coordinates": {"lat": coord_lat, "lng": coord_lng} if coord_lat is not None else None,
            "is_online": b.is_online,
            "last_online": b.last_online.isoformat() if b.last_online else None,
            "updated_at": b.updated_at.isoformat() if b.updated_at else None,
        })
    return _cache_set("vehicles", vehicles_output)


@router.get("/api/v1/vehicles/{bike_id}/damages", status_code=status.HTTP_200_OK, tags=["Damages"])
async def get_vehicle_damages(bike_id: int, refresh: bool = False, db: AsyncSession = Depends(get_db)):
    if refresh:
        try:
            await LegacyFleetSyncer.sync_vehicle_damages(db, bike_id)
        except Exception:
            pass

    result = await db.execute(
        select(VehicleDamage)
        .where(VehicleDamage.vehicle_id == bike_id)
        .order_by(desc(VehicleDamage.created_at))
    )
    return [_serialize_damage(d) for d in result.scalars().all()]


@router.get("/api/v1/vehicles/{bike_id}/detail", status_code=status.HTTP_200_OK, tags=["Fleet"])
async def get_vehicle_detail(bike_id: int, db: AsyncSession = Depends(get_db)):
    bike_data = await LegacyFleetSyncer.fetch_vehicle_detail_and_apply(db, bike_id)
    if bike_data is None:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Legacy API error")
    return bike_data


@router.get("/api/v1/vehicles/{bike_id}/activity", status_code=status.HTTP_200_OK, tags=["Fleet"])
async def get_bike_activity(bike_id: int, limit: int = 50, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(FleetEvent)
        .where(FleetEvent.entity_id == str(bike_id))
        .order_by(desc(FleetEvent.source_timestamp))
        .limit(limit)
    )
    events = result.scalars().all()

    timeline = []
    for ev in events:
        try:
            payload = json.loads(ev.payload) if ev.payload else {}
        except Exception:
            payload = {}

        message = payload.get("message") or f"{ev.event_type.replace('_', ' ').title()}"
        customer_id = payload.get("customerId")
        rental_id = payload.get("rentalId")
        station_id = payload.get("stationId")
        port_id = payload.get("portId")

        et = ev.event_type or "UNKNOWN"
        if "CHARGING" in et:
            badge_color = "#D4FF00"; actor_type = "SYSTEM"
        elif et in ("RENTAL_CREATED", "UNLOCK_SUCCESS"):
            badge_color = "#38BDF8"; actor_type = "CUSTOMER"
        elif et == "LOCK_SUCCESS":
            badge_color = "#FFD166"; actor_type = "CUSTOMER"
        elif et == "DOCK_COMPLETE":
            badge_color = "#00FF66"; actor_type = "CUSTOMER"
        elif et == "VEHICLE_DOCKED":
            badge_color = "#00E5FF"; actor_type = "SYSTEM"
        elif et in ("VEHICLE_ONLINE", "VEHICLE_OFFLINE"):
            badge_color = "#94A3B8"; actor_type = "SYSTEM"
        else:
            badge_color = "#8A96A3"; actor_type = "SYSTEM"

        timeline.append({
            "id": ev.id,
            "event_type": et,
            "actor_type": actor_type,
            "badge_color": badge_color,
            "title": et.replace("_", " ").title(),
            "message": message,
            "source_timestamp": ev.source_timestamp.isoformat() if ev.source_timestamp else None,
            "rental_id": rental_id,
            "station_id": station_id,
            "port_id": port_id,
            "customer_id": customer_id,
            "position": payload.get("pos"),
        })

    seen, deduped = set(), []
    for item in timeline:
        stamp = item["source_timestamp"] or ""
        key = (item["event_type"], item["message"], stamp[:16])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)

    return {"bike_id": bike_id, "total_events": len(deduped), "timeline": deduped}


@router.get("/api/v1/vehicles/{bike_id}/trail", status_code=status.HTTP_200_OK, tags=["Fleet"])
async def get_bike_trail(
    bike_id: int,
    hours: int = 6,
    from_ts: Optional[str] = None,
    to_ts: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Pillar 5 visualised — dense GPS trail for one bike over a window.

    Built from mirrored rental geometry (``rental_tracks.polyline``) plus event
    GPS, with computed speed, dwell/chapter detection and gap honesty. Legacy is
    never touched."""
    return await build_bike_trail(db, bike_id, hours, from_ts, to_ts)


# 7.d DERIVED INSIGHTS endpoints now live in app/routers/insights.py
