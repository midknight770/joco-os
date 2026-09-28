# app/main.py
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, Depends, HTTPException, status, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, text, desc, func, or_, cast, String
from sqlalchemy.orm import selectinload
from datetime import datetime, timedelta
from typing import List, Optional
from pydantic import BaseModel
import asyncio
import json
import httpx
import logging
import re
import time

logging.basicConfig(level=logging.INFO)

_RESPONSE_CACHE = {}
_CACHE_TTL_SECONDS = 15.0


def _cache_get(key):
    hit = _RESPONSE_CACHE.get(key)
    if hit is not None and (time.time() - hit[0]) < _CACHE_TTL_SECONDS:
        return hit[1]
    return None


def _cache_set(key, value):
    _RESPONSE_CACHE[key] = (time.time(), value)
    return value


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

from app.database import get_db, engine, init_db, AsyncSessionLocal
from app.config import settings
from app.models import (
    Station, RawFieldLog, Bike, StationPort, MaintenanceTicket, FleetEvent,
    Customer, Rental, RentalTrack, VehicleDamage, AuditRun, AuditFinding,
    TripReport, TripReportRow, BikeInsight, StationForecast, FlagSla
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
from app.services.route_text import format_slack_route, derive_station_label
from app.services.spatial_engine import SpatialIntelligenceEngine, StationGeofence, SpatialClassification
from app.services.crdt_sync import OfflineCRDTReconciler, BatchOfflineSyncRequest
from app.services.trip_watch import (
    CALL_OUTCOMES,
    generate_trip_report,
    get_latest_trip_report,
    get_trip_report_history,
    prune_trip_reports,
)
from app.security import get_current_user, create_access_token, SecurityUser
from app.routers.parity import router as parity_router, get_fleet_parity_audit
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
    """Resolve bikes to stations using TWO sources, in priority order:
    1. Dock-side telemetry — `station_ports.vehicle_id` from /stations/{id}
       (authoritative: the dock itself reports which bike is in it).
    2. The bike's own claim — `bikes.port_id` (stale when the bulk feed lags).
    A bike is attributed to a station only via an OCCUPIED port, which keeps
    per-station rentable counts from exceeding physical dock occupancy."""
    port_by_id = {}
    port_to_station = {}
    port_is_occupied = {}
    for station in stations:
        for port in station.ports:
            port_by_id[port.id] = port
            port_to_station[port.id] = station.id
            port_is_occupied[port.id] = (port.state == "OCCUPIED")

    bike_by_id = {b.id: b for b in all_bikes}

    bikes_by_port = {}
    bikes_by_station = {}
    seen_ports = set()

    def _attribute(port, bike):
        if port.id in bikes_by_port:
            return
        bikes_by_port[port.id] = bike
        if port_is_occupied.get(port.id) and port.id not in seen_ports:
            seen_ports.add(port.id)
            station_id = port_to_station.get(port.id)
            if station_id is not None:
                bikes_by_station.setdefault(station_id, []).append(bike)

    for station in stations:
        for port in station.ports:
            if port.vehicle_id and port.vehicle_id in bike_by_id:
                _attribute(port, bike_by_id[port.vehicle_id])

    for bike in all_bikes:
        if not bike.port_id:
            continue
        port = port_by_id.get(bike.port_id)
        if port is not None:
            _attribute(port, bike)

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
            "is_rentable": False,
            # Dock-side telemetry (from /stations/{id} vehicleLatestState)
            "vehicle_id": port.vehicle_id,
            "vehicle_name": port.vehicle_name,
            "port_battery_pct": port.battery_pct,
            "iot_battery_pct": port.iot_battery_pct,
            "is_charging": port.is_charging,
            "is_docked": port.is_docked,
            "last_docked_at": port.last_docked_at.isoformat() if port.last_docked_at else None,
            "telemetry_updated_at": port.telemetry_updated_at.isoformat() if port.telemetry_updated_at else None,
        }
        bike = bikes_by_port.get(port.id)
        if port.state == "OCCUPIED" and bike is not None:
            p_data["bike_id"] = bike.id
            p_data["bike_name"] = bike.name
            p_data["bike_battery"] = bike.battery_pct
            p_data["bike_state"] = bike.service_state_code
            p_data["is_rentable"] = bike.is_available
        elif bike is None and port.vehicle_name:
            # Telemetry knows the bike even when the bike row's own port claim
            # is stale — surface it so the drawer matches legacy.
            p_data["bike_name"] = port.vehicle_name
            p_data["bike_battery"] = port.battery_pct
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
    asyncio.create_task(_warm_heavy_caches())
    asyncio.create_task(_trip_watch_loop())
    asyncio.create_task(_insights_loop())
    logging.info("✅ Background sync task created")


