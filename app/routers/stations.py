# app/routers/stations.py
"""Station, dock and branch endpoints (BFF payloads over the mirror)."""
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.models import Bike, Station
from app.services.api_shared import cache_get as _cache_get, cache_set as _cache_set
from app.services.legacy_syncer import LegacyFleetSyncer
from app.services.station_payloads import (
    build_bike_index as _build_bike_index,
    build_station_payload as _build_station_payload,
)

logger = logging.getLogger("joco.stations")

router = APIRouter(tags=["BFF"])


@router.get("/api/v1/stations", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_all_stations_bff(
    branch_id: Optional[int] = 1,
    all_branches: bool = False,
    db: AsyncSession = Depends(get_db),
):
    cache_key = f"stations:{branch_id}:{all_branches}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached
    stmt = select(Station).options(selectinload(Station.ports))
    if not all_branches and branch_id is not None:
        stmt = stmt.where(Station.branch_id == branch_id)
    result = await db.execute(stmt)
    stations = result.scalars().all()

    all_bikes = (await db.execute(select(Bike))).scalars().all()
    bikes_by_port, bikes_by_station = _build_bike_index(stations, all_bikes)

    return _cache_set(cache_key, [
        _build_station_payload(s, bikes_by_station.get(s.id, []), bikes_by_port)
        for s in stations
    ])


@router.get("/api/v1/docks/summary", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_docks_summary(db: AsyncSession = Depends(get_db)):
    """Dock/port telemetry for the supervisor: occupancy, telemetry coverage,
    charging, and the docks that disagree with bike telemetry (disputes)."""
    cached = _cache_get("docks-summary")
    if cached is not None:
        return cached

    stations = (await db.execute(
        select(Station).options(selectinload(Station.ports))
    )).scalars().all()
    bikes = (await db.execute(select(Bike))).scalars().all()

    bike_by_port = {}
    for b in bikes:
        if b.port_id and b.port_id not in bike_by_port:
            bike_by_port[b.port_id] = b

    totals = {"docks": 0, "occupied": 0, "vacant": 0, "telemetry": 0,
              "charging": 0, "occupied_unknown_bike": 0, "faulty": 0}
    station_rows = []
    issues = []

    for s in stations:
        s_occ = s_vac = s_tel = s_chg = s_unknown = 0
        for p in s.ports:
            totals["docks"] += 1
            if p.is_faulty:
                totals["faulty"] += 1
            if p.state == "OCCUPIED":
                totals["occupied"] += 1
                s_occ += 1
                has_tel = bool(p.vehicle_name or p.telemetry_updated_at)
                if has_tel:
                    totals["telemetry"] += 1
                    s_tel += 1
                else:
                    totals["occupied_unknown_bike"] += 1
                    s_unknown += 1
                    issues.append({
                        "type": "OCCUPIED_UNKNOWN_BIKE",
                        "station_id": s.id,
                        "station_name": s.name,
                        "port_id": p.id,
                        "detail": "Dock reports occupied; legacy has no bike telemetry for it",
                    })
                if p.is_charging:
                    totals["charging"] += 1
                    s_chg += 1
            elif p.state == "VACANT":
                totals["vacant"] += 1
                s_vac += 1
                b = bike_by_port.get(p.id)
                if b is not None:
                    issues.append({
                        "type": "BIKE_CLAIMS_VACANT_PORT",
                        "station_id": s.id,
                        "station_name": s.name,
                        "port_id": p.id,
                        "bike_id": b.id,
                        "bike_name": b.name,
                        "detail": "Bike claims this dock but the dock reports it vacant",
                    })
        station_rows.append({
            "station_id": s.id,
            "name": s.name,
            "branch_name": s.branch_name,
            "total": len(s.ports),
            "occupied": s_occ,
            "vacant": s_vac,
            "occupied_pct": round((s_occ / len(s.ports)) * 100, 1) if s.ports else 0.0,
            "telemetry_ports": s_tel,
            "charging_ports": s_chg,
            "unknown_bike_ports": s_unknown,
        })

    station_rows.sort(key=lambda r: (-r["occupied_pct"], r["name"] or ""))
    result = {
        "totals": totals,
        "telemetry_coverage_pct": round(
            (totals["telemetry"] / totals["occupied"]) * 100, 1
        ) if totals["occupied"] else 0.0,
        "stations": station_rows,
        "issues": issues,
    }
    return _cache_set("docks-summary", result)


@router.get("/api/v1/branches", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_branches(db: AsyncSession = Depends(get_db)):
    """Per-branch station/dock telemetry, so the UI can scope by city."""
    stations = (
        await db.execute(select(Station).options(selectinload(Station.ports)))
    ).scalars().all()

    buckets = {}
    for s in stations:
        key = s.branch_id
        b = buckets.setdefault(key, {
            "branch_id": key,
            "branch_name": s.branch_name or f"Branch {key}",
            "stations": 0,
            "total_docks": 0,
            "occupied_docks": 0,
            "vacant_docks": 0,
        })
        b["stations"] += 1
        b["total_docks"] += s.total_docks or 0
        for p in s.ports:
            if p.state == "OCCUPIED":
                b["occupied_docks"] += 1
            elif p.state == "VACANT":
                b["vacant_docks"] += 1

    return sorted(buckets.values(), key=lambda x: (x["branch_id"] is None, x["branch_id"]))


@router.get("/api/v1/stations/{station_id}", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_station_bff(
    station_id: int,
    refresh: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Station detail. `refresh=true` pulls live /stations/{id} from legacy
    (read-only) first, so per-dock telemetry (charging, batteries, bike
    identity) is current — the same call the legacy Ports tab makes."""
    if refresh:
        try:
            await LegacyFleetSyncer.sync_station_detail(db, station_id)
        except Exception:
            pass
    result = await db.execute(select(Station).options(selectinload(Station.ports)))
    stations = result.scalars().all()
    station = next((s for s in stations if s.id == station_id), None)
    if not station:
        raise HTTPException(status_code=404, detail="Station not found")

    all_bikes = (await db.execute(select(Bike))).scalars().all()
    bikes_by_port, bikes_by_station = _build_bike_index(stations, all_bikes)

    return _build_station_payload(
        station, bikes_by_station.get(station.id, []), bikes_by_port
    )
