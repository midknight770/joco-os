# app/main.py
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, Depends, HTTPException, status, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, text, desc, func
from sqlalchemy.orm import selectinload
from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel
import asyncio
import json
import logging
import re

logging.basicConfig(level=logging.INFO)

app = FastAPI(
    title="JOCO OS Enterprise Fleet Core",
    version="5.3.0",
    description="Operational Control Tower & Dispatch Optimization Cockpit over Legacy Telemetry."
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["*"],
)

from app.database import get_db, engine, init_db
from app.models import (
    Station, RawFieldLog, Bike, StationPort, MaintenanceTicket, FleetEvent,
    Customer, Rental, RentalTrack, VehicleDamage, AuditRun, AuditFinding
)
from app.services.audit import AuditEngine
from app.schemas import (
    SlackEventPayload,
    BikeStatusUpdateRequest,
    BikeDockActionRequest,
    MaintenanceTicketCreate,
    MaintenanceTicketResponse
)
from app.services.parser import FieldMessageParser
from app.services.reconciler import build_station_bff_response, compute_is_available
from app.services.legacy_syncer import (
    LegacyFleetSyncer,
    process_legacy_batch,
    request_with_auth_retry,
    LegacyConfig,
    normalize_port_id,
)
from app.services.optimizer import ShiftDispatchOptimizer
from app.services.spatial_engine import SpatialIntelligenceEngine, StationGeofence, SpatialClassification
from app.services.crdt_sync import OfflineCRDTReconciler, BatchOfflineSyncRequest
from app.security import get_current_user, create_access_token, SecurityUser
from app.routers.parity import router as parity_router
from app.routers.station_logs import router as station_logs_router

app.include_router(parity_router)
app.include_router(station_logs_router)

subscribers = set()


async def broadcast_event(event_type: str, data: dict):
    payload = f"data: {json.dumps({'type': event_type, 'data': data})}\n\n"
    for queue in list(subscribers):
        try:
            queue.put_nowait(payload)
        except Exception:
            pass


def _build_bike_index(stations, all_bikes):
    """Resolve each bike to the station that owns its dock port
    (bikes.port_id -> station_ports.id). A bike is only attributed to a station
    when it is physically linked to one of that station's ports, which keeps
    per-station rentable counts from exceeding physical dock occupancy."""
    port_to_station = {}
    port_is_occupied = {}
    for station in stations:
        for port in station.ports:
            port_to_station[port.id] = station.id
            port_is_occupied[port.id] = (port.state == "OCCUPIED")

    bikes_by_port = {}
    bikes_by_station: dict = {}
    seen_ports = set()
    for bike in all_bikes:
        if not bike.port_id:
            continue
        station_id = port_to_station.get(bike.port_id)
        if station_id is None:
            continue
        bikes_by_port[bike.port_id] = bike
        if port_is_occupied.get(bike.port_id) and bike.port_id not in seen_ports:
            seen_ports.add(bike.port_id)
            bikes_by_station.setdefault(station_id, []).append(bike)
    return bikes_by_port, bikes_by_station


def _build_station_payload(station: Station, bikes: List[Bike], bikes_by_port: dict) -> dict:
    """Single builder shared by the station list and station detail endpoints."""
    bff = build_station_bff_response(station, bikes)

    reconciled_ports = []
    for port in station.ports:
        p_data = {
            "id": port.id,
            "state": port.state,
            "bike_id": None,
            "bike_name": None,
            "bike_battery": None,
            "bike_state": None,
            "is_rentable": False
        }
        bike = bikes_by_port.get(port.id)
        if port.state == "OCCUPIED" and bike is not None:
            p_data["bike_id"] = bike.id
            p_data["bike_name"] = bike.name
            p_data["bike_battery"] = bike.battery_pct
            p_data["bike_state"] = bike.service_state_code
            p_data["is_rentable"] = bike.is_available
        reconciled_ports.append(p_data)

    bff["ports"] = reconciled_ports
    bff["branch_id"] = station.branch_id
    bff["branch_name"] = station.branch_name
    return bff


def _serialize_rental(r: Rental) -> dict:
    return {
        "id": r.id,
        "status": r.status,
        "bike_id": r.bike_id,
        "customer_id": r.customer_id,
        "started_at": r.started_at.isoformat() if r.started_at else None,
        "ended_at": r.ended_at.isoformat() if r.ended_at else None,
        "duration_minutes": r.duration_minutes,
        "distance_meters": r.distance_meters,
        "late_fee": r.late_fee_charged_at is not None,
        "late_fee_charged_at": r.late_fee_charged_at.isoformat() if r.late_fee_charged_at else None,
        "start_station_id": r.start_station_id,
        "end_station_id": r.end_station_id,
        "start": {"lat": r.start_lat, "lng": r.start_lng} if r.start_lat else None,
        "end": {"lat": r.end_lat, "lng": r.end_lng} if r.end_lat else None,
        "pass_name": r.pass_name,
        "pass_type": r.pass_type,
        "overage": json.loads(r.overage_json) if r.overage_json else [],
        "overage_total": r.overage_total,
        "start_station_address": r.start_station_address,
        "end_station_address": r.end_station_address,
        "legacy_updated_at": r.legacy_updated_at.isoformat() if r.legacy_updated_at else None,
    }


def _serialize_damage(d: VehicleDamage) -> dict:
    parts = json.loads(d.damaged_parts_json) if d.damaged_parts_json else []
    images = json.loads(d.image_urls_json) if d.image_urls_json else []
    reporter = "Customer" if d.customer_id else ("Employee" if d.user_id else "System")
    return {
        "id": d.id,
        "vehicle_id": d.vehicle_id,
        "rental_id": d.rental_id,
        "damaged_parts": parts,
        "title": ", ".join(parts) if parts else "Damage reported",
        "images": images,
        "notes": d.notes,
        "status": d.status,
        "severity": d.severity,
        "reported_by": reporter,
        "reported_by_id": d.customer_id or d.user_id,
        "created_at": d.created_at.isoformat() if d.created_at else None,
    }


@app.on_event("startup")
async def on_startup():
    await init_db()
    async with engine.begin() as conn:
        try:
            await conn.execute(text("PRAGMA journal_mode=WAL;"))
            await conn.execute(text("PRAGMA synchronous=NORMAL;"))
        except Exception:
            pass
    asyncio.create_task(LegacyFleetSyncer.run_autonomous_loop(broadcast_callback=broadcast_event))
    logging.info("✅ Background sync task created.")


@app.get("/healthz", status_code=status.HTTP_200_OK, tags=["Probes"])
async def health_check():
    return {"status": "HEALTHY", "service": "joco-os-core", "timestamp": datetime.utcnow().isoformat()}


class LoginRequest(BaseModel):
    username: str
    password: str
    role: Optional[str] = "admin"


@app.post("/api/v1/auth/token", status_code=status.HTTP_200_OK, tags=["Auth"])
async def login_for_access_token(credentials: LoginRequest):
    token = create_access_token(username=credentials.username, role=credentials.role)
    return {"access_token": token, "token_type": "bearer", "expires_in_hours": 12}


@app.get("/api/v1/stream", tags=["Stream"])
async def event_stream(request: Request):
    queue = asyncio.Queue(maxsize=50)
    subscribers.add(queue)

    async def sse_generator():
        try:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    data = await asyncio.wait_for(queue.get(), timeout=1.0)
                    yield data
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        except (asyncio.CancelledError, GeneratorExit):
            pass
        finally:
            subscribers.discard(queue)

    return StreamingResponse(sse_generator(), media_type="text/event-stream")


class OptimizeRouteRequest(BaseModel):
    vehicle_type: str = "UHAUL"
    associate_name: str = "Risheet"
    start_lat: float = 40.7525
    start_lng: float = -73.9965
    initial_warehouse_stock: int = 15
    max_lifts: int = 30
    custom_max_lifts: Optional[int] = None


@app.post("/api/v1/dispatch/optimize-route", status_code=status.HTTP_200_OK, tags=["Dispatch"])
async def generate_optimized_dispatch_route(req: OptimizeRouteRequest, db: AsyncSession = Depends(get_db)):
    effective_lifts = req.custom_max_lifts if req.custom_max_lifts is not None else req.max_lifts
    capacity_map = {"TRUCK": 24, "UHAUL": 11, "VAN": 9}
    v_cap = capacity_map.get(req.vehicle_type.upper(), 24)

    return await ShiftDispatchOptimizer.generate_shift_manifest(
        db=db,
        associate_name=req.associate_name,
        vehicle_type=req.vehicle_type,
        start_lat=req.start_lat,
        start_lng=req.start_lng,
        max_lifts=effective_lifts,
        vehicle_capacity=v_cap,
        initial_warehouse_stock=req.initial_warehouse_stock
    )


@app.get("/api/v1/fleet/misplaced", response_model=List[SpatialClassification], status_code=status.HTTP_200_OK, tags=["Spatial"])
async def get_misplaced_bikes(db: AsyncSession = Depends(get_db)):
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
        if b.dock_status != "DOCKED" and not b.is_in_rental and not b.in_custody_of:
            classification = SpatialIntelligenceEngine.classify_bike_position(
                bike_name=b.name,
                dock_status=b.dock_status,
                lat=float(b.last_lat) if b.last_lat else None,
                lng=float(b.last_lng) if b.last_lng else None,
                stations=geofences
            )
            if classification.classification in ["MISPLACED", "PROXIMITY_DUMPED"]:
                misplaced_list.append(classification)
    return misplaced_list


@app.post("/api/v1/ingress/slack", status_code=status.HTTP_200_OK, tags=["Ingress"])
async def handle_slack_webhook(payload: SlackEventPayload, db: AsyncSession = Depends(get_db)):
    # Idempotency: Slack may redeliver the same event; ignore duplicates.
    existing = await db.execute(
        select(RawFieldLog.id).where(RawFieldLog.slack_msg_id == payload.client_msg_id)
    )
    if existing.scalar_one_or_none() is not None:
        return {"status": "ignored", "reason": "duplicate client_msg_id"}

    ast = await FieldMessageParser.parse_text_async(payload.text, payload.photo_url)
    res = await db.execute(
        select(Station)
        .options(selectinload(Station.ports))
        .where(Station.id == ast.station_id)
    )
    station = res.scalar_one_or_none()
    if not station:
        raise HTTPException(status_code=404, detail="Station not found")

    station.last_human_audit_count = ast.functional_deployed
    station.last_human_audit_ext = ast.service_external
    station.last_human_audit_at = datetime.utcnow()
    if ast.photo_url:
        station.last_audit_photo_url = ast.photo_url

    db.add(RawFieldLog(
        slack_msg_id=payload.client_msg_id,
        route_thread_id=payload.route_thread_id,
        associate_name=payload.user_name,
        station_id=station.id,
        raw_text=payload.text,
        parsed_payload=ast.model_dump()
    ))
    await db.commit()
    await broadcast_event("STATION_UPDATED", build_station_bff_response(station))
    return {"status": "committed", "station_id": station.id}


@app.post("/api/v1/ingress/legacy-stream", status_code=status.HTTP_200_OK, tags=["Ingress"])
async def handle_legacy_stream_ingress(request: Request, db: AsyncSession = Depends(get_db)):
    payload = await request.json()
    v_list = payload if isinstance(payload, list) else (
        payload.get("data") or payload.get("vehicles") or payload.get("content") or []
    )
    if not v_list and "id" in payload:
        v_list = [payload]

    result = await process_legacy_batch(v_list, db)
    if result.get("total_synced", 0) > 0:
        await broadcast_event("FLEET_SYNCED", {
            "upserted": result.get("total_synced"),
            "timestamp": datetime.utcnow().isoformat()
        })
    return result


@app.post("/api/v1/sync/offline-batch", status_code=status.HTTP_200_OK, tags=["Sync"])
async def sync_offline_batch(batch: BatchOfflineSyncRequest):
    result = await OfflineCRDTReconciler.process_offline_batch(batch)
    await broadcast_event("OFFLINE_SYNC", result.model_dump(mode="json"))
    return result


@app.post("/api/v1/bikes/dock", status_code=status.HTTP_200_OK, tags=["Fleet"])
async def dock_bike(req: BikeDockActionRequest, db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(Bike).where(Bike.name == req.bike_name))
    bike = res.scalar_one_or_none()
    if not bike:
        raise HTTPException(status_code=404, detail="Bike not found")

    bike.station_id = req.station_id
    bike.port_id = req.port_id
    bike.dock_status = "DOCKED"
    bike.in_custody_of = None
    bike.is_locally_pinned = True
    bike.local_override_source = "FIELD_DOCK"
    bike.local_override_reason = f"Docked at station {req.station_id}"
    bike.last_status_override_at = datetime.utcnow()
    bike.last_docked_at = datetime.utcnow()
    bike.is_available = compute_is_available(bike)
    bike.updated_at = datetime.utcnow()

    await db.commit()
    await broadcast_event("BIKE_DOCKED", {"bike": bike.name, "station_id": req.station_id})
    return {"status": "docked", "bike": bike.name, "station_id": req.station_id}


@app.post("/api/v1/simulate/customer-rental", status_code=status.HTTP_200_OK, tags=["Simulation"])
async def simulate_customer_rental(station_id: int = 133, db: AsyncSession = Depends(get_db)):
    res = await db.execute(
        select(Bike)
        .where(Bike.station_id == station_id, Bike.is_available.is_(True))
        .limit(1)
    )
    bike = res.scalar_one_or_none()
    if not bike:
        raise HTTPException(status_code=404, detail="No rentable bike at this station")

    bike.is_in_rental = True
    bike.rental_state = "in-trip"
    bike.dock_status = "UNDOCKED"
    bike.station_id = None
    bike.is_available = compute_is_available(bike)
    bike.updated_at = datetime.utcnow()

    await db.commit()
    await broadcast_event("RENTAL_STARTED", {"bike": bike.name, "station_id": station_id})
    return {"status": "rental_started", "bike": bike.name}


@app.post("/api/v1/maintenance/tickets", response_model=MaintenanceTicketResponse, status_code=status.HTTP_201_CREATED, tags=["Maintenance"])
async def create_maintenance_ticket(ticket_in: MaintenanceTicketCreate, db: AsyncSession = Depends(get_db)):
    b_res = await db.execute(select(Bike).where(Bike.name == ticket_in.bike_name))
    bike = b_res.scalar_one_or_none()
    if not bike:
        raise HTTPException(status_code=404, detail="Bike not found")

    new_state = ticket_in.set_status_to.upper()
    ticket = MaintenanceTicket(
        bike_id=bike.id,
        bike_name=bike.name,
        mechanic_name=ticket_in.mechanic_name,
        fix_type=ticket_in.fix_type.upper(),
        parts_replaced=ticket_in.parts_replaced,
        notes=ticket_in.notes,
        status_before=bike.service_state_code,
        status_after=new_state
    )
    db.add(ticket)

    bike.service_state_code = new_state
    bike.is_locally_pinned = True
    bike.local_override_source = f"MECHANIC_{ticket_in.mechanic_name.upper()}"
    bike.local_override_reason = f"{ticket_in.fix_type}: {ticket_in.parts_replaced or 'Repaired'}"
    bike.last_status_override_at = datetime.utcnow()
    bike.is_available = compute_is_available(bike)
    bike.updated_at = datetime.utcnow()

    await db.commit()
    await db.refresh(ticket)
    await broadcast_event("REPAIR_INGESTED", {"bike": bike.name, "state": bike.service_state_code})
    return ticket


@app.get("/api/v1/maintenance/recent", response_model=List[MaintenanceTicketResponse], tags=["Maintenance"])
async def get_recent_maintenance_tickets(db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(MaintenanceTicket)
        .order_by(desc(MaintenanceTicket.created_at))
        .limit(50)
    )
    return result.scalars().all()


@app.post("/api/v1/bikes/{bike_name}/status", status_code=status.HTTP_200_OK, tags=["Fleet"])
async def update_bike_status(bike_name: str, update: BikeStatusUpdateRequest, db: AsyncSession = Depends(get_db)):
    state_code = update.service_state_code.upper()
    res = await db.execute(select(Bike).where(Bike.name == bike_name))
    bike = res.scalar_one_or_none()
    if not bike:
        raise HTTPException(status_code=404, detail="Bike not found")

    bike.service_state_code = state_code
    bike.is_locally_pinned = True
    bike.local_override_source = "SUPERVISOR_OVERRIDE"
    bike.local_override_reason = update.mechanic_notes or "Direct table override"
    bike.last_status_override_at = datetime.utcnow()
    bike.is_available = compute_is_available(bike)
    bike.updated_at = datetime.utcnow()

    await db.commit()
    await broadcast_event("BIKE_UPDATED", {"bike": bike_name, "state": state_code})
    return {"status": "state_updated", "bike": bike_name, "new_service_state": state_code}


@app.get("/api/v1/vehicles", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_vehicles(db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(Bike).order_by(Bike.updated_at.desc()))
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
            "dock_status": b.dock_status,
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
    return vehicles_output


@app.get("/api/v1/stations", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_all_stations_bff(
    branch_id: Optional[int] = 1,
    all_branches: bool = False,
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Station).options(selectinload(Station.ports))
    if not all_branches and branch_id is not None:
        stmt = stmt.where(Station.branch_id == branch_id)
    result = await db.execute(stmt)
    stations = result.scalars().all()

    all_bikes = (await db.execute(select(Bike))).scalars().all()
    bikes_by_port, bikes_by_station = _build_bike_index(stations, all_bikes)

    return [
        _build_station_payload(s, bikes_by_station.get(s.id, []), bikes_by_port)
        for s in stations
    ]


@app.get("/api/v1/branches", status_code=status.HTTP_200_OK, tags=["BFF"])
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


@app.get("/api/v1/stations/{station_id}", status_code=status.HTTP_200_OK, tags=["BFF"])
async def get_station_bff(station_id: int, db: AsyncSession = Depends(get_db)):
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


@app.get("/api/v1/fleet/rentable-summary", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_rentable_summary(db: AsyncSession = Depends(get_db)):
    """Reconcile rentable bikes against physical dock occupancy.

    A bike is 'confirmed' only when its own port_id points at a station port
    whose state is OCCUPIED. Rentable bikes that fail that test are reported
    with a reason rather than silently dropped.
    """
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
    return {
        "rentable": rentable,
        "confirmed_at_occupied_dock": confirmed,
        "not_confirmed": rentable - confirmed,
        "breakdown": {
            "linked_to_vacant_port": vacant_port,
            "no_port_id": no_port,
            "port_not_in_inventory": dangling_port,
        },
        "bikes": unconfirmed,
    }


_COLLECT_TO_RE = re.compile(r"\bto\s+collect\b", re.IGNORECASE)
_COLLECT_ACTOR_RE = re.compile(r"##([^#]+)##\(user:(\d+)\)")


@app.get("/api/v1/fleet/collect-events", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_collect_events(db: AsyncSession = Depends(get_db)):
    """For each COLLECT bike, the latest SERVICE_STATE_UPDATED event that moved
    it *to* Collect — i.e. when support flagged it and who did it. The event
    stream is the only source for this; it is not on the vehicle payload."""
    bikes = (await db.execute(select(Bike))).scalars().all()
    collect_ids = [
        b.id for b in bikes
        if (b.service_state_code or "").upper() == "COLLECT"
        or (b.legacy_service_state_code or "").upper() == "COLLECT"
    ]
    if not collect_ids:
        return {"events": {}}

    rows = (await db.execute(
        select(FleetEvent)
        .where(
            FleetEvent.entity_id.in_([str(i) for i in collect_ids]),
            FleetEvent.event_type == "SERVICE_STATE_UPDATED",
            FleetEvent.payload.like("%Collect%"),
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
        if not _COLLECT_TO_RE.search(message):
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
    return {"events": keyed}


_LOW_BATT_RE = re.compile(r"battery low \((\d+)%\)", re.IGNORECASE)


@app.get("/api/v1/fleet/low-battery-events", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_low_battery_events(db: AsyncSession = Depends(get_db)):
    """For each currently low-battery bike, the latest VEHICLE_LOW_BATTERY event —
    i.e. when it last reported low and the % it reported then. System event, so
    there is no human actor."""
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
    return {"events": keyed}


@app.get("/api/v1/audit/summary", status_code=status.HTTP_200_OK, tags=["Audit"])
async def get_audit_summary(db: AsyncSession = Depends(get_db)):
    run = (await db.execute(
        select(AuditRun)
        .where(AuditRun.finished_at.isnot(None))
        .order_by(AuditRun.id.desc())
        .limit(1)
    )).scalar_one_or_none()
    if not run:
        return {"has_run": False}
    drift_rows = (await db.execute(
        select(AuditFinding)
        .where(AuditFinding.classification == "DRIFT")
        .order_by(AuditFinding.created_at.desc())
        .limit(100)
    )).scalars().all()
    match_pct = round((run.matches / run.fields_checked) * 100, 2) if run.fields_checked else None
    return {
        "has_run": True,
        "run_id": run.id,
        "scope": run.scope,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
        "fields_checked": run.fields_checked,
        "matches": run.matches,
        "stale": run.stale,
        "drift": run.drift,
        "intentional": run.intentional,
        "match_pct": match_pct,
        "drift_findings": [
            {
                "entity_type": f.entity_type,
                "entity_id": f.entity_id,
                "entity_name": f.entity_name,
                "field": f.field,
                "local_value": f.local_value,
                "legacy_value": f.legacy_value,
                "detail": f.detail,
                "created_at": f.created_at.isoformat() if f.created_at else None,
            }
            for f in drift_rows
        ],
    }


@app.get("/api/v1/audit/findings", status_code=status.HTTP_200_OK, tags=["Audit"])
async def get_audit_findings(
    classification: Optional[str] = None,
    limit: int = 200,
    db: AsyncSession = Depends(get_db),
):
    stmt = select(AuditFinding).order_by(AuditFinding.created_at.desc()).limit(min(limit, 500))
    if classification:
        stmt = stmt.where(AuditFinding.classification == classification.upper())
    rows = (await db.execute(stmt)).scalars().all()
    return [
        {
            "id": f.id, "entity_type": f.entity_type, "entity_id": f.entity_id,
            "entity_name": f.entity_name, "field": f.field,
            "local_value": f.local_value, "legacy_value": f.legacy_value,
            "classification": f.classification, "detail": f.detail,
            "created_at": f.created_at.isoformat() if f.created_at else None,
        }
        for f in rows
    ]


@app.post("/api/v1/audit/run", status_code=status.HTTP_200_OK, tags=["Audit"])
async def trigger_audit(
    scope: str = "ALL",
    bike_limit: int = 90,
    db: AsyncSession = Depends(get_db),
):
    return await AuditEngine.run(db, scope=scope.upper(), bike_limit=min(max(bike_limit, 1), 300))


@app.get("/api/v1/audit/bike/{bike_id}", status_code=status.HTTP_200_OK, tags=["Audit"])
async def verify_bike(bike_id: int, db: AsyncSession = Depends(get_db)):
    bike = await db.get(Bike, bike_id)
    if not bike:
        raise HTTPException(status_code=404, detail="Bike not found")
    res = await AuditEngine.audit_bike(db, bike)
    return {
        "bike_id": bike_id,
        "name": bike.name,
        "checked": res.get("checked", 0),
        "findings": res.get("findings", []),
        "error": res.get("error"),
    }


@app.get("/api/v1/rentals/active", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_active_rentals(db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Rental).where(Rental.status == "ACTIVE").order_by(desc(Rental.started_at))
    )
    return [_serialize_rental(r) for r in result.scalars().all()]


@app.get("/api/v1/rentals", status_code=status.HTTP_200_OK, tags=["Rentals"])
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


@app.get("/api/v1/rentals/{rental_id}", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_rental(rental_id: int, db: AsyncSession = Depends(get_db)):
    rental = await db.get(Rental, rental_id)
    if not rental:
        raise HTTPException(status_code=404, detail="Rental not found")
    data = _serialize_rental(rental)
    track = await db.get(RentalTrack, rental_id)
    data["polyline"] = track.polyline if track else None
    return data


@app.get("/api/v1/vehicles/{bike_id}/rentals", status_code=status.HTTP_200_OK, tags=["Rentals"])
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


@app.get("/api/v1/vehicles/{bike_id}/damages", status_code=status.HTTP_200_OK, tags=["Damages"])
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


@app.post("/api/v1/admin/sync-damages", tags=["Admin"])
async def admin_sync_damages(max_vehicles: int = 200, db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.sync_all_damages(db, max_vehicles)


@app.post("/api/v1/admin/sync-rentals-delta", tags=["Admin"])
async def admin_sync_rentals_delta(db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.sync_rentals_delta(db)


@app.post("/api/v1/admin/sync-rentals-backfill", tags=["Admin"])
async def admin_sync_rentals_backfill(days: int = 30, db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.sync_rentals_backfill(db, days)


# ============================================================
# 7.b ON-DEMAND VEHICLE DETAIL
# ============================================================
@app.get("/api/v1/vehicles/{bike_id}/detail", status_code=status.HTTP_200_OK, tags=["Fleet"])
async def get_vehicle_detail(bike_id: int, db: AsyncSession = Depends(get_db)):
    url = f"{LegacyConfig.BASE}/vehicles/{bike_id}"
    resp = await request_with_auth_retry("GET", url)
    if resp.status_code != 200:
        raise HTTPException(status_code=resp.status_code, detail="Legacy API error")

    data = resp.json()
    bike_data = data.get("data") if isinstance(data, dict) and "data" in data else data

    stmt = select(Bike).where(Bike.id == bike_id)
    existing = (await db.execute(stmt)).scalar_one_or_none()
    if existing:
        latest = bike_data.get("vehicleLatestState") or {}
        iot_module = bike_data.get("iotModule") or {}

        if iot_module.get("bleKey"):
            existing.ble_key = iot_module.get("bleKey")
        if iot_module.get("bleBroadcastName"):
            existing.ble_broadcast_name = iot_module.get("bleBroadcastName")
        if iot_module.get("firmwareId") is not None:
            existing.firmware_id = iot_module.get("firmwareId")
        iccid = iot_module.get("ICCID")
        if iccid and str(iccid).upper() != "UNKNOWN":
            existing.iccid = iccid
        imei = iot_module.get("IMEI") or bike_data.get("iotIMEI")
        if imei:
            existing.iot_imei = imei

        existing.customer_id = bike_data.get("customerId")
        if bike_data.get("rentalState"):
            existing.rental_state = bike_data.get("rentalState")
        if bike_data.get("address"):
            existing.address = bike_data.get("address")

        if latest.get("portId"):
            existing.port_id = normalize_port_id(latest.get("portId"))
        if latest.get("iotBatteryPct") is not None:
            existing.iot_battery_pct = latest.get("iotBatteryPct")
        if latest.get("speed") is not None:
            existing.speed_kmh = latest.get("speed")
        if latest.get("isBatteryLocked") is not None:
            existing.is_battery_locked = latest.get("isBatteryLocked")
        if isinstance(latest.get("isLocked"), bool):
            existing.lock_state = "LOCKED" if latest.get("isLocked") else "UNLOCKED"
        if latest.get("batteryPct") is not None:
            existing.battery_pct = latest.get("batteryPct")

        raw_mileage = latest.get("totalMileage")
        if raw_mileage is None:
            raw_mileage = bike_data.get("odometer")
        if raw_mileage is not None:
            existing.odometer_km = round(float(raw_mileage) / 1000.0, 2)

        latest_pos = latest.get("position") or {}
        if latest_pos.get("lat") is not None and latest_pos.get("lon") is not None:
            existing.last_lat = float(latest_pos["lat"])
            existing.last_lng = float(latest_pos["lon"])
        else:
            pos = bike_data.get("position") or {}
            coords = pos.get("coordinates") if isinstance(pos, dict) else None
            if coords and len(coords) >= 2:
                existing.last_lng = float(coords[0])
                existing.last_lat = float(coords[1])

        if bike_data.get("isOnline") is not None:
            existing.is_online = bool(bike_data.get("isOnline"))

        for attr, key in [
            ("last_docked_at", "lastDocked"),
            ("last_locked_at", "lastLockedAt"),
            ("last_moved_at", "lastMovedAt"),
        ]:
            ts = latest.get(key)
            if ts:
                try:
                    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                    setattr(existing, attr, dt.replace(tzinfo=None))
                except Exception:
                    pass

        await db.commit()

    return bike_data


# ============================================================
# 7.c BIKE ACTIVITY STREAM
# ============================================================
@app.get("/api/v1/vehicles/{bike_id}/activity", status_code=status.HTTP_200_OK, tags=["Fleet"])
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

    return {"bike_id": bike_id, "total_events": len(timeline), "timeline": timeline}


# ============================================================
# 8. ADMIN ENDPOINTS
# ============================================================
@app.post("/api/v1/admin/sync-history/{bike_id}")
async def sync_bike_history(bike_id: int, days_back: int = 1, db: AsyncSession = Depends(get_db)):
    result = await LegacyFleetSyncer.sync_rental_history(db, bike_id, days_back)
    return result


@app.post("/api/v1/admin/sync-all-histories")
async def sync_all_histories(days_back: int = 1, db: AsyncSession = Depends(get_db)):
    result = await LegacyFleetSyncer.sync_all_rental_histories(db, days_back)
    return result


@app.post("/api/v1/admin/force-vehicle-sync")
async def force_vehicle_sync(db: AsyncSession = Depends(get_db)):
    try:
        await LegacyFleetSyncer._sync_all_vehicles(db)
        return {"status": "Full vehicle sync completed successfully"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/v1/admin/recalculate-availability")
async def recalculate_availability(db: AsyncSession = Depends(get_db)):
    from app.services.reconciler import reconcile_bike
    result = await db.execute(select(Bike))
    bikes = result.scalars().all()
    count = 0
    for bike in bikes:
        await reconcile_bike(bike)
        count += 1
    await db.commit()
    return {"status": f"Recalculated is_available for {count} bikes"}