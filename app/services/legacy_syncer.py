# app/services/legacy_syncer.py
import asyncio
import logging
import httpx
import json
import os
from datetime import datetime, timedelta
from typing import List, Dict, Optional
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import func, delete, text, or_, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.future import select
from app.models import (
    Bike, Station, StationPort, FleetEvent,
    Customer, Rental, RentalTrack, SyncState, VehicleDamage
)
from app.database import AsyncSessionLocal, engine, DB_WRITE_LOCK
from app.config import settings
from app.services.runtime_options import get_options
from app.constants import (
    ATTENTION_SERVICE_STATES,
    FLAGGED_SERVICE_STATES,
    RENTABLE_DOCK_STATES,
    RETRIEVE_SERVICE_STATES,
)
from app.services.reconciler import reconcile_bike

logger = logging.getLogger("joco.legacy_syncer")


RENTAL_MAX_AVG_SPEED_KMH = 40.0
RENTAL_MAX_DISTANCE_NO_DURATION_M = 30000


def sane_distance_meters(raw, duration_minutes):
    """Legacy `distanceMeters` is frequently garbage (negative, or thousands of
    km inside one short rental). Accept only distances whose implied average
    speed is physically plausible for an e-bike; otherwise store NULL and let
    the mirror admit it doesn't know."""
    try:
        meters = float(raw)
    except (TypeError, ValueError):
        return None
    if meters < 0:
        return None
    try:
        minutes = float(duration_minutes) if duration_minutes is not None else None
    except (TypeError, ValueError):
        minutes = None
    if minutes and minutes > 0:
        max_meters = minutes * (RENTAL_MAX_AVG_SPEED_KMH * 1000.0 / 60.0)
        return meters if meters <= max_meters else None
    return meters if meters <= RENTAL_MAX_DISTANCE_NO_DURATION_M else None


def normalize_port_id(value):
    """Normalize a legacy port id: drop whitespace/control chars and uppercase.

    Legacy sometimes sends lowercased or corrupted port ids (e.g. 'jc24060586'
    or control characters), which would otherwise fail to match the station
    port inventory. Returns None when nothing usable remains.
    """
    if value is None:
        return None
    text = "".join(ch for ch in str(value) if ch.isprintable() and not ch.isspace())
    return text.upper() or None


# ============================================================
# Token Manager
# ============================================================
class TokenManager:
    def __init__(self):
        self.access_token = None
        self.refresh_token = None
        self.username = os.getenv("LEGACY_API_USERNAME")
        self.password = os.getenv("LEGACY_API_PASSWORD")

    async def login(self) -> bool:
        if not self.username or not self.password:
            logger.error("❌ Username or password not set in .env")
            return False

        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    "https://api.jocofleet.com/api/auth/login",
                    json={"email": self.username, "password": self.password},
                    headers={
                        "Content-Type": "application/json",
                        "Origin": "https://dashboard.jocofleet.com",
                        "Referer": "https://dashboard.jocofleet.com/",
                        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
                    }
                )
                if resp.status_code == 200:
                    data = resp.json()
                    self.access_token = data.get("token")
                    self.refresh_token = data.get("refreshToken")
                    logger.info(f"✅ Login successful! Token length: {len(self.access_token or '')}")
                    return True
                else:
                    logger.error(f"❌ Login failed: {resp.status_code} - {resp.text[:200]}")
                    return False
        except Exception as e:
            logger.error(f"❌ Login error: {e}")
            return False

    async def refresh(self) -> bool:
        if not self.refresh_token:
            logger.warning("No refresh token, re-logging in...")
            return await self.login()
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    "https://api.jocofleet.com/api/auth/refresh-token",
                    json={"refreshToken": self.refresh_token}
                )
                if resp.status_code == 200:
                    data = resp.json()
                    self.access_token = data.get("token")
                    new_refresh = data.get("refreshToken")
                    if new_refresh:
                        self.refresh_token = new_refresh
                    logger.info("✅ Token refreshed successfully")
                    return True
                else:
                    logger.warning(f"Refresh failed: {resp.status_code}, re-logging in...")
                    return await self.login()
        except Exception as e:
            logger.warning(f"Refresh error: {e}, re-logging in...")
            return await self.login()

token_manager = TokenManager()


# ============================================================
# HTTP client with auth retry
# ============================================================
class LegacyConfig:
    BASE = "https://api.jocofleet.com/api"
    TIMEOUT = 30.0

    @classmethod
    def get_headers(cls):
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            "Origin": "https://dashboard.jocofleet.com",
            "Referer": "https://dashboard.jocofleet.com/",
        }
        if token_manager.access_token:
            headers["Authorization"] = f"Bearer {token_manager.access_token}"
        return headers


async def request_with_auth_retry(method, url, **kwargs):
    if str(method).upper() != "GET":
        raise ValueError(
            "The legacy Jocofleet API is strictly read-only: only GET is permitted."
        )
    if not token_manager.access_token:
        if not await token_manager.login():
            return httpx.Response(401, json={"message": "Unauthorized - login failed"})

    headers = kwargs.get("headers", {})
    headers.update(LegacyConfig.get_headers())
    kwargs["headers"] = headers

    async with httpx.AsyncClient(timeout=LegacyConfig.TIMEOUT) as client:
        resp = await client.request(method, url, **kwargs)

    if resp.status_code == 401:
        logger.info("🔑 401 – token expired, attempting refresh...")
        if await token_manager.refresh():
            headers.update(LegacyConfig.get_headers())
            kwargs["headers"] = headers
            async with httpx.AsyncClient(timeout=LegacyConfig.TIMEOUT) as client:
                resp = await client.request(method, url, **kwargs)
        else:
            logger.error("Token refresh failed, giving up.")
    return resp