async def _insights_loop():
    """Rebuild the derived insight layer: bike states/SLA every 90s, station
    forecasts every 4th pass (~6 min). Keeps the hot read path cheap."""
    from app.services.insights import refresh_insights

    await asyncio.sleep(20)  # let the first sync land
    runs = 0
    while True:
        try:
            async with AsyncSessionLocal() as db:
                await refresh_insights(db, forecasts=(runs % 4 == 0))
        except Exception:
            logging.exception("Insights refresh failed")
        runs += 1
        await asyncio.sleep(90)


async def _trip_watch_loop():
    """Snapshot the 6-hour recovery report at fixed 6h boundaries (local clock):
    06:00 / 12:00 / 18:00 / 00:00 — same cadence as the WhatsApp report."""
    from datetime import timedelta as _td

    try:
        async with AsyncSessionLocal() as db:
            latest = await get_latest_trip_report(db)
            stale = (
                latest is None
                or latest["report"]["generated_at"] is None
                or (datetime.utcnow() - datetime.fromisoformat(latest["report"]["generated_at"]))
                > timedelta(hours=6)
            )
            if stale:
                # Catch-up after downtime: never let the 6h report go stale just
                # because the app was off when a boundary passed.
                await generate_trip_report(db, trigger="catchup")
            await prune_trip_reports(db, keep=40)
    except Exception:
        logging.exception("Trip Watch bootstrap snapshot failed")

    while True:
        now = datetime.now()
        next_hour = (now.hour // 6 + 1) * 6
        if next_hour >= 24:
            nxt = (now + _td(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        else:
            nxt = now.replace(hour=next_hour, minute=0, second=0, microsecond=0)
        await asyncio.sleep(max(1.0, (nxt - now).total_seconds()))
        try:
            async with AsyncSessionLocal() as db:
                await generate_trip_report(db, trigger="scheduled")
                await prune_trip_reports(db, keep=40)
        except Exception:
            logging.exception("Trip Watch snapshot failed")


async def _warm_heavy_caches():
    while True:
        try:
            async with AsyncSessionLocal() as db:
                await get_vehicles(db)
                await get_all_stations_bff(1, False, db)
                await get_misplaced_bikes(db)
                await get_recent_maintenance_tickets(db)
                await get_fleet_parity_audit(db)
                await get_rentable_summary(db)
                await get_collect_events(db)
                await get_low_battery_events(db)
                await get_flag_queue(db)
                await get_audit_summary(db)
                await get_branches(db)
        except Exception:
            pass
        await asyncio.sleep(6)


@app.get("/healthz", status_code=status.HTTP_200_OK, tags=["Probes"])
async def health_check():
    return {"status": "HEALTHY", "service": "joco-os-core", "timestamp": datetime.utcnow().isoformat()}


@app.get("/readyz", status_code=status.HTTP_200_OK, tags=["Probes"])
async def readiness_check(db: AsyncSession = Depends(get_db)):
    try:
        await asyncio.wait_for(db.execute(text("SELECT 1")), timeout=2.0)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"DB not ready: {e}",
        )
    return {
        "status": "READY",
        "service": "joco-os-core",
        "timestamp": datetime.utcnow().isoformat(),
    }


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
    mode: str = "collect"                 # collect | both | deploy
    warehouse_stock: int = 0
    max_legs: int = 4
    # legacy fields kept for backward compatibility
    initial_warehouse_stock: Optional[int] = None
    max_lifts: Optional[int] = None
    custom_max_lifts: Optional[int] = None


@app.post("/api/v1/dispatch/optimize-route", status_code=status.HTTP_200_OK, tags=["Dispatch"])
async def generate_optimized_dispatch_route(req: OptimizeRouteRequest, db: AsyncSession = Depends(get_db)):
    capacity_map = {"TRUCK": 24, "UHAUL": 11, "VAN": 9}
    v_cap = capacity_map.get(req.vehicle_type.upper(), 24)
    stock = req.warehouse_stock
    if not stock and req.initial_warehouse_stock is not None:
        stock = req.initial_warehouse_stock

    result = await ShiftDispatchOptimizer.generate_shift_manifest(
        db=db,
        associate_name=req.associate_name,
        vehicle_type=req.vehicle_type,
        start_lat=req.start_lat,
        start_lng=req.start_lng,
        mode=req.mode,
        warehouse_stock=stock,
        vehicle_capacity=v_cap,
        max_legs=max(1, min(req.max_legs, 12)),
    )
    result["slack_route"] = format_slack_route(
        result,
        associate=req.associate_name,
        vehicle_type=req.vehicle_type,
        initial_stock=stock,
    )
    return result


class SlackRouteSend(BaseModel):
    text: str
    associate_name: Optional[str] = None


@app.post("/api/v1/dispatch/slack-route", status_code=status.HTTP_200_OK, tags=["Dispatch"])
async def send_slack_route(body: SlackRouteSend):
    """Post a route to the field-team Slack channel (optional integration).

    Requires SLACK_BOT_TOKEN + SLACK_ROUTES_CHANNEL in .env. This writes to
    Slack only — never to the legacy fleet API."""
    token = getattr(settings, "SLACK_BOT_TOKEN", None)
    channel = getattr(settings, "SLACK_ROUTES_CHANNEL", None)
    if not token or not channel:
        raise HTTPException(
            status_code=400,
            detail=(
                "Slack posting is not configured. Set SLACK_BOT_TOKEN and "
                "SLACK_ROUTES_CHANNEL in .env, or use Copy for Slack."
            ),
        )
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="Route text is empty")

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                "https://slack.com/api/chat.postMessage",
                headers={"Authorization": f"Bearer {token}"},
                json={"channel": channel, "text": body.text},
            )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Slack request failed: {e}")

    data = {}
    try:
        data = resp.json()
    except Exception:
        pass
    if not data.get("ok"):
        raise HTTPException(status_code=502, detail=f"Slack error: {data.get('error') or resp.status_code}")

    await broadcast_event("ROUTE_POSTED", {
        "associate": body.associate_name,
        "channel": channel,
        "ts": data.get("ts"),
    })
    return {"status": "sent", "channel": data.get("channel"), "ts": data.get("ts")}


