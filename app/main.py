# app/main.py
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, Depends, HTTPException, status, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, text, desc, func, or_, cast, String
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import selectinload
from datetime import datetime, timedelta
from typing import List, Optional
from pydantic import BaseModel
import asyncio
import httpx
import logging

from app.observability import RequestLogMiddleware, configure_logging  # noqa: E402

configure_logging()

from app.services.api_shared import (  # noqa: E402
    broadcast_event,
    subscribers,
    serialize_rental as _serialize_rental,
)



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

app.add_middleware(RequestLogMiddleware)

api_logger = logging.getLogger("joco.api")


@app.exception_handler(OperationalError)
async def _db_error_handler(request: Request, exc: OperationalError):
    message = str(exc).lower()
    if "database is locked" in message or "table is locked" in message:
        return JSONResponse(
            status_code=503,
            content={"error": "database_busy", "detail": "The mirror database is busy; retry shortly."},
        )
    api_logger.error(f"Database error: {exc}", exc_info=True)
    return JSONResponse(status_code=500, content={"error": "database_error"})


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    api_logger.exception(f"Unhandled error on {request.method} {request.url.path}")
    return JSONResponse(status_code=500, content={"error": "internal_error"})

from app.database import get_db, engine, init_db, AsyncSessionLocal
from app.config import settings
from app.models import (
    Station, RawFieldLog, Bike, MaintenanceTicket, Customer, Rental
)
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
)
from app.services.runtime_options import load as load_runtime_options, get_options
from app.services.optimizer import ShiftDispatchOptimizer
from app.services.route_text import format_slack_route
from app.services.crdt_sync import OfflineCRDTReconciler, BatchOfflineSyncRequest
from app.services.trip_watch import (
    generate_trip_report,
    get_latest_trip_report,
    prune_trip_reports,
)
from app.security import create_access_token
from app.routers.parity import router as parity_router, get_fleet_parity_audit
from app.routers.station_logs import router as station_logs_router
from app.routers.ops import router as ops_router, metrics_router
from app.routers.insights import router as insights_router
from app.routers.admin import router as admin_router
from app.routers.rentals import router as rentals_router
from app.routers.vehicles import router as vehicles_router, get_vehicles
from app.routers.stations import router as stations_router, get_all_stations_bff, get_branches
from app.routers.fleet import (
    router as fleet_router,
    get_misplaced_bikes,
    get_rentable_summary,
    get_collect_events,
    get_flag_queue,
    get_low_battery_events,
)
from app.routers.audit import router as audit_router, get_audit_summary

app.include_router(parity_router)
app.include_router(station_logs_router)
app.include_router(ops_router)
app.include_router(metrics_router)
app.include_router(insights_router)
app.include_router(admin_router)
app.include_router(rentals_router)
app.include_router(vehicles_router)
app.include_router(stations_router)
app.include_router(fleet_router)
app.include_router(audit_router)



@app.on_event("startup")
async def on_startup():
    await init_db()
    async with engine.begin() as conn:
        try:
            await conn.execute(text("PRAGMA journal_mode=WAL;"))
            await conn.execute(text("PRAGMA synchronous=NORMAL;"))
        except Exception:
            pass
    async with AsyncSessionLocal() as _opts_db:
        await load_runtime_options(_opts_db)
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
        opts = get_options()
        every = int(opts.get("warm_cache_seconds", 30))
        if every <= 0:
            await asyncio.sleep(15)
            continue
        if opts.get("warm_cache_only_with_clients", True) and not subscribers:
            await asyncio.sleep(min(every, 5))
            continue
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
        await asyncio.sleep(every)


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






































@app.get("/api/v1/users/count", status_code=status.HTTP_200_OK, tags=["Users"])
async def users_count(db: AsyncSession = Depends(get_db)):
    """Lightweight user count for the sidebar — no per-page rental stats."""
    total = (await db.execute(select(func.count(Customer.id)))).scalar() or 0
    return {"total": total, "synced_total": total}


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
    stmt = stmt.order_by(desc(Customer.updated_at), desc(Customer.id)).limit(limit).offset(offset)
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
























# ============================================================
# 7.b ON-DEMAND VEHICLE DETAIL
# ============================================================


# ============================================================
# 7.c BIKE ACTIVITY STREAM
# ============================================================


# ============================================================
# 7.c2 BIKE TRAIL (Pillar 5, visualised)
# ============================================================




# ============================================================
# 8. ADMIN ENDPOINTS
# ============================================================