# ============================================================
# Main Syncer
# ============================================================
class LegacyFleetSyncer:
    VEHICLE_DETAIL_CURSOR = "vehicle_detail_cursor"
    IOT_BACKFILL_CURSOR = "iot_backfill_cursor"
    _cycle_count = 0

    @classmethod
    def _vlog(cls, msg):
        """Routine per-pass logging: debug by default (invisible at LOG_LEVEL=INFO),
        promoted to info when the Developer Options 'verbose sync logs' is on."""
        if get_options().get("verbose_sync_logs"):
            logger.info(msg)
        else:
            logger.debug(msg)

    @classmethod
    async def incremental_sync(cls, db: AsyncSession, broadcast_callback=None):
        """Cheap, high-frequency sync: station dock states, the most recently
        updated vehicles, the rental delta, and active-trip rentals."""
        cls._cycle_count += 1
        opts = get_options()
        every = max(1, int(opts.get("stations_sync_every_cycles", 6)))
        if (cls._cycle_count - 1) % every == 0:
            await cls.sync_stations(db)
        await cls._sync_recent_vehicles(db)
        await cls.sync_rentals_delta(db, broadcast_callback=broadcast_callback)
        await cls.sync_customers_delta(db)
        await cls.sync_customers_backfill(
            db, max_pages=cls.CUSTOMERS_BACKFILL_PAGES_PER_CYCLE
        )
        await cls.sync_active_rentals(
            db,
            max_bikes=max(1, int(getattr(settings, "ACTIVE_RENTAL_SYNC_MAX_BIKES", 10))),
            broadcast_callback=broadcast_callback,
        )
        await cls.sync_event_stream(db, broadcast_callback=broadcast_callback)
        await cls.sync_vehicle_details_sweep(
            db,
            per_run=max(1, int(getattr(settings, "VEHICLE_DETAIL_SYNC_PER_CYCLE", 8))),
        )
        try:
            await cls.sync_rental_pass_prices(db)
        except Exception as e:
            logger.warning(f"Pass price refinement skipped: {e}")

    @classmethod
    async def full_sync(cls, db: AsyncSession, broadcast_callback=None):
        """Full reconciliation sweep so nothing drifts. Runs on an hourly cadence."""
        logger.info("🧭 FULL sync: all vehicles, event stream catch-up, track pruning...")
        await cls._sync_all_vehicles(db)
        try:
            await cls.reconcile_active_rentals(db)
        except Exception as e:
            logger.warning(f"Rental reconcile skipped: {e}")
        await cls.sync_event_stream(db, broadcast_callback=broadcast_callback)
        await cls.sync_station_details_sweep(db)
        await cls.sync_flag_events_sweep(db)
        await cls.sync_customers_backfill(db)
        await cls.prune_rental_tracks(db)
        await cls.prune_fleet_events(db)
        await cls.prune_rentals(db)
        await cls.reclaim_space()
        try:
            from app.services.audit import AuditEngine
            await AuditEngine.run(db, scope="ALL")
            await AuditEngine.prune_findings(db, days=7)
        except Exception as e:
            logger.warning(f"Audit skipped: {e}")
        if broadcast_callback:
            await broadcast_callback("FULL_SYNC_COMPLETE", {"timestamp": datetime.utcnow().isoformat()})

    SYNC_PAUSED_KEY = "sync_paused"

    @classmethod
    async def is_sync_paused(cls, db: AsyncSession) -> bool:
        """Runtime kill-switch for the heavy sync loop. When paused the syncer
        idles (no incremental/full work) but the API keeps serving, so the
        cockpit stays up on real-but-not-refreshing data. Persisted in
        SyncState, so it survives reloads/restarts."""
        return (await cls._get_state(db, cls.SYNC_PAUSED_KEY)) == "1"

    @classmethod
    async def set_sync_paused(cls, db: AsyncSession, paused: bool) -> None:
        await cls._set_state(db, cls.SYNC_PAUSED_KEY, "1" if paused else "0")
        logger.warning("⏸  Sync PAUSED (API still serving)" if paused else "▶️  Sync RESUMED")

    @classmethod
    async def run_autonomous_loop(cls, broadcast_callback=None):
        if not bool(getattr(settings, "LEGACY_SYNC_ENABLED", False)):
            logger.warning("⏸  LEGACY_SYNC_ENABLED is False — autonomous sync is DISABLED.")
            return
        try:
            await token_manager.login()
            logger.info("🚀 Legacy Fleet Syncer started (cadence from runtime options).")
            last_full = datetime.utcnow()
            await asyncio.sleep(15)
            while True:
                opts = get_options()
                interval = max(5, int(opts.get("sync_interval_seconds", 30)))
                full_every = timedelta(minutes=max(1, int(opts.get("full_sync_interval_minutes", 60))))
                try:
                    async with AsyncSessionLocal() as db:
                        if await cls.is_sync_paused(db):
                            pass
                        else:
                            await cls.incremental_sync(db, broadcast_callback)
                            now = datetime.utcnow()
                            if last_full is None or (now - last_full) >= full_every:
                                await cls.full_sync(db, broadcast_callback)
                                last_full = datetime.utcnow()
                except Exception as e:
                    logger.error(f"❌ Sync cycle error: {e}", exc_info=True)
                    await asyncio.sleep(5)
                await asyncio.sleep(interval)
        except Exception as e:
            logger.critical(f"🔥 Syncer crashed: {e}", exc_info=True)

    # ---------- STATIONS ----------
    @classmethod
    async def sync_stations(cls, db: AsyncSession):
        url = f"{LegacyConfig.BASE}/stations"
        try:
            index = 0
            pages = 0
            total_stations = 0
            total_ports = 0
            while pages < 100:
                resp = await request_with_auth_retry("GET", url, params={"index": index})
                if resp.status_code != 200:
                    logger.warning(f"Station sync failed at index {index}: {resp.status_code}")
                    break
                body = resp.json()
                stations_list = body.get("data") or body.get("content") or body.get("stations") or []
                if not stations_list:
                    break
                result = await cls.process_legacy_stations_batch(stations_list, db)
                total_stations += result["synced_stations"]
                total_ports += result["synced_ports"]
                pages += 1
                next_page = body.get("nextPage")
                if next_page is None:
                    break
                index = next_page
            cls._vlog(
                f"✅ Synced {total_stations} stations "
                f"({total_ports} ports) over {pages} page(s)"
            )
        except Exception as e:
            await db.rollback()
            logger.error(f"Station sync error: {e}", exc_info=True)

    @classmethod
    async def process_legacy_stations_batch(cls, stations_data: list, db: AsyncSession) -> dict:
        async with DB_WRITE_LOCK:
            synced_stations = 0
            synced_ports = 0
            for s in stations_data:
                station_id = s.get("id")
                if not station_id:
                    continue
                try:
                    # SAVEPOINT: one poison station (e.g. a brand-new station that
                    # is missing locally) can never abort the whole batch again.
                    async with db.begin_nested():
                        synced_ports += await cls._process_one_station(s, db)
                    synced_stations += 1
                except Exception as e:
                    logger.warning(f"⚠️ Station {station_id} sync failed (isolated, skipped): {e}")
            await db.commit()
            return {"synced_stations": synced_stations, "synced_ports": synced_ports}

    @classmethod
    async def _process_one_station(cls, s: dict, db: AsyncSession, telemetry: bool = False) -> int:
        """Upsert one legacy station payload + its ports. Returns ports written.

        Never touches lazy relationship attributes (that is what killed station
        sync with MissingGreenlet) — port rows are always queried explicitly.
        `telemetry=True` (from /stations/{id} detail payloads) also ingests the
        per-dock vehicleLatestState; list payloads omit it, so telemetry=False
        preserves whatever was last ingested."""
        station_id = s.get("id")
        if not station_id:
            return 0

        stmt = select(Station).where(Station.id == station_id)
        station = (await db.execute(stmt)).scalar_one_or_none()
        if not station:
            station = Station(id=station_id)
            db.add(station)

        station.name = s.get("name") or f"Station {station_id}"
        station.address = s.get("address")
        station.state = s.get("state", "OPERATIONAL")
        branch = s.get("branch") or {}
        station.branch_id = s.get("branchId") or branch.get("id")
        station.branch_name = branch.get("name")

        pos = s.get("position") or {}
        coords = pos.get("coordinates") or []
        if len(coords) >= 2:
            station.lng = float(coords[0])
            station.lat = float(coords[1])

        ports_data = s.get("ports") or []
        station.total_docks = s.get("totalDocks") or len(ports_data)

        existing_ports = (await db.execute(
            select(StationPort).where(StationPort.station_id == station_id)
        )).scalars().all()
        ports_by_id = {p.id: p for p in existing_ports}

        new_port_ids = set()
        synced_ports = 0
        for p_data in ports_data:
            port_id = p_data.get("id")
            if not port_id:
                continue
            new_port_ids.add(port_id)
            port = ports_by_id.get(port_id)
            if not port:
                port = StationPort(id=port_id, station_id=station_id)
                db.add(port)
            else:
                port.station_id = station_id
            port.state = p_data.get("state", "VACANT")
            port.bike_id = p_data.get("bikeId")
            port.is_faulty = False
            port.last_updated = datetime.utcnow()

            vls_list = p_data.get("vehicleLatestState") or []
            v = vls_list[0] if isinstance(vls_list, list) and vls_list else None
            if telemetry:
                if v:
                    vehicle = v.get("vehicle") or {}
                    port.vehicle_id = vehicle.get("id")
                    port.vehicle_name = vehicle.get("name")
                    port.battery_pct = v.get("batteryPct")
                    port.iot_battery_pct = v.get("iotBatteryPct")
                    port.is_charging = v.get("isCharging")
                    port.is_docked = v.get("isDocked")
                    port.last_docked_at = cls._parse_dt(v.get("lastDocked"))
                    port.telemetry_updated_at = cls._parse_dt(v.get("updatedAt"))
                else:
                    # Occupied dock with no telemetry = legacy genuinely does not
                    # know which bike (if any) is in it. Clear our view too.
                    port.vehicle_id = None
                    port.vehicle_name = None
                    port.battery_pct = None
                    port.iot_battery_pct = None
                    port.is_charging = None
                    port.is_docked = None
                    port.last_docked_at = None
                    port.telemetry_updated_at = None
            synced_ports += 1

        stale_ids = [p.id for p in existing_ports if p.id not in new_port_ids]
        if stale_ids:
            await db.execute(delete(StationPort).where(StationPort.id.in_(stale_ids)))

        station.updated_at = datetime.utcnow()
        return synced_ports

    STATION_DETAIL_SWEEP_PER_RUN = 25
    STATION_DETAIL_SWEEP_CURSOR = "station_detail_cursor"

    @classmethod
    async def sync_station_detail(cls, db: AsyncSession, station_id: int) -> Optional[dict]:
        """GET /stations/{id} (read-only) and upsert the station + ports WITH
        per-dock vehicle telemetry (charging, batteries, bike identity) — the
        list feed omits that block entirely."""
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/stations/{station_id}")
        if resp.status_code != 200:
            logger.warning(f"Station detail fetch failed for {station_id}: {resp.status_code}")
            return None
        payload = resp.json()
        s = payload.get("data") if isinstance(payload, dict) and "data" in payload else payload
        if not isinstance(s, dict) or not s.get("id"):
            return None
        async with DB_WRITE_LOCK:
            await cls._process_one_station(s, db, telemetry=True)
            await db.commit()
        return s

    @classmethod
    async def sync_station_details_sweep(cls, db: AsyncSession) -> Dict:
        """Refresh per-dock telemetry for a bounded rotating slice of stations.
        With STATION_DETAIL_SWEEP_PER_RUN=25 and an hourly full_sync, all
        stations are covered every ~3 hours."""
        ids = (await db.execute(select(Station.id).order_by(Station.id))).scalars().all()
        if not ids:
            return {"refreshed": 0, "slice": 0}
        cursor_row = await cls._get_state(db, cls.STATION_DETAIL_SWEEP_CURSOR)
        try:
            cursor = int(cursor_row) if cursor_row else 0
        except ValueError:
            cursor = 0
        take = min(cls.STATION_DETAIL_SWEEP_PER_RUN, len(ids))
        slice_ids = [ids[(cursor + i) % len(ids)] for i in range(take)]
        async def _refresh_one(sid):
            try:
                async with AsyncSessionLocal() as task_db:
                    return await cls.sync_station_detail(task_db, sid) is not None
            except Exception as e:
                logger.warning(f"Station detail sweep failed for {sid}: {e}")
                return False

        results = await cls._gather_bounded(slice_ids, _refresh_one)
        refreshed = sum(1 for ok in results if ok)
        await cls._set_state(db, cls.STATION_DETAIL_SWEEP_CURSOR, str((cursor + take) % len(ids)))
        logger.info(f"✅ Station detail sweep: {refreshed}/{take} stations (telemetry refreshed)")
        return {"refreshed": refreshed, "slice": take}

    # ---------- VEHICLES ----------
    @classmethod
    async def _sync_all_vehicles(cls, db: AsyncSession):
        url = f"{LegacyConfig.BASE}/dashboard/vehicles"
        size = 100
        cursor = None
        total_processed = 0
        seen_ids = set()
        page = 1
        SAFETY_CAP = 100

        while page <= SAFETY_CAP:
            params = {"size": size, "sort": "updatedAt,desc", "branchId": 1, "skipCount": "true"}
            if cursor:
                params["cursor"] = cursor
            resp = await request_with_auth_retry("GET", url, params=params)
            if resp.status_code != 200:
                logger.warning(f"Full sync failed at page {page}: {resp.status_code}")
                break
            data = resp.json()
            vehicles = data.get("data", [])
            if not vehicles:
                break

            new_ids = 0
            for v in vehicles:
                bike_id = v.get("id")
                if bike_id and bike_id not in seen_ids:
                    seen_ids.add(bike_id)
                    new_ids += 1
                    try:
                        await cls._process_single_vehicle(v, db)
                        total_processed += 1
                    except Exception as e:
                        logger.error(f"Error processing vehicle {bike_id}: {e}")
                        await db.rollback()
                        continue

            logger.info(f"Full sync: page {page}, {new_ids} new, total {total_processed}")
            await asyncio.sleep(0.15)
            if new_ids == 0 or not data.get("hasMore"):
                break
            cursor = data.get("nextCursor")
            if not cursor:
                break
            page += 1

        logger.info(f"✅ Full sync completed: {total_processed} vehicles")

    @classmethod
    async def _sync_recent_vehicles(cls, db: AsyncSession):
        url = f"{LegacyConfig.BASE}/dashboard/vehicles"
        params = {"size": 100, "page": 1, "sort": "updatedAt,desc", "branchId": 1, "skipCount": "true"}
        resp = await request_with_auth_retry("GET", url, params=params)
        if resp.status_code != 200:
            return
        vehicles = resp.json().get("data", [])
        synced = 0
        for v in vehicles:
            try:
                await cls._process_single_vehicle(v, db)
                synced += 1
            except Exception as e:
                logger.error(f"Error processing recent vehicle {v.get('id')}: {e}")
                await db.rollback()
                continue
        cls._vlog(f"✅ Synced {synced}/{len(vehicles)} recent vehicles")
        await asyncio.sleep(0.05)

    # ---------- PUSH BATCH (was missing – caused AttributeError) ----------
    @classmethod
    async def process_legacy_batch(cls, vehicles_data: list, db: AsyncSession) -> dict:
        """Ingests a pushed batch of raw legacy vehicles. Used by
        POST /api/v1/ingress/legacy-stream and the sync scripts."""
        if not vehicles_data:
            return {"total_synced": 0, "total_failed": 0, "errors": []}

        total_synced = 0
        errors = []

        for v in vehicles_data:
            if not isinstance(v, dict):
                continue
            if not v.get("id") and v.get("vehicleId"):
                v = {**v, "id": v["vehicleId"]}
            if not v.get("id"):
                continue
            try:
                await cls._process_single_vehicle(v, db)
                total_synced += 1
            except Exception as e:
                await db.rollback()
                errors.append({"bike_id": v.get("id"), "error": str(e)})
                logger.error(f"Batch vehicle {v.get('id')} failed: {e}", exc_info=True)

        return {"total_synced": total_synced, "total_failed": len(errors), "errors": errors}

    # ---------- SINGLE VEHICLE PROCESSOR ----------
    @classmethod
    async def _process_single_vehicle(cls, v: Dict, db: AsyncSession):
        async with DB_WRITE_LOCK:
            return await cls._process_single_vehicle_unlocked(v, db)

    @classmethod
    async def _process_single_vehicle_unlocked(cls, v: Dict, db: AsyncSession):
        if v is None:
            return
        bike_id = v.get("id")
        if not bike_id:
            return

        stmt = select(Bike).where(Bike.id == bike_id)
        bike = (await db.execute(stmt)).scalar_one_or_none()

        if not bike:
            bike = Bike(
                id=bike_id,
                name=v.get("licensePlate") or v.get("name") or f"BIKE_{bike_id}",
                vin=v.get("VIN") or "",
                iot_imei=v.get("iotIMEI") or "",
                ble_key=None,
                branch_name="New York City",
            )
            db.add(bike)

        was_in_rental = bool(bike.is_in_rental)

        # ---- Service State ----
        # LAYER 1 (raw sensor shadow): ALWAYS ingest legacy, unconditionally.
        service_state = v.get("serviceState") or {}
        bike.legacy_service_state_code = service_state.get("code") or "FUNCTIONAL"
        # LAYER 3 (effective state): legacy only wins if no human has pinned the bike.
        if not bike.is_locally_pinned:
            bike.service_state_code = bike.legacy_service_state_code

        # ---- Core Fields ----
        bike.is_online = v.get("isOnline", True)
        bike.is_in_rental = v.get("IsInRental", False) or (v.get("rentalState") == "in-trip")
        bike.station_id = v.get("stationId")
        bike.address = v.get("address")

        # ---- IoT Module Fields ----
        iot_module = v.get("iotModule") or {}
        if iot_module.get("bleKey"):
            bike.ble_key = iot_module.get("bleKey")
        bike.ble_broadcast_name = iot_module.get("bleBroadcastName")
        bike.firmware_id = iot_module.get("firmwareId")
        bike.iccid = iot_module.get("ICCID")

        # ---- Rental Context ----
        bike.rental_state = v.get("rentalState")
        bike.customer_id = v.get("customerId")

        # ---- Dock Status ----
        latest = v.get("vehicleLatestState") or {}
        is_docked = latest.get("isDocked")
        bike.legacy_dock_status = v.get("dockStatus")
        if is_docked is True:
            bike.dock_status = "DOCKED"
        elif is_docked is False:
            bike.dock_status = "UNDOCKED"
        else:
            bike.dock_status = v.get("dockStatus") or "UNDOCKED"

        # ---- Extended Telemetry ----
        bike.port_id = normalize_port_id(latest.get("portId"))
        bike.iot_battery_pct = latest.get("iotBatteryPct")
        bike.speed_kmh = latest.get("speed") or 0.0
        bike.is_battery_locked = latest.get("isBatteryLocked", True)

        # ---- Extended Timestamps ----
        for attr, key in [
            ("last_docked_at", "lastDocked"),
            ("last_locked_at", "lastLockedAt"),
            ("last_moved_at", "lastMovedAt"),
        ]:
            ts = latest.get(key)
            if ts:
                try:
                    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                    setattr(bike, attr, dt.replace(tzinfo=None))
                except Exception:
                    pass

        # ---- Coordinates (no fabricated points) ----
        pos = v.get("position") or {}
        coords = pos.get("coordinates") or []
        if len(coords) >= 2:
            bike.last_lng = float(coords[0])
            bike.last_lat = float(coords[1])
        else:
            latest_pos = latest.get("position") or {}
            lat = latest_pos.get("lat")
            lon = latest_pos.get("lon")
            if lat is not None and lon is not None:
                bike.last_lat = float(lat)
                bike.last_lng = float(lon)
            elif bike.dock_status == "DOCKED" and bike.station_id:
                station = (
                    await db.execute(select(Station).where(Station.id == bike.station_id))
                ).scalar_one_or_none()
                if station and station.lat and station.lng:
                    bike.last_lat = station.lat
                    bike.last_lng = station.lng
            # else: leave unknown coords untouched

        # ---- Updated Timestamp ----
        updated_at_str = v.get("updatedAt")
        if updated_at_str:
            try:
                dt = datetime.fromisoformat(updated_at_str.replace("Z", "+00:00"))
                bike.updated_at = dt.replace(tzinfo=None)
            except Exception:
                pass

        # ---- Vehicle Latest State ----
        if latest:
            bike.battery_pct = latest.get("batteryPct") or v.get("batteryPercentage") or 0
            raw_mileage = latest.get("totalMileage")
            if raw_mileage is None:
                raw_mileage = v.get("odometer")
            bike.odometer_km = round(float(raw_mileage or 0) / 1000.0, 2)
            bike.estimated_range_km = (bike.battery_pct or 0) * 0.55

            is_locked = latest.get("isLocked")
            if isinstance(is_locked, bool):
                bike.lock_state = "LOCKED" if is_locked else "UNLOCKED"
            else:
                bike.lock_state = "LOCKED"

            is_charging = latest.get("isCharging")
            bike.charging_state = "CHARGING" if is_charging else "NOT_CHARGING"
        else:
            bike.battery_pct = v.get("batteryPercentage") or 0
            bike.odometer_km = round(float(v.get("odometer") or 0) / 1000.0, 2)
            bike.estimated_range_km = (bike.battery_pct or 0) * 0.55
            bike.lock_state = "LOCKED"
            bike.charging_state = "NOT_CHARGING"

        # ---- Last Online ----
        last_online_str = v.get("lastOnline")
        if last_online_str:
            try:
                dt = datetime.fromisoformat(last_online_str.replace("Z", "+00:00"))
                bike.last_online = dt.replace(tzinfo=None)
            except Exception:
                bike.last_online = None

        bike.hub_lock_state = "LOCKED"
        bike.legacy_last_synced_at = datetime.utcnow()

        # Trip end only on a true rental -> idle transition
        if was_in_rental and not bike.is_in_rental:
            bike.last_trip_end_at = bike.last_online or datetime.utcnow()

        await reconcile_bike(bike)
        await db.commit()

    # ---------- RENTALS (LIVE / DELTA / BACKFILL) ----------
    @staticmethod
    def _parse_dt(value):
        if not value:
            return None
        if isinstance(value, datetime):
            return value.replace(tzinfo=None)
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            return None

    @staticmethod
    async def _get_state(db: AsyncSession, key: str):
        row = await db.get(SyncState, key)
        return row.value if row else None

    @staticmethod
    async def _set_state(db: AsyncSession, key: str, value: str):
        row = await db.get(SyncState, key)
        if not row:
            row = SyncState(key=key)
            db.add(row)
        row.value = value
        row.updated_at = datetime.utcnow()
        await db.commit()

    @classmethod
    def _get_write_lock(cls):
        return DB_WRITE_LOCK

    @classmethod
    def _get_fetch_semaphore(cls):
        if not hasattr(cls, "_rental_fetch_sem"):
            cls._rental_fetch_sem = asyncio.Semaphore(5)
        return cls._rental_fetch_sem

    @classmethod
    async def _gather_bounded(cls, items, worker, limit=None):
        """Run an async worker over items with bounded concurrency.

        Only safe for network-bound work (read-only legacy GETs / pure fetches).
        DB writes stay serialized by DB_WRITE_LOCK; callers must apply results
        through the lock on a single session. Result order matches `items`."""
        limit = int(limit or getattr(settings, "SYNC_FETCH_CONCURRENCY", 6))
        sem = asyncio.Semaphore(max(1, limit))

        async def _run(item):
            async with sem:
                return await worker(item)

        return await asyncio.gather(*(_run(i) for i in items))

    @classmethod
    async def _upsert_one_rental(cls, db: AsyncSession, r: dict, track_cutoff: datetime):
        rid = r.get("id")
        if not rid:
            return

        cust = r.get("customer") or {}
        if cust.get("id"):
            c = await db.get(Customer, cust["id"])
            if not c:
                c = Customer(id=cust["id"])
                db.add(c)
            c.first_name = cust.get("firstName")
            c.last_name = cust.get("lastName")
            c.email = cust.get("email")

        rental = await db.get(Rental, rid)
        if not rental:
            rental = Rental(id=rid)
            db.add(rental)

        sp = r.get("startPosition") or {}
        ep = r.get("endPosition") or {}
        pass_obj = r.get("customerPass") or {}
        overage = r.get("overagePurchases") or []
        start_station = r.get("startStation") or {}
        end_station = r.get("endStation") or {}

        rental.customer_id = r.get("customerId")
        rental.bike_id = r.get("vehicleId")
        rental.customer_pass_id = r.get("customerPassId")
        rental.status = r.get("status")
        rental.started_at = cls._parse_dt(r.get("startedAt"))
        rental.ended_at = cls._parse_dt(r.get("endedAt"))
        rental.current_period_started_at = cls._parse_dt(r.get("currentPeriodStartedAt"))
        rental.total_battery_changes = r.get("totalBatteryChanges") or 0
        rental.late_fee_charged_at = cls._parse_dt(r.get("lateFeeChargedAt"))
        rental.last_auto_renewal_at = cls._parse_dt(r.get("lastAutoRenewalAt"))
        rental.last_auto_renewal_pass_id = r.get("lastAutoRenewalPassId")
        rental.duration_minutes = r.get("durationMinutes")
        rental.start_lat = sp.get("lat")
        rental.start_lng = sp.get("lon")
        rental.end_lat = ep.get("lat")
        rental.end_lng = ep.get("lon")
        rental.start_station_id = r.get("startStationId")
        rental.end_station_id = r.get("endStationId")
        rental.start_station_type = r.get("startStationType")
        rental.end_station_type = r.get("endStationType")
        rental.start_station_address = start_station.get("address")
        rental.end_station_address = end_station.get("address")
        rental.start_mileage = r.get("startMileage")
        rental.end_mileage = r.get("endMileage")
        rental.distance_meters = sane_distance_meters(
            r.get("distanceMeters"), r.get("durationMinutes")
        )
        rental.validation_failure_reason = r.get("validationFailureReason")
        rental.unlock_attempts = r.get("unlockAttempts") or 0
        rental.end_confirmation_started_at = cls._parse_dt(r.get("endConfirmationStartedAt"))
        rental.idempotency_key = r.get("idempotencyKey")
        rental.reservation_expires_at = cls._parse_dt(r.get("reservationExpiresAt"))
        rental.reservation_extension_count = r.get("reservationExtensionCount") or 0
        rental.branch_id = r.get("branchId")
        rental.imported_at = cls._parse_dt(r.get("importedAt"))
        rental.pass_name = pass_obj.get("passName")
        rental.pass_type = pass_obj.get("passType")
        rental.purchase_id = pass_obj.get("purchaseId")
        rental.overage_json = json.dumps(overage) if overage else None
        total_paid = 0.0
        for p in overage:
            try:
                total_paid += float(p.get("totalPaid") or 0)
            except (TypeError, ValueError):
                pass
        rental.overage_total = total_paid if overage else None
        rental.legacy_created_at = cls._parse_dt(r.get("createdAt"))
        rental.legacy_updated_at = cls._parse_dt(r.get("updatedAt"))
        rental.synced_at = datetime.utcnow()

        # Enrich missing station addresses from the local station table if legacy payload didn't include them
        if rental.start_station_id and not rental.start_station_address:
            st = await db.get(Station, rental.start_station_id)
            if st:
                rental.start_station_address = st.address
        if rental.end_station_id and not rental.end_station_address:
            st = await db.get(Station, rental.end_station_id)
            if st:
                rental.end_station_address = st.address

        if r.get("polyline") and rental.started_at and rental.started_at >= track_cutoff:
            track = await db.get(RentalTrack, rid)
            if not track:
                track = RentalTrack(rental_id=rid)
                db.add(track)
            track.polyline = r.get("polyline")
            track.captured_at = datetime.utcnow()
            track.expires_at = rental.started_at + timedelta(
                days=getattr(settings, "RENTAL_TRACK_RETENTION_DAYS", 30)
            )

    @classmethod
    async def _upsert_rentals_page(cls, db: AsyncSession, items: list) -> int:
        track_cutoff = datetime.utcnow() - timedelta(days=getattr(settings, "RENTAL_TRACK_RETENTION_DAYS", 30))
        ok = 0
        for r in items:
            try:
                async with db.begin_nested():
                    await cls._upsert_one_rental(db, r, track_cutoff)
                ok += 1
            except Exception as e:
                logger.error(f"Rental row {r.get('id')} failed: {e}")
                continue
        return ok

    @classmethod
    async def _sync_rentals_window(cls, db: AsyncSession, since: datetime, max_pages: int, resume: bool = False):
        url = f"{LegacyConfig.BASE}/dashboard/rentals"
        cursor = (await cls._get_state(db, "rentals_backfill_cursor")) if resume else None
        total = 0
        page = 0
        done = False

        while page < max_pages:
            params = {
                "size": getattr(settings, "RENTAL_SYNC_PAGE_SIZE", 100),
                "sort": "updatedAt,desc",
                "branchId": 1,
                "skipCount": "true",
            }
            if cursor:
                params["cursor"] = cursor

            async with cls._get_fetch_semaphore():
                resp = await request_with_auth_retry("GET", url, params=params)
            if resp.status_code != 200:
                logger.warning(f"Rental sync failed at page {page}: {resp.status_code}")
                break

            body = resp.json()
            items = body.get("data", []) if isinstance(body, dict) else (body or [])
            if not items:
                done = True
                break

            async with cls._get_write_lock():
                await cls._upsert_rentals_page(db, items)
                await db.commit()
            total += len(items)

            oldest = cls._parse_dt(items[-1].get("updatedAt"))
            if oldest and oldest < since:
                done = True
                break

            next_cursor = body.get("nextCursor") if isinstance(body, dict) else None
            if not body.get("hasMore") or not next_cursor or str(next_cursor) == str(cursor):
                done = True
                break

            cursor = next_cursor
            if resume:
                await cls._set_state(db, "rentals_backfill_cursor", str(cursor))
            page += 1
            await asyncio.sleep(0.1)

        if resume and done:
            await cls._set_state(db, "rentals_backfill_cursor", "")

        cls._vlog(f"✅ Rental sync: {total} rows (done={done})")
        return {"synced": total, "done": done, "next_cursor": cursor}

    @classmethod
    async def sync_rentals_delta(cls, db: AsyncSession, broadcast_callback=None):
        res = await db.execute(select(func.max(Rental.legacy_updated_at)))
        db_max = res.scalar()
        fallback = datetime.utcnow() - timedelta(days=getattr(settings, "RENTAL_BACKFILL_DAYS", 30))
        since = (db_max - timedelta(minutes=5)) if db_max else fallback
        result = await cls._sync_rentals_window(db, since=since, max_pages=3, resume=False)
        if result.get("synced", 0) > 0 and broadcast_callback:
            await broadcast_callback("RENTALS_SYNCED", {
                "source": "rentals_delta",
                "synced": result.get("synced"),
                "timestamp": datetime.utcnow().isoformat()
            })
        return result
    @classmethod
    async def sync_rentals_backfill(cls, db: AsyncSession, days: int = 30, max_pages: int = 300, broadcast_callback=None):
        since = datetime.utcnow() - timedelta(days=days)
        result = await cls._sync_rentals_window(db, since=since, max_pages=max_pages, resume=True)
        if result.get("synced", 0) > 0 and broadcast_callback:
            await broadcast_callback("RENTALS_SYNCED", {
                "source": "rentals_backfill",
                "synced": result.get("synced"),
                "timestamp": datetime.utcnow().isoformat()
            })
        return result

    @classmethod
    async def sync_active_rentals(cls, db: AsyncSession, max_bikes: int = 30, broadcast_callback=None):
        """Proactively sync rental history for bikes currently in an active trip."""
        result = await db.execute(
            select(Bike.id)
            .where(Bike.is_in_rental.is_(True))
            .order_by(Bike.updated_at.desc())
            .limit(max_bikes)
        )
        bike_ids = result.scalars().all()
        if not bike_ids:
            return {"synced": 0, "bikes": 0}

        total = 0
        for bike_id in bike_ids:
            try:
                res = await cls.sync_vehicle_rentals(
                    db, bike_id, max_pages=2, page_size=50, resume=True, broadcast_callback=None
                )
                total += res.get("synced", 0)
                await asyncio.sleep(0.05)
            except Exception as e:
                logger.warning(f"Active rental sync failed for bike {bike_id}: {e}")

        cls._vlog(f"✅ Active rental sync: {total} rows for {len(bike_ids)} bikes")
        if total > 0 and broadcast_callback:
            await broadcast_callback("RENTALS_SYNCED", {
                "source": "active_rentals",
                "synced": total,
                "bike_ids": [int(b) for b in bike_ids],
                "timestamp": datetime.utcnow().isoformat()
            })
        return {"synced": total, "bikes": len(bike_ids)}

    @classmethod
    async def reconcile_active_rentals(cls, db: AsyncSession, grace_minutes: int = 20) -> Dict:
        """Close local ACTIVE rentals that legacy no longer reports as active.

        The delta/detail syncs only see rentals inside their recency window, so a
        trip that closed a while ago can linger as ACTIVE forever. Ask legacy for
        its authoritative active set (one cursor sweep) and close the difference,
        with a grace window so brand-new trips aren't raced."""
        url = f"{LegacyConfig.BASE}/dashboard/rentals"
        active_ids = set()
        active_rows = []
        cursor = None
        pages = 0
        while pages < 80:
            params = {
                "size": getattr(settings, "RENTAL_SYNC_PAGE_SIZE", 100),
                "sort": "updatedAt,desc",
                "branchId": 1,
                "status": "ACTIVE",
                "skipCount": "true",
            }
            if cursor:
                params["cursor"] = cursor
            resp = await request_with_auth_retry("GET", url, params=params)
            if resp.status_code != 200:
                logger.warning(f"Reconcile: legacy active list failed ({resp.status_code})")
                break
            body = resp.json()
            data = body.get("data") or []
            for row in data:
                if row.get("id") is not None:
                    active_ids.add(int(row["id"]))
                    active_rows.append(row)
            if not body.get("hasMore"):
                break
            cursor = body.get("nextCursor")
            if not cursor:
                break
            pages += 1

        local_active = (
            await db.execute(select(Rental).where(Rental.status == "ACTIVE"))
        ).scalars().all()
        local_ids = {r.id for r in local_active}

        # ADD the trips legacy reports active but the mirror never captured (the
        # delta sync only sees recent updatedAt windows, so long-running trips can
        # be invisible to it). Without this the live list is permanently short.
        missing = [row for row in active_rows if int(row["id"]) not in local_ids]
        added = 0
        if missing:
            async with DB_WRITE_LOCK:
                added = await cls._upsert_rentals_page(db, missing)
                await db.commit()

        cutoff = datetime.utcnow() - timedelta(minutes=grace_minutes)
        now = datetime.utcnow()
        closed = 0
        drifted_bike_ids = set()
        for rental in local_active:
            if rental.id in active_ids:
                continue
            if rental.started_at is not None and rental.started_at > cutoff:
                continue
            rental.status = "COMPLETED"
            rental.synced_at = now
            closed += 1
            if rental.bike_id:
                drifted_bike_ids.add(rental.bike_id)

        # Label the affected bikes as out of sync with legacy so supervisors can
        # see which assets had a stale trip; clears when a later pass finds them
        # clean.
        if drifted_bike_ids:
            bikes = (
                await db.execute(select(Bike).where(Bike.id.in_(list(drifted_bike_ids))))
            ).scalars().all()
            for bike in bikes:
                bike.sync_state = "OUT_OF_SYNC"
                bike.sync_state_reason = "active rental closed in legacy"
                bike.sync_state_at = now
        if closed:
            await db.commit()
        logger.info(
            f"🧮 Rental reconcile: legacy active {len(active_ids)}, "
            f"local active {len(local_active)}, added {added}, closed {closed}, "
            f"bikes flagged out-of-sync {len(drifted_bike_ids)}"
        )
        return {
            "legacy_active": len(active_ids),
            "local_active": len(local_active) + added,
            "added": added,
            "closed": closed,
            "bikes_flagged": len(drifted_bike_ids),
        }

    @classmethod
    async def sync_vehicle_rentals(
        cls,
        db: AsyncSession,
        vehicle_id: int,
        max_pages: int = 10,
        page_size: int = 100,
        resume: bool = True,
        broadcast_callback=None,
    ) -> Dict:
        key = f"rentals_cursor_vehicle_{vehicle_id}"
        url = f"{LegacyConfig.BASE}/dashboard/rentals"

        if resume:
            saved = await cls._get_state(db, key)
            if saved == "DONE":
                return {"synced": 0, "done": True, "exhausted": True, "next_cursor": None}
            cursor = saved or None
        else:
            cursor = None

        total = 0
        page = 0
        done = False

        while page < max_pages:
            params = {"vehicleId": vehicle_id, "size": page_size, "skipCount": "true"}
            if cursor:
                params["cursor"] = cursor

            async with cls._get_fetch_semaphore():
                resp = await request_with_auth_retry("GET", url, params=params)
            if resp.status_code != 200:
                logger.warning(f"Vehicle {vehicle_id} rentals failed: {resp.status_code}")
                break

            body = resp.json()
            items = body.get("data", []) if isinstance(body, dict) else (body or [])
            if not items:
                done = True
                break

            async with cls._get_write_lock():
                await cls._upsert_rentals_page(db, items)
                await db.commit()
            total += len(items)

            next_cursor = body.get("nextCursor") if isinstance(body, dict) else None
            if not body.get("hasMore") or not next_cursor or str(next_cursor) == str(cursor):
                done = True
                break

            cursor = next_cursor
            if resume:
                await cls._set_state(db, key, str(cursor))
            page += 1
            await asyncio.sleep(0.05)

        if done and resume:
            await cls._set_state(db, key, "DONE")

        cls._vlog(f"✅ Vehicle {vehicle_id} rentals: {total} rows (done={done})")
        if total > 0 and broadcast_callback:
            await broadcast_callback("RENTALS_SYNCED", {
                "source": "vehicle_rentals",
                "bike_id": vehicle_id,
                "synced": total,
                "timestamp": datetime.utcnow().isoformat()
            })
        return {"synced": total, "done": done, "exhausted": done, "next_cursor": cursor}

    @classmethod
    async def prune_rental_tracks(cls, db: AsyncSession):
        cutoff = datetime.utcnow() - timedelta(days=int(get_options().get("rental_track_retention_days", 30)))
        await db.execute(delete(RentalTrack).where(RentalTrack.captured_at < cutoff))
        await db.commit()

    @classmethod
    async def prune_fleet_events(cls, db: AsyncSession) -> int:
        """Delete fleet_events older than the retention window, in batches so we
        never hold a long write lock. Freed pages are reused by new (leaner) rows."""
        days = int(get_options().get("fleet_event_retention_days", 14))
        cutoff = datetime.utcnow() - timedelta(days=days)
        total = 0
        while True:
            async with cls._get_write_lock():
                res = await db.execute(
                    delete(FleetEvent).where(
                        FleetEvent.id.in_(
                            select(FleetEvent.id)
                            .where(FleetEvent.source_timestamp < cutoff)
                            .limit(1000)
                        )
                    )
                )
                await db.commit()
            n = res.rowcount or 0
            total += n
            if n < 1000:
                break
        if total:
            logger.info(f"🗑️ Pruned {total} fleet_events older than {days}d")
        return total

    @classmethod
    async def prune_rentals(cls, db: AsyncSession) -> int:
        """Delete finished rentals older than the retention window. ACTIVE is
        never touched; older history stays available in the legacy DB."""
        days = int(get_options().get("rental_retention_days", 90))
        cutoff = datetime.utcnow() - timedelta(days=days)
        total = 0
        while True:
            async with cls._get_write_lock():
                res = await db.execute(
                    delete(Rental).where(
                        Rental.id.in_(
                            select(Rental.id)
                            .where(Rental.status != "ACTIVE")
                            .where(func.coalesce(Rental.started_at, Rental.legacy_created_at) < cutoff)
                            .limit(1000)
                        )
                    )
                )
                await db.commit()
            n = res.rowcount or 0
            total += n
            if n < 1000:
                break
        if total:
            logger.info(f"🗑️ Pruned {total} rentals older than {days}d")
        return total

    @classmethod
    async def reclaim_space(cls):
        """Reclaim free pages and truncate the WAL. incremental_vacuum only does
        anything when auto_vacuum=INCREMENTAL (it is). Returns sizing info."""
        result = {}
        try:
            async with cls._get_write_lock():
                async with engine.execution_options(isolation_level="AUTOCOMMIT").connect() as conn:
                    await conn.execute(text("PRAGMA incremental_vacuum"))
                    await conn.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
                    page_count = (await conn.execute(text("PRAGMA page_count"))).scalar()
                    freelist = (await conn.execute(text("PRAGMA freelist_count"))).scalar()
            result = {"page_count": page_count, "freelist_count": freelist}
            logger.info(f"🧹 Reclaim: {freelist} free pages remain (page_count {page_count})")
        except Exception as e:
            logger.warning(f"reclaim_space skipped: {e}")
        return result

    @classmethod
    async def vacuum_full(cls):
        """Full compaction: rewrites the whole DB, reclaiming every free page.
        Needs roughly 2x free disk and blocks writes for the duration — run when
        the machine is idle. Returns page/freelist counts."""
        try:
            async with cls._get_write_lock():
                async with engine.execution_options(isolation_level="AUTOCOMMIT").connect() as conn:
                    await conn.execute(text("VACUUM"))
                    await conn.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
                    page_count = (await conn.execute(text("PRAGMA page_count"))).scalar()
                    freelist = (await conn.execute(text("PRAGMA freelist_count"))).scalar()
            logger.info(f"🗜️ VACUUM complete: page_count {page_count}, freelist {freelist}")
            return {"status": "ok", "page_count": page_count, "freelist_count": freelist}
        except Exception as e:
            logger.warning(f"VACUUM failed: {e}")
            return {"status": "error", "detail": str(e)}

    # ---------- DAMAGE REPORTS ----------
    @classmethod
    async def sync_vehicle_damages(cls, db: AsyncSession, vehicle_id: int) -> Dict:
        async with DB_WRITE_LOCK:
            return await cls._sync_vehicle_damages_unlocked(db, vehicle_id)

    @classmethod
    async def _sync_vehicle_damages_unlocked(cls, db: AsyncSession, vehicle_id: int) -> Dict:
        url = f"{LegacyConfig.BASE}/damage-reports/vehicle/{vehicle_id}"
        resp = await request_with_auth_retry("GET", url)
        if resp.status_code != 200:
            return {"synced": 0, "error": f"HTTP {resp.status_code}"}

        items = resp.json()
        if isinstance(items, dict):
            items = items.get("data") or []
        if not isinstance(items, list):
            items = []

        for d in items:
            did = d.get("id")
            if not did:
                continue
            row = await db.get(VehicleDamage, did)
            if not row:
                row = VehicleDamage(id=did)
                db.add(row)
            row.rental_id = d.get("rentalId")
            row.vehicle_id = d.get("vehicleId") or vehicle_id
            row.customer_id = d.get("customerId")
            row.user_id = d.get("userId")
            row.damaged_parts_json = json.dumps(d.get("damagedParts") or [])
            row.image_urls_json = json.dumps(d.get("imageUrls") or [])
            row.notes = d.get("notes")
            row.status = d.get("status")
            row.severity = d.get("severity")
            row.dispatched_task_id = d.get("dispatchedTaskId")
            row.reviewed_by_id = d.get("reviewedById")
            row.reviewed_at = cls._parse_dt(d.get("reviewedAt"))
            row.branch_id = d.get("branchId")
            row.created_at = cls._parse_dt(d.get("createdAt"))
            row.updated_at = cls._parse_dt(d.get("updatedAt"))
            row.synced_at = datetime.utcnow()

        await db.commit()
        return {"synced": len(items), "error": None}

    @classmethod
    async def sync_all_damages(cls, db: AsyncSession, max_vehicles: int = 200) -> Dict:
        last_id = await cls._get_state(db, "damages_bike_cursor")
        last_id = int(last_id) if last_id else 0

        result = await db.execute(
            select(Bike.id).where(Bike.id > last_id).order_by(Bike.id).limit(max_vehicles)
        )
        ids = result.scalars().all()

        total = 0
        for bid in ids:
            res = await cls.sync_vehicle_damages(db, bid)
            total += res.get("synced", 0)
            await cls._set_state(db, "damages_bike_cursor", str(bid))
            await asyncio.sleep(0.05)

        done = len(ids) < max_vehicles
        if done:
            await cls._set_state(db, "damages_bike_cursor", "")

        return {
            "bikes_scanned": len(ids),
            "damages_synced": total,
            "done": done,
            "last_bike": ids[-1] if ids else last_id,
        }

    # ---------- GLOBAL EVENT STREAM (replaces per-bike history sweeps) ----------
    @classmethod
    async def sync_event_stream(cls, db: AsyncSession, broadcast_callback=None) -> Dict:
        """Fetch the fleet-wide event stream in one paginated pass (no bikeId)
        and upsert it, using a persisted watermark so each run is incremental.
        Also refreshes bike GPS from the newest event position."""
        now = datetime.utcnow()
        page_size = int(getattr(settings, "EVENT_STREAM_PAGE_SIZE", 500))
        max_pages = int(get_options().get("event_stream_max_pages", 8))
        max_lookback = timedelta(hours=int(getattr(settings, "EVENT_STREAM_MAX_LOOKBACK_HOURS", 6)))

        watermark = await cls._get_state(db, "event_stream_watermark")
        if watermark:
            try:
                since = datetime.fromisoformat(watermark) - timedelta(minutes=2)
            except Exception:
                since = now - timedelta(minutes=30)
        else:
            db_max = (await db.execute(select(func.max(FleetEvent.source_timestamp)))).scalar()
            since = (db_max - timedelta(minutes=2)) if db_max else (now - timedelta(minutes=30))
        if now - since > max_lookback:
            since = now - max_lookback

        url = f"{LegacyConfig.BASE}/vehicles/logs/paged"
        index = 0
        total = 0
        latest_ts = since
        pos_by_bike = {}

        while index < max_pages:
            params = {
                "index": index,
                "take": page_size,
                "from": since.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                "to": now.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            }
            async with cls._get_fetch_semaphore():
                resp = await request_with_auth_retry("GET", url, params=params)
            if resp.status_code != 200:
                logger.warning(f"Event stream failed at index {index}: {resp.status_code}")
                break
            body = resp.json()
            if not isinstance(body, dict):
                body = {}
            events = body.get("data") or []
            if not events:
                break

            rows = []
            for ev in events:
                eid = ev.get("eventId")
                et = ev.get("eventType")
                ts = ev.get("ts")
                if not eid or not et or not ts:
                    continue
                try:
                    source_ts = datetime.fromisoformat(ts.replace("Z", "+00:00")).replace(tzinfo=None)
                except Exception:
                    continue
                bike_id = ev.get("bikeId")
                entity_id = str(bike_id) if bike_id is not None else (ev.get("licensePlate") or "UNKNOWN")
                payload = ev.get("payload") or {}
                message = payload.get("message") or f"{et.replace('_', ' ').title()}"
                rows.append({
                    "entity_type": "BIKE",
                    "entity_id": entity_id,
                    "source": "LEGACY_EVENT_STREAM",
                    "event_type": et,
                    "payload": json.dumps({
                        "eventId": eid,
                        "eventClass": ev.get("eventClass"),
                        "customerId": ev.get("customerId"),
                        "rentalId": ev.get("rentalId"),
                        "stationId": ev.get("stationId"),
                        "portId": ev.get("portId"),
                        "bikeId": ev.get("bikeId"),
                        "userId": ev.get("userId"),
                        "userDisplayName": ev.get("userDisplayName"),
                        "pos": ev.get("pos"),
                        "message": message,
                        "licensePlate": ev.get("licensePlate"),
                        "ts": ts,
                    }),
                    "source_timestamp": source_ts,
                })
                if source_ts > latest_ts:
                    latest_ts = source_ts
                pos = ev.get("pos")
                if isinstance(pos, dict) and pos.get("lat") is not None and bike_id is not None:
                    prev = pos_by_bike.get(bike_id)
                    if prev is None or source_ts > prev[0]:
                        pos_by_bike[bike_id] = (source_ts, pos)

            if rows:
                async with cls._get_write_lock():
                    stmt = sqlite_insert(FleetEvent).values(rows).on_conflict_do_nothing(
                        index_elements=["entity_id", "source_timestamp", "event_type"]
                    )
                    await db.execute(stmt)
                    await db.commit()
                total += len(rows)
                rental_gaps = cls._collect_rental_gaps(rows)
            else:
                rental_gaps = {}

            if not body.get("hasMore"):
                break
            index += 1
            await asyncio.sleep(0.05)

        for bike_id, (_ts, pos) in pos_by_bike.items():
            lng = pos.get("lon") or pos.get("lng")
            if lng is None:
                continue
            bike = await db.get(Bike, bike_id)
            if bike is not None:
                bike.last_lat = float(pos.get("lat"))
                bike.last_lng = float(lng)
        if pos_by_bike:
            await db.commit()

        await cls._set_state(db, "event_stream_watermark", latest_ts.isoformat())
        cls._vlog(f"✅ Event stream: {total} rows over {index + 1} page(s)")
        if total and broadcast_callback:
            await broadcast_callback("EVENTS_SYNCED", {"inserted": total, "timestamp": datetime.utcnow().isoformat()})
        if rental_gaps:
            await cls._backfill_missing_rentals(db, rental_gaps, broadcast_callback=broadcast_callback)
        return {"synced": total, "pages": index + 1}

    # ---------- RENTAL GAP BACKFILL (targeted, bounded) ----------
    RENTAL_BACKFILL_MAX_BIKES = 3
    RENTAL_BACKFILL_COOLDOWN_SECONDS = 3600
    RENTAL_BACKFILL_MAX_ATTEMPTS = 3
    _rental_backfill_cooldown: Dict[int, datetime] = {}
    _rental_backfill_attempts: Dict[int, int] = {}

    @classmethod
    def _collect_rental_gaps(cls, event_rows: List[dict]) -> Dict[int, set]:
        """Rental ids referenced by just-ingested events, grouped by bike."""
        refs: Dict[int, set] = {}
        for row in event_rows:
            try:
                payload = json.loads(row.get("payload") or "{}")
            except Exception:
                continue
            rid = payload.get("rentalId")
            bike_id = payload.get("bikeId")
            if rid is None or bike_id is None:
                continue
            try:
                refs.setdefault(int(bike_id), set()).add(int(rid))
            except (TypeError, ValueError):
                continue
        return refs

    @classmethod
    async def _backfill_missing_rentals(cls, db: AsyncSession, refs_by_bike: Dict[int, set], broadcast_callback=None):
        """Some events reference rentals the rentals delta hasn't mirrored yet
        (e.g. Rental 1594441 for GDQM85). Detect the missing ids and backfill
        just those bikes — capped per cycle, cooled down per bike, and giving up
        on rental ids that stay unreachable so the loop can never spin."""
        if not refs_by_bike:
            return
        all_rids = {r for s in refs_by_bike.values() for r in s}
        existing = set((await db.execute(
            select(Rental.id).where(Rental.id.in_(list(all_rids)))
        )).scalars().all())

        missing_by_bike: Dict[int, set] = {}
        for bike_id, rids in refs_by_bike.items():
            miss = {r for r in rids if r not in existing
                    and cls._rental_backfill_attempts.get(r, 0) < cls.RENTAL_BACKFILL_MAX_ATTEMPTS}
            if miss:
                missing_by_bike.setdefault(bike_id, set()).update(miss)
        for rid in existing:
            cls._rental_backfill_attempts.pop(rid, None)
        if not missing_by_bike:
            return

        now = datetime.utcnow()
        candidates = [
            bike_id for bike_id in sorted(missing_by_bike)
            if bike_id not in cls._rental_backfill_cooldown
            or (now - cls._rental_backfill_cooldown[bike_id]).total_seconds() >= cls.RENTAL_BACKFILL_COOLDOWN_SECONDS
        ][: cls.RENTAL_BACKFILL_MAX_BIKES]
        if not candidates:
            return

        for bike_id in candidates:
            cls._rental_backfill_cooldown[bike_id] = now
            for rid in missing_by_bike[bike_id]:
                cls._rental_backfill_attempts[rid] = cls._rental_backfill_attempts.get(rid, 0) + 1
            try:
                res = await cls.sync_vehicle_rentals(
                    db, bike_id, max_pages=3, resume=False, broadcast_callback=broadcast_callback
                )
                cls._vlog(
                    f"🔁 Rental gap backfill bike {bike_id}: {res.get('synced', 0)} rows "
                    f"(missing {sorted(missing_by_bike[bike_id])})"
                )
            except Exception as e:
                logger.warning(f"Rental gap backfill failed for bike {bike_id}: {e}")

    # ---------- ON-DEMAND VEHICLE DETAIL (read-only legacy GET) ----------
    @classmethod
    async def sync_vehicle_details_sweep(cls, db: AsyncSession, per_run: int = 12) -> Dict:
        """Refresh full vehicle detail for a bounded slice of the fleet.

        The bulk dashboard feed omits ``iotBatteryPct`` and live GPS; only
        ``/vehicles/{id}`` carries them. Two lanes:
        1. **Backlog** — bikes with no ``iot_battery_pct`` yet, rotated by their
           own cursor so unfillable bikes can't starve the sweep.
        2. **Rotation** — active rentals / flagged bikes first, then the rest,
           round-robin, so positions stay fresh.
        Retired/defleeted bikes are skipped (no value in their telemetry)."""
        per_run = max(1, int(per_run))
        excluded = ("RETIRED", "DEFLEETED", "UNREPAIRABLE")
        backlog_share = max(1, per_run // 2)

        missing = (await db.execute(
            select(Bike.id)
            .where(Bike.iot_battery_pct.is_(None))
            .where(~Bike.service_state_code.in_(excluded))
            .order_by(Bike.id)
        )).scalars().all()

        priority = (await db.execute(
            select(Bike.id)
            .where(~Bike.service_state_code.in_(excluded))
            .where(
                or_(
                    Bike.is_in_rental == True,  # noqa: E712
                    Bike.service_state_code.in_(tuple(RETRIEVE_SERVICE_STATES)),
                    Bike.legacy_service_state_code.in_(tuple(RETRIEVE_SERVICE_STATES)),
                    Bike.dock_status.is_(None),
                    ~Bike.dock_status.in_(tuple(RENTABLE_DOCK_STATES)),
                )
            )
            # Stalest first: a bike we have never heard from, then the oldest
            # last-online — this is the "live undocked position" cadence.
            .order_by(Bike.last_online.asc().nullsfirst(), Bike.id)
        )).scalars().all()
        pool = list(dict.fromkeys(priority))
        if not pool:
            pool = (await db.execute(
                select(Bike.id).where(~Bike.service_state_code.in_(excluded)).order_by(Bike.id)
            )).scalars().all()
        if not pool and not missing:
            return {"refreshed": 0}

        async def _rotate(key, source, budget):
            if not source or budget <= 0:
                return []
            saved = await cls._get_state(db, key)
            try:
                cursor = int(saved) if saved else 0
            except (TypeError, ValueError):
                cursor = 0
            take = min(budget, len(source))
            picked = [source[(cursor + k) % len(source)] for k in range(take)]
            await cls._set_state(db, key, str((cursor + take) % len(source)))
            return picked

        # Lane 1 closes the iotBatteryPct gap; lane 2 keeps active/flagged
        # positions fresh. When there is no priority set, the backlog already
        # covers the fleet, so lane 1 gets the whole budget instead of rotating
        # over bikes it just filled.
        backlog_ids = []
        rotation_ids = []
        if missing and not priority:
            backlog_ids = await _rotate(cls.IOT_BACKFILL_CURSOR, list(missing), per_run)
        elif missing:
            backlog_ids = await _rotate(cls.IOT_BACKFILL_CURSOR, list(missing), backlog_share)
            rotation_pool = [b for b in pool if b not in set(backlog_ids)]
            rotation_ids = await _rotate(
                cls.VEHICLE_DETAIL_CURSOR, rotation_pool, per_run - len(backlog_ids)
            )
        else:
            rotation_ids = await _rotate(cls.VEHICLE_DETAIL_CURSOR, pool, per_run)
        await db.commit()
        ids = list(dict.fromkeys(backlog_ids + rotation_ids))

        async def _fetch_one(bid):
            try:
                return bid, await cls.fetch_vehicle_detail_payload(bid)
            except Exception as e:
                logger.warning(f"Vehicle detail fetch failed for {bid}: {e}")
                return bid, None

        refreshed = 0
        results = await cls._gather_bounded(ids, _fetch_one)
        for bid, payload in results:
            if payload is None:
                continue
            try:
                async with cls._get_write_lock():
                    await cls._apply_vehicle_detail(db, bid, payload)
                    await db.commit()
                refreshed += 1
            except Exception as e:
                logger.warning(f"Vehicle detail refresh failed for {bid}: {e}")
        if refreshed:
            cls._vlog(
                f"📡 Vehicle detail refresh: {refreshed}/{len(ids)} bikes "
                f"({len(missing)} missing iotBatteryPct)"
            )
        return {"refreshed": refreshed}

    @classmethod
    async def fetch_vehicle_detail_payload(cls, bike_id: int) -> Optional[dict]:
        """GET /vehicles/{id} (read-only) and return the payload — network only,
        no DB writes, so callers can fetch outside the write lock."""
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/vehicles/{bike_id}")
        if resp.status_code != 200:
            return None
        data = resp.json()
        return data.get("data") if isinstance(data, dict) and "data" in data else data

    @classmethod
    async def fetch_rental_detail_payload(cls, rental_id: int) -> Optional[dict]:
        """GET /dashboard/rentals/{id} (read-only). Only the rental detail
        payload carries ``customerPass.purchase`` pricing."""
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/dashboard/rentals/{rental_id}")
        if resp.status_code != 200:
            return None
        data = resp.json()
        return data.get("data") if isinstance(data, dict) and "data" in data else data

    @classmethod
    async def sync_rental_pass_prices(
        cls, db: AsyncSession, per_run: int = None, lookback_days: int = 45
    ) -> Dict:
        """Bounded background refinement of exact pass-purchase pricing.

        The rental list and customer feeds omit pricing — only
        ``/dashboard/rentals/{id}`` carries ``customerPass.purchase``. One pass
        purchase covers many rentals, so this fetches ONE detail per distinct
        ``purchase_id`` and applies the exact post-tax money to every rental of
        that purchase.

        The pass-catalog estimate remains the primary subscription figure; this
        job upgrades a few purchases per cycle to exact money (``per_run``), so
        it never competes with live sync. ``pass_price_checked_at`` records that
        a purchase was examined even when it carries no pricing, so unpriceable
        purchases cannot block the head of the queue. Read-only against legacy."""
        per_run = per_run if per_run is not None else int(get_options().get("pass_price_sync_per_cycle", 0))
        if per_run <= 0:
            return {"updated_purchases": 0, "scanned": 0, "disabled": True}
        cutoff = datetime.utcnow() - timedelta(days=lookback_days)

        pending = (await db.execute(
            select(Rental.purchase_id, func.min(Rental.id))
            .where(Rental.started_at >= cutoff)
            .where(Rental.purchase_id.isnot(None))
            .where(Rental.pass_price_checked_at.is_(None))
            .group_by(Rental.purchase_id)
            .limit(per_run)
        )).all()
        if not pending:
            return {"updated_purchases": 0, "scanned": 0}

        samples = [(pid, sample_rid) for pid, sample_rid in pending]

        async def _fetch(item):
            pid, sample_rid = item
            return pid, await cls.fetch_rental_detail_payload(sample_rid)

        fetched = await cls._gather_bounded(samples, _fetch, limit=3)

        now = datetime.utcnow()
        updated = 0
        async with DB_WRITE_LOCK:
            for pid, detail in fetched:
                purchase = ((detail or {}).get("customerPass") or {}).get("purchase") or {}
                paid = cls._coerce_float(purchase.get("totalPaid"))
                values = {
                    "pass_price_checked_at": now,
                    "pass_base_price": cls._coerce_float(purchase.get("basePrice")),
                    "pass_tax_amount": cls._coerce_float(purchase.get("taxAmount")),
                    "pass_total_paid": paid,
                }
                await db.execute(
                    update(Rental).where(Rental.purchase_id == pid).values(**values)
                )
                if paid is not None:
                    updated += 1
            await db.commit()
        if updated:
            cls._vlog(f"💳 Pass prices: {updated} purchases refined to exact (per_run={per_run})")
        return {"updated_purchases": updated, "scanned": len(samples)}

    @classmethod
    async def fetch_vehicle_detail_and_apply(cls, db: AsyncSession, bike_id: int) -> Optional[dict]:
        """GET /vehicles/{id} from legacy (read-only) and apply the freshest
        position / telemetry / service state to the local bike row. This is the
        same call the legacy map module makes for the bikes it plots. Returns
        the legacy payload on HTTP 200, else None."""
        bike_data = await cls.fetch_vehicle_detail_payload(bike_id)
        if bike_data is None:
            return None
        await cls._apply_vehicle_detail(db, bike_id, bike_data)
        return bike_data

    @classmethod
    async def _apply_vehicle_detail(cls, db: AsyncSession, bike_id: int, bike_data: dict):
        stmt = select(Bike).where(Bike.id == bike_id)
        existing = (await db.execute(stmt)).scalar_one_or_none()
        if not existing:
            return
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

    FLAG_EVENTS_SWEEP_PER_RUN = 25
    FLAG_EVENTS_BACKFILL_DAYS = 14

    @classmethod
    async def sync_flag_events_sweep(cls, db: AsyncSession, per_run: int = None) -> Dict:
        """Backfill per-bike event history for currently-flagged bikes, stalest
        attribution first.

        Why: the global event stream only looks back EVENT_STREAM_MAX_LOOKBACK_HOURS
        (6h). Every time the app is offline longer than that, those events are
        permanently dropped — including the SERVICE_STATE_UPDATED events that
        attribute *who flagged a bike, when*. This sweep re-fetches each flagged
        bike's event window via /vehicles/logs/paged?bikeId=... (read-only) so
        flag attribution stays truthful. Also refreshes flagged-bike GPS from
        the newest event position as a side effect."""
        per_run = per_run or cls.FLAG_EVENTS_SWEEP_PER_RUN
        days_back = cls.FLAG_EVENTS_BACKFILL_DAYS
        bikes = (await db.execute(select(Bike))).scalars().all()
        flagged = [
            b for b in bikes
            if (b.service_state_code or "").upper() in ATTENTION_SERVICE_STATES
            or (b.legacy_service_state_code or "").upper() in ATTENTION_SERVICE_STATES
        ]
        if not flagged:
            return {"refreshed": 0, "slice": 0}

        ts_rows = (await db.execute(
            select(FleetEvent.entity_id, func.max(FleetEvent.source_timestamp))
            .where(FleetEvent.event_type == "SERVICE_STATE_UPDATED")
            .group_by(FleetEvent.entity_id)
        )).all()
        ts_by_id = {eid: ts for eid, ts in ts_rows}

        flagged.sort(key=lambda b: ts_by_id.get(str(b.id)) or ts_by_id.get(b.id) or datetime.min)
        slice_bikes = flagged[:per_run]

        refreshed = 0
        for b in slice_bikes:
            try:
                await cls.sync_rental_history(db, b.id, days_back=days_back)
                refreshed += 1
            except Exception as e:
                logger.warning(f"Flag events backfill failed for bike {b.id}: {e}")
        cls._vlog(f"✅ Flag events backfill: {refreshed}/{len(slice_bikes)} flagged bikes (stalest first)")
        return {"refreshed": refreshed, "slice": len(slice_bikes)}

    # ---------- CUSTOMERS (support/ops users) ----------
    CUSTOMERS_PAGE_SIZE = 200
    CUSTOMERS_DELTA_PAGES = 1
    CUSTOMERS_BACKFILL_PAGES = 25
    CUSTOMERS_BACKFILL_PAGES_PER_CYCLE = 2
    CUSTOMERS_BACKFILL_CURSOR = "customers_backfill_cursor_v2"

    @staticmethod
    def _coerce_str(value, limit: int = 255):
        if value is None:
            return None
        if isinstance(value, str):
            return value[:limit]
        if isinstance(value, dict):
            text = value.get("reason") or value.get("reasonCode")
            return (str(text)[:limit] if text else None)
        return str(value)[:limit]

    @staticmethod
    def _coerce_float(value):
        if isinstance(value, dict):
            value = value.get("amountOwed")
        try:
            return float(value) if value is not None else None
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _coerce_bool(value):
        if value is None:
            return None
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            return value.strip().lower() in ("1", "true", "yes", "verified", "success")
        return bool(value)

    @classmethod
    def _apply_customer(cls, cust: Customer, c: dict):
        cust.first_name = cls._coerce_str(c.get("firstName"), 100)
        cust.last_name = cls._coerce_str(c.get("lastName"), 100)
        cust.email = cls._coerce_str(c.get("email"))
        cust.phone = cls._coerce_str(c.get("phone"), 40)
        cust.account_status = cls._coerce_str(c.get("accountStatus"), 30)
        sr = c.get("suspensionReason")
        if isinstance(sr, dict):
            cust.suspension_code = cls._coerce_str(sr.get("reasonCode"), 40)
            cust.suspension_notes = cls._coerce_str(sr.get("notes"), 1000)
            cust.suspension_reason = cls._coerce_str(
                sr.get("notes") or sr.get("reason") or sr.get("reasonCode")
            )
        else:
            cust.suspension_reason = cls._coerce_str(sr)
            cust.suspension_code = None
            cust.suspension_notes = None
        cust.email_verified = cls._coerce_bool(c.get("emailVerified"))
        cust.phone_verified = cls._coerce_bool(c.get("phoneVerified"))
        cust.identity_verified = cls._coerce_bool(c.get("identityVerified"))
        cust.identity_verification_status = cls._coerce_str(c.get("identityVerificationStatus"), 40)
        cust.home_branch_id = c.get("homeBranchId") if isinstance(c.get("homeBranchId"), int) else None
        cust.partner_name = cls._coerce_str(c.get("partnerName", "").strip() if isinstance(c.get("partnerName"), str) else c.get("partnerName"), 100)
        cust.outstanding_debt = cls._coerce_float(c.get("outstandingDebt"))
        cust.date_of_birth = cls._parse_dt(c.get("dateOfBirth"))
        cust.signed_terms = cls._coerce_bool(c.get("signedTerms"))
        cust.received_helmet_vest = cls._coerce_bool(c.get("recievedHelmetAndVest"))
        cust.registration_status = cls._coerce_str(c.get("registrationStatus"), 40)
        cust.email_updates = cls._coerce_bool(c.get("emailUpdates"))
        cust.text_updates = cls._coerce_bool(c.get("textUpdates"))
        cust.commands_blocked = cls._coerce_bool(c.get("commandsBlocked"))
        cust.registered_at = cls._parse_dt(c.get("createdAt"))
        cust.first_rental_started_at = cls._parse_dt(c.get("firstRentalStartedAt"))
        cust.last_login = cls._parse_dt(c.get("lastLogin"))
        cust.updated_at = cls._parse_dt(c.get("updatedAt")) or datetime.utcnow()

    @classmethod
    async def sync_customers_delta(cls, db: AsyncSession, max_pages: int = None) -> Dict:
        """Newest-updated customers (sorted updatedAt desc) — catches new
        registrations, suspensions and verification changes each cycle."""
        max_pages = max_pages or cls.CUSTOMERS_DELTA_PAGES
        url = f"{LegacyConfig.BASE}/dashboard/customers"
        total = 0
        try:
          for page in range(max_pages):
            async with cls._get_fetch_semaphore():
                resp = await request_with_auth_retry("GET", url, params={
                    "size": cls.CUSTOMERS_PAGE_SIZE,
                    "sort": "updatedAt,desc",
                    "skipCount": "true",
                })
            if resp.status_code != 200:
                logger.warning(f"Customer delta sync failed: {resp.status_code}")
                break
            data = resp.json().get("data") or []
            if not data:
                break
            async with cls._get_write_lock():
                for c in data:
                    cid = c.get("id")
                    if not cid:
                        continue
                    cust = await db.get(Customer, cid)
                    if not cust:
                        cust = Customer(id=cid)
                        db.add(cust)
                    cls._apply_customer(cust, c)
                await db.commit()
            total += len(data)
            break  # one page is enough for the delta
        except Exception as e:
            await db.rollback()
            logger.warning(f"Customer delta sync error (isolated): {e}")
        if total:
            cls._vlog(f"✅ Customer delta: {total} rows")
        return {"synced": total}

    @classmethod
    async def sync_customers_backfill(
        cls, db: AsyncSession, max_pages: int = None, restart: bool = False
    ) -> Dict:
        """Full customer directory sweep ordered by updatedAt desc.

        The legacy endpoint's default keyset is id desc and dead-ends on the
        first id gap: it returns an empty page with hasMore=false even though
        older customers still exist, which used to stop the id-cursor backfill
        early and mark it DONE. Ordering by updatedAt desc walks every customer
        regardless of id gaps; nextCursor is the last row id and resumes cleanly
        across runs. Cursor/DONE are committed with each page so progress is
        never lost."""
        max_pages = max_pages or cls.CUSTOMERS_BACKFILL_PAGES
        if restart:
            await cls._set_state(db, cls.CUSTOMERS_BACKFILL_CURSOR, "")
            await db.commit()
        saved = await cls._get_state(db, cls.CUSTOMERS_BACKFILL_CURSOR)
        if saved == "DONE":
            return {"synced": 0, "done": True}
        cursor = saved or None
        url = f"{LegacyConfig.BASE}/dashboard/customers"
        total = 0
        done = False
        for _ in range(max_pages):
            params = {
                "size": cls.CUSTOMERS_PAGE_SIZE,
                "sort": "updatedAt,desc",
                "skipCount": "true",
            }
            if cursor:
                params["cursor"] = cursor
            async with cls._get_fetch_semaphore():
                resp = await request_with_auth_retry("GET", url, params=params)
            if resp.status_code != 200:
                logger.warning(f"Customer backfill failed: {resp.status_code}")
                break
            body = resp.json()
            data = body.get("data") or []
            next_cursor = body.get("nextCursor")
            has_more = (
                bool(body.get("hasMore"))
                and bool(next_cursor)
                and str(next_cursor) != str(cursor)
            )
            if not data:
                async with cls._get_write_lock():
                    await cls._set_state(db, cls.CUSTOMERS_BACKFILL_CURSOR, "DONE")
                    await db.commit()
                done = True
                break
            async with cls._get_write_lock():
                for c in data:
                    cid = c.get("id")
                    if not cid:
                        continue
                    cust = await db.get(Customer, cid)
                    if not cust:
                        cust = Customer(id=cid)
                        db.add(cust)
                    cls._apply_customer(cust, c)
                await cls._set_state(
                    db,
                    cls.CUSTOMERS_BACKFILL_CURSOR,
                    str(next_cursor) if has_more else "DONE",
                )
                await db.commit()
            total += len(data)
            cursor = next_cursor
            if not has_more:
                done = True
                break
        cls._vlog(f"✅ Customer backfill: {total} rows (done={done})")
        return {"synced": total, "done": done}

    @classmethod
    async def sync_customer_detail(cls, db: AsyncSession, customer_id: int) -> Optional[dict]:
        """GET /dashboard/customers/{id} (read-only) and apply the full profile."""
        resp = await request_with_auth_retry(
            "GET", f"{LegacyConfig.BASE}/dashboard/customers/{customer_id}"
        )
        if resp.status_code != 200:
            logger.warning(f"Customer detail fetch failed for {customer_id}: {resp.status_code}")
            return None
        payload = resp.json()
        c = payload.get("data") if isinstance(payload, dict) and "data" in payload else payload
        if not isinstance(c, dict) or not c.get("id"):
            return None
        async with DB_WRITE_LOCK:
            cust = await db.get(Customer, customer_id)
            if not cust:
                cust = Customer(id=customer_id)
                db.add(cust)
            cls._apply_customer(cust, c)
            await db.commit()
        return c

    # ---------- RENTAL HISTORY ----------
    @classmethod
    async def sync_rental_history(cls, db: AsyncSession, bike_id: int, days_back: int = 1) -> Dict:
        try:
            from_time = datetime.utcnow() - timedelta(days=days_back)
            to_time = datetime.utcnow()
            url = (
                f"{LegacyConfig.BASE}/vehicles/logs/paged"
                f"?index=0&take=100"
                f"&from={from_time.strftime('%Y-%m-%dT%H:%M:%S.000Z')}"
                f"&to={to_time.strftime('%Y-%m-%dT%H:%M:%S.000Z')}"
                f"&bikeId={bike_id}"
            )
            resp = await request_with_auth_retry("GET", url)
            if resp.status_code != 200:
                return {"synced": 0, "skipped": 0, "error": f"HTTP {resp.status_code}"}
            events = resp.json().get("data", [])
            synced, skipped = 0, 0
            latest_pos = None
            latest_pos_ts = None
            for ev in events:
                if not ev.get("eventId"):
                    skipped += 1
                    continue
                ts = ev.get("ts")
                event_type = ev.get("eventType")
                if not ts or not event_type:
                    skipped += 1
                    continue
                try:
                    source_ts = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                except Exception:
                    source_ts = datetime.utcnow()
                pos = ev.get("pos")
                if isinstance(pos, dict) and pos.get("lat") is not None:
                    if latest_pos_ts is None or ts > latest_pos_ts:
                        latest_pos_ts = ts
                        latest_pos = pos
                stmt = select(FleetEvent).where(
                    FleetEvent.entity_id == str(bike_id),
                    FleetEvent.source_timestamp == source_ts,
                    FleetEvent.event_type == event_type
                )
                if (await db.execute(stmt)).scalar_one_or_none():
                    skipped += 1
                    continue
                payload = ev.get("payload", {})
                message = payload.get("message") or f"{event_type.replace('_', ' ').title()}"
                fleet_event = FleetEvent(
                    entity_type="BIKE",
                    entity_id=str(bike_id),
                    source="LEGACY_EVENT_STREAM",
                    event_type=event_type,
                    payload=json.dumps({
                        "eventId": ev.get("eventId"),
                        "eventClass": ev.get("eventClass"),
                        "customerId": ev.get("customerId"),
                        "rentalId": ev.get("rentalId"),
                        "stationId": ev.get("stationId"),
                        "portId": ev.get("portId"),
                        "bikeId": ev.get("bikeId"),
                        "userId": ev.get("userId"),
                        "userDisplayName": ev.get("userDisplayName"),
                        "pos": ev.get("pos"),
                        "message": message,
                        "licensePlate": ev.get("licensePlate"),
                        "ts": ts
                    }),
                    source_timestamp=source_ts
                )
                db.add(fleet_event)
                synced += 1
            await db.commit()

            # Keep the bike's GPS fresh from the newest event carrying a position.
            if latest_pos is not None:
                bike = await db.get(Bike, bike_id)
                lng = latest_pos.get("lon") or latest_pos.get("lng")
                if bike is not None and lng is not None:
                    bike.last_lat = float(latest_pos.get("lat"))
                    bike.last_lng = float(lng)
                    await db.commit()

            return {"synced": synced, "skipped": skipped, "error": None}
        except Exception as e:
            return {"synced": 0, "skipped": 0, "error": str(e)}

    @classmethod
    async def sync_all_rental_histories(
        cls, db: AsyncSession, days_back: int = 1, max_bikes: Optional[int] = None
    ) -> Dict:
        """Bounded repair sweep — refresh rental-history events for recent or
        flagged bikes only.

        This is a manual repair tool (exposed at POST /admin/sync-all-histories).
        It used to iterate every bike in the fleet (~2k sequential legacy calls)
        which can never finish before the next run and hammers the provider. The
        global event stream already covers history continuously, so this only
        needs to touch bikes that are recently active or currently flagged.
        """
        active_days = max(1, int(getattr(settings, "RENTAL_HISTORY_SYNC_ACTIVE_DAYS", 3)))
        if max_bikes is None:
            max_bikes = max(1, int(getattr(settings, "RENTAL_HISTORY_SYNC_MAX_BIKES", 200)))
        max_bikes = max(1, int(max_bikes))
        cutoff = datetime.utcnow() - timedelta(days=active_days)
        flagged_states = FLAGGED_SERVICE_STATES

        rows = (await db.execute(
            select(
                Bike.id, Bike.updated_at, Bike.last_moved_at, Bike.last_online,
                Bike.service_state_code, Bike.legacy_service_state_code,
            )
        )).all()

        def _stamps(r):
            return [r.updated_at, r.last_moved_at, r.last_online]

        def _is_flagged(r):
            return (
                (r.service_state_code or "").upper() in flagged_states
                or (r.legacy_service_state_code or "").upper() in flagged_states
            )

        def _is_recent(r):
            return any(s is not None and s >= cutoff for s in _stamps(r))

        def _recency(r):
            vals = [s for s in _stamps(r) if s is not None]
            return max(vals).timestamp() if vals else 0.0

        scoped = [r for r in rows if _is_flagged(r) or _is_recent(r)]
        scoped.sort(key=lambda r: (not _is_flagged(r), -_recency(r)))
        targets = scoped[:max_bikes]

        total_events = 0
        errors = []
        logger.info(
            f"🔄 Rental-history sweep: {len(targets)}/{len(rows)} bikes "
            f"(recent<={active_days}d or flagged, cap {max_bikes})"
        )
        for row in targets:
            try:
                res = await cls.sync_rental_history(db, row.id, days_back)
                if res.get("error"):
                    errors.append({"bike_id": row.id, "error": res["error"]})
                total_events += res.get("synced", 0)
            except Exception as e:
                errors.append({"bike_id": row.id, "error": str(e)})
        logger.info(f"✅ Rental-history sweep completed: {total_events} events")
        return {
            "fleet_size": len(rows),
            "scoped_bikes": len(targets),
            "active_days": active_days,
            "max_bikes": max_bikes,
            "synced_events": total_events,
            "errors": errors,
        }


# ============================================================
# Module-level wrappers (these are what main.py / scripts import)
# ============================================================
async def process_legacy_batch(vehicles_data: list, db: AsyncSession) -> dict:
    return await LegacyFleetSyncer.process_legacy_batch(vehicles_data, db)


async def process_legacy_stations_batch(stations_data: list, db: AsyncSession) -> dict:
    return await LegacyFleetSyncer.process_legacy_stations_batch(stations_data, db)