@app.get("/api/v1/fleet/misplaced", status_code=status.HTTP_200_OK, tags=["Spatial"])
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
        if (b.legacy_dock_status or "").upper() != "ADMIN_DOCKED":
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
    cached = _cache_get("vehicles")
    if cached is not None:
        return cached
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


@app.get("/api/v1/stations", status_code=status.HTTP_200_OK, tags=["BFF"])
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


@app.get("/api/v1/docks/summary", status_code=status.HTTP_200_OK, tags=["BFF"])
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


@app.get("/api/v1/fleet/rentable-summary", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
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


_COLLECT_TO_RE = re.compile(r"\bto\s+collect\b", re.IGNORECASE)
_COLLECT_ACTOR_RE = re.compile(r"##([^#]+)##\(user:(\d+)\)")
_STATE_CHANGE_RE = re.compile(
    r"updated service state of .*?\sfrom\s(.+?)\sto\s(.+?)\s*$", re.IGNORECASE
)

# Support-set service states that constitute an open retrieval flag.
# Collect / Service On Site / Inspect are three distinct support workflows.
FLAG_TARGET_STATES = {
    "COLLECT": "Collect",
    "SERVICE_ON_SITE": "Service On Site",
    "INSPECT": "Inspect",
}
FLAG_LABELS = {
    "COLLECT": "Collect",
    "SERVICE_ON_SITE": "Service On Site",
    "INSPECT": "Inspect",
    "ADMIN_DOCK": "Admin Dock",
}
FLAG_FRESH_HOURS = 1
FLAG_URGENCY_AGE_WEIGHT = 0.6
FLAG_URGENCY_BATTERY_WEIGHT = 0.4


@app.get("/api/v1/fleet/collect-events", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def get_collect_events(db: AsyncSession = Depends(get_db)):
    """For each COLLECT bike, the latest SERVICE_STATE_UPDATED event that moved
    it *to* Collect — i.e. when support flagged it and who did it. The event
    stream is the only source for this; it is not on the vehicle payload."""
    cached = _cache_get("collect-events")
    if cached is not None:
        return cached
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
    return _cache_set("collect-events", {"events": keyed})


@app.get("/api/v1/fleet/flag-queue", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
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
        if b.dock_status in ("DOCKED", "DOCKED_UNASSIGNED") and b.station_id in station_coords:
            return station_coords[b.station_id]
        if b.last_lat is not None and b.last_lng is not None:
            return (float(b.last_lat), float(b.last_lng))
        return (None, None)

    def location_for(b):
        if b.dock_status == "DOCKED" and b.station_id:
            return f"Station #{b.station_id}"
        if (b.legacy_dock_status or "").upper() == "ADMIN_DOCKED":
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
        if local == "COLLECT" or legacy == "COLLECT":
            states.append("COLLECT")
        if local == "SERVICE_ON_SITE" or legacy == "SERVICE_ON_SITE":
            states.append("SERVICE_ON_SITE")
        if local == "INSPECT" or legacy == "INSPECT":
            states.append("INSPECT")
        if states:
            service_flags[b.id] = states
        if (b.legacy_dock_status or "").upper() == "ADMIN_DOCKED":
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
        low_batt = batt is not None and batt < 20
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
            "corroborated": bool((batt is not None and batt < 20) or b.is_online is False),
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


@app.post("/api/v1/fleet/flag-queue/refresh-positions", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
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
            or (b.legacy_dock_status or "").upper() == "ADMIN_DOCKED"
        )

    flagged = [b for b in bikes if _flagged(b)]
    undocked = [b for b in flagged if b.dock_status not in ("DOCKED", "DOCKED_UNASSIGNED")]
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


@app.get("/api/v1/fleet/trip-watch", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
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


@app.post("/api/v1/fleet/trip-watch/generate", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
async def regenerate_trip_watch(db: AsyncSession = Depends(get_db)):
    """Generate a fresh Trip Watch snapshot on demand (local computation only)."""
    result = await generate_trip_report(db, trigger="manual")
    result["history"] = await get_trip_report_history(db, limit=10)
    return result


@app.patch("/api/v1/fleet/trip-watch/rows/{row_id}", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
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


@app.get("/api/v1/fleet/low-battery-events", status_code=status.HTTP_200_OK, tags=["Fleet Audit"])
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


@app.get("/api/v1/users", status_code=status.HTTP_200_OK, tags=["Users"])
async def list_users(
    search: Optional[str] = None,
    status_filter: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    db: AsyncSession = Depends(get_db),
):
    """Customer/user directory mirroring legacy's Users page, with extra
    telemetry (rental counts, last rental, debt, last login)."""
    limit = min(max(limit, 1), 200)
    filters = []
    if search and search.strip():
        like = f"%{search.strip()}%"
        filters.append(or_(
            Customer.first_name.ilike(like),
            Customer.last_name.ilike(like),
            Customer.email.ilike(like),
            Customer.phone.ilike(like),
            cast(Customer.id, String).ilike(like),
        ))
    if status_filter and status_filter.upper() != "ALL":
        filters.append(func.upper(Customer.account_status) == status_filter.upper())

    count_stmt = select(func.count(Customer.id))
    if filters:
        count_stmt = count_stmt.where(*filters)
    total = (await db.execute(count_stmt)).scalar() or 0

    stmt = select(Customer)
    if filters:
        stmt = stmt.where(*filters)
    stmt = stmt.order_by(desc(Customer.updated_at)).limit(limit).offset(offset)
    customers = (await db.execute(stmt)).scalars().all()

    cust_ids = [c.id for c in customers]
    rental_stats = {}
    if cust_ids:
        rows = (await db.execute(
            select(
                Rental.customer_id,
                func.count(Rental.id),
                func.max(Rental.started_at),
            )
            .where(Rental.customer_id.in_(cust_ids))
            .group_by(Rental.customer_id)
        )).all()
        rental_stats = {cid: (n, last) for cid, n, last in rows}

    items = []
    for c in customers:
        n_rentals, last_rental = rental_stats.get(c.id, (0, None))
        items.append({
            "id": c.id,
            "name": " ".join(x for x in [c.first_name, c.last_name] if x) or None,
            "first_name": c.first_name,
            "last_name": c.last_name,
            "email": c.email,
            "phone": c.phone,
            "account_status": c.account_status,
            "suspension_reason": c.suspension_reason,
            "email_verified": bool(c.email_verified),
            "phone_verified": bool(c.phone_verified),
            "identity_verified": bool(c.identity_verified),
            "identity_verification_status": c.identity_verification_status,
            "home_branch_id": c.home_branch_id,
            "partner_name": c.partner_name,
            "outstanding_debt": c.outstanding_debt,
            "registered_at": c.registered_at.isoformat() if c.registered_at else None,
            "first_rental_started_at": c.first_rental_started_at.isoformat() if c.first_rental_started_at else None,
            "last_login": c.last_login.isoformat() if c.last_login else None,
            "updated_at": c.updated_at.isoformat() if c.updated_at else None,
            "rentals_count": n_rentals,
            "last_rental_at": last_rental.isoformat() if last_rental else None,
        })

    synced_total = (await db.execute(select(func.count(Customer.id)))).scalar() or 0
    return {
        "total": total,
        "synced_total": synced_total,
        "limit": limit,
        "offset": offset,
        "items": items,
    }


@app.get("/api/v1/users/{user_id}", status_code=status.HTTP_200_OK, tags=["Users"])
async def get_user_detail(
    user_id: int,
    refresh: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Full user profile mirroring legacy's detail card, plus rental activity.
    refresh=true pulls the latest /dashboard/customers/{id} first (read-only)."""
    if refresh:
        try:
            await LegacyFleetSyncer.sync_customer_detail(db, user_id)
        except Exception:
            pass

    c = await db.get(Customer, user_id)
    if not c:
        raise HTTPException(status_code=404, detail="User not found")

    stats = (await db.execute(
        select(
            func.count(Rental.id),
            func.max(Rental.started_at),
            func.min(Rental.started_at),
        ).where(Rental.customer_id == user_id)
    )).one()
    rentals_count, last_rental_at, first_rental_at = stats

    rentals = (await db.execute(
        select(Rental)
        .where(Rental.customer_id == user_id)
        .order_by(desc(Rental.started_at))
        .limit(8)
    )).scalars().all()
    bike_ids = {r.bike_id for r in rentals if r.bike_id}
    bikes = {}
    if bike_ids:
        bikes = {
            b.id: b for b in
            (await db.execute(select(Bike).where(Bike.id.in_(list(bike_ids))))).scalars().all()
        }

    recent = []
    for r in rentals:
        b = bikes.get(r.bike_id)
        item = _serialize_rental(r)
        item["bike_name"] = b.name if b else None
        recent.append(item)

    return {
        "id": c.id,
        "name": " ".join(x for x in [c.first_name, c.last_name] if x) or None,
        "first_name": (c.first_name or "").strip() or None,
        "last_name": (c.last_name or "").strip() or None,
        "email": c.email,
        "phone": c.phone,
        "account_status": c.account_status,
        "suspension_reason": c.suspension_reason,
        "suspension_code": c.suspension_code,
        "suspension_notes": c.suspension_notes,
        "email_verified": bool(c.email_verified),
        "phone_verified": bool(c.phone_verified),
        "identity_verified": bool(c.identity_verified),
        "identity_verification_status": c.identity_verification_status,
        "registration_status": c.registration_status,
        "home_branch_id": c.home_branch_id,
        "partner_name": (c.partner_name or "").strip() or None,
        "outstanding_debt": c.outstanding_debt,
        "date_of_birth": c.date_of_birth.isoformat() if c.date_of_birth else None,
        "signed_terms": c.signed_terms,
        "received_helmet_vest": c.received_helmet_vest,
        "notifications_on": bool(c.email_updates) or bool(c.text_updates),
        "email_updates": c.email_updates,
        "text_updates": c.text_updates,
        "commands_blocked": c.commands_blocked,
        "registered_at": c.registered_at.isoformat() if c.registered_at else None,
        "first_rental_started_at": c.first_rental_started_at.isoformat() if c.first_rental_started_at else None,
        "last_login": c.last_login.isoformat() if c.last_login else None,
        "rentals_count": rentals_count or 0,
        "last_rental_at": last_rental_at.isoformat() if last_rental_at else None,
        "first_rental_at": first_rental_at.isoformat() if first_rental_at else None,
        "recent_rentals": recent,
    }


@app.get("/api/v1/rentals/feed", status_code=status.HTTP_200_OK, tags=["Rentals"])
async def get_rentals_feed(limit: int = 50, db: AsyncSession = Depends(get_db)):
    """The latest rentals as they happen: ACTIVE first, then newest starts.
    Enriched with bike name, customer name/email, and a live duration for
    active trips — the supervisor's real-time rentals feed."""
    limit = min(max(limit, 1), 200)
    cache_key = f"rentals-feed:{limit}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    result = await db.execute(
        select(Rental)
        .order_by(desc(Rental.status == "ACTIVE"), desc(Rental.started_at))
        .limit(limit)
    )
    rentals = result.scalars().all()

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

    now = datetime.utcnow()
    items = []
    active_count = 0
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
            active_count += 1
            item["duration_minutes_live"] = (
                int((now - r.started_at).total_seconds() // 60) if r.started_at else None
            )
        else:
            item["duration_minutes_live"] = r.duration_minutes
        items.append(item)

    return _cache_set(cache_key, {
        "active_count": active_count,
        "generated_at": now.isoformat(),
        "items": items,
    })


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
    bike_data = await LegacyFleetSyncer.fetch_vehicle_detail_and_apply(db, bike_id)
    if bike_data is None:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Legacy API error")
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
# 7.d DERIVED INSIGHTS (race-strategy layer)
# ============================================================
from app.services.insights import (  # noqa: E402
    refresh_insights,
    FLAG_SLA_MINUTES,
    FORECAST_HOURS,
    STOCKOUT_THRESHOLD,
)
from collections import defaultdict  # noqa: E402

BELIEVED_STATES = [
    "FLAGGED_COLLECT", "FLAGGED_INSPECT", "FLAGGED_SERVICE_ON_SITE",
    "ADMIN_DOCKED", "IN_TRANSIT", "RENTABLE", "DOCKED_UNRENTABLE",
    "LOST_SUSPECT", "ABANDONED_SUSPECT", "IDLE_UNDOCKED", "OFFLINE", "IDLE",
]


@app.get("/api/v1/insights/bikes", status_code=status.HTTP_200_OK, tags=["Insights"])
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


@app.get("/api/v1/insights/bikes/{bike_id}", status_code=status.HTTP_200_OK, tags=["Insights"])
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


@app.get("/api/v1/insights/fleet", status_code=status.HTTP_200_OK, tags=["Insights"])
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


@app.get("/api/v1/insights/sla", status_code=status.HTTP_200_OK, tags=["Insights"])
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


@app.get("/api/v1/insights/stations/forecast", status_code=status.HTTP_200_OK, tags=["Insights"])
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


@app.post("/api/v1/insights/refresh", status_code=status.HTTP_200_OK, tags=["Insights"])
async def refresh_insights_now(forecasts: bool = True, db: AsyncSession = Depends(get_db)):
    """Recompute the derived layer on demand."""
    return await refresh_insights(db, forecasts=forecasts)


@app.get("/api/v1/replay", status_code=status.HTTP_200_OK, tags=["Insights"])
async def replay_entity(
    entity_type: str = "bike",
    entity_id: str = "",
    hours: int = 24,
    limit: int = 500,
    db: AsyncSession = Depends(get_db),
):
    """Pillar 5 — session replay: chronological event timeline for a bike or
    station over a window, with positions, for scrub-style review."""
    hours = min(max(hours, 1), 24 * 14)
    limit = min(max(limit, 1), 1000)
    since = datetime.utcnow() - timedelta(hours=hours)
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
        "hours": hours,
        "events": len(timeline),
        "positions": len(positions),
        "timeline": timeline,
    }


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