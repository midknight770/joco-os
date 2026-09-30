import sqlite3
import asyncio
import httpx
import os
from sqlalchemy.future import select
from app.config import settings
from app.database import AsyncSessionLocal
from app.models import Bike, Station, StationPort

# 1. PHYSICAL SQLITE SCHEMA MIGRATION
def auto_migrate_sqlite():
    db_path = os.path.expanduser("~/joco-backend/joco_fleet.db")
    print(f"\n🔧 [Migration] Inspecting SQLite database at: {db_path}")
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()

    # Required columns and their SQLite types for 'bikes'
    bike_cols = {
        "ble_key": "VARCHAR(50)",
        "branch_name": "VARCHAR(100) DEFAULT 'New York City'",
        "hub_lock_state": "VARCHAR(20) DEFAULT 'LOCKED'",
        "charging_state": "VARCHAR(30) DEFAULT 'NOT_CHARGING'",
        "is_locally_pinned": "BOOLEAN DEFAULT 0",
        "local_override_source": "VARCHAR(50)",
        "local_override_reason": "VARCHAR(255)",
        "last_status_override_at": "DATETIME",
        "legacy_service_state_code": "VARCHAR(50)",
        "legacy_last_synced_at": "DATETIME",
        "last_trip_end_at": "DATETIME",
        "is_admin_locked": "BOOLEAN DEFAULT 0",
        "admin_lock_reason": "VARCHAR(255)",
        "has_contradiction": "BOOLEAN DEFAULT 0",
        "contradiction_details": "VARCHAR(255)",
        "estimated_range_km": "FLOAT DEFAULT 0.0",
        "odometer_km": "FLOAT DEFAULT 0.0",
        "lock_state": "VARCHAR(20) DEFAULT 'LOCKED'",
        "is_in_rental": "BOOLEAN DEFAULT 0"
    }

    # Fetch existing columns in 'bikes' table
    cursor.execute("PRAGMA table_info(bikes);")
    existing_cols = {row[1] for row in cursor.fetchall()}

    added = 0
    for col_name, col_type in bike_cols.items():
        if col_name not in existing_cols:
            try:
                cursor.execute(f"ALTER TABLE bikes ADD COLUMN {col_name} {col_type};")
                print(f"  ✔ Added missing column to bikes: {col_name}")
                added += 1
            except Exception as e:
                print(f"  ⚠ Could not add {col_name}: {e}")

    # Inspect 'station_ports' table
    cursor.execute("PRAGMA table_info(station_ports);")
    existing_port_cols = {row[1] for row in cursor.fetchall()}
    if "is_faulty" not in existing_port_cols:
        cursor.execute("ALTER TABLE station_ports ADD COLUMN is_faulty BOOLEAN DEFAULT 0;")
        print("  ✔ Added missing column to station_ports: is_faulty")
        added += 1

    conn.commit()
    conn.close()
    print(f"✨ [Migration Complete] {added} columns verified/added to SQLite tables.\n")


# 2. FULL FLEET INGESTION SWEEP
async def run_sync():
    auto_migrate_sqlite()

    base_url = getattr(settings, "LEGACY_API_BASE", "https://api.jocofleet.com/api").rstrip("/")
    token = getattr(settings, "LEGACY_AUTH_TOKEN", None)

    if not token:
        print("❌ No LEGACY_AUTH_TOKEN found in .env.")
        return

    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "User-Agent": "JOCO-OS-Core/5.3"
    }

    async with httpx.AsyncClient(timeout=35.0) as client:
        # A. Ingest Stations
        print("📍 Fetching physical station hardware...")
        st_res = await client.get(f"{base_url}/stations", headers=headers)
        if st_res.status_code == 200:
            raw_stations = st_res.json()
            if isinstance(raw_stations, dict):
                raw_stations = raw_stations.get("stations") or raw_stations.get("data") or []

            async with AsyncSessionLocal() as session:
                for st in raw_stations:
                    st_id = int(st["id"])
                    coords = (st.get("position") or {}).get("coordinates") or []
                    lng = float(coords[0]) if len(coords) > 0 and coords[0] is not None else None
                    lat = float(coords[1]) if len(coords) > 1 and coords[1] is not None else None
                    raw_ports = st.get("ports") or []

                    q = await session.execute(select(Station).filter_by(id=st_id))
                    existing_st = q.scalars().first()
                    if existing_st:
                        existing_st.name = st.get("name") or existing_st.name
                        existing_st.total_docks = len(raw_ports) or existing_st.total_docks
                        if lat: existing_st.lat = lat
                        if lng: existing_st.lng = lng
                    else:
                        session.add(Station(
                            id=st_id,
                            name=st.get("name") or f"Station #{st_id}",
                            address=st.get("address") or "",
                            total_docks=len(raw_ports),
                            lat=lat,
                            lng=lng
                        ))
                    await session.commit()

                    for p in raw_ports:
                        p_id = str(p.get("id")).strip()
                        p_state = str(p.get("state") or "VACANT").upper()
                        pq = await session.execute(select(StationPort).filter_by(id=p_id))
                        existing_port = pq.scalars().first()
                        if existing_port:
                            existing_port.state = p_state
                            existing_port.station_id = st_id
                        else:
                            session.add(StationPort(id=p_id, station_id=st_id, state=p_state))
                    await session.commit()
            print("✔ Physical stations & dock ports synced.")

        # B. Ingest All Fleet Vehicles
        print("\n🚲 Ingesting live fleet assets (21 pages)...")
        cursor = None
        seen_ids = set()
        total_synced = 0
        batch = 1

        while batch <= 50:
            url = (
                f"{base_url}/dashboard/vehicles?size=100&cursor={cursor}&sort=updatedAt,desc&branchId=1&skipCount=true"
                if cursor else
                f"{base_url}/dashboard/vehicles?size=100&sort=updatedAt,desc&branchId=1&skipCount=true"
            )
            v_res = await client.get(url, headers=headers)
            if v_res.status_code != 200:
                print(f"❌ Batch #{batch} HTTP {v_res.status_code}: {v_res.text[:100]}")
                break

            data = v_res.json()
            items = data if isinstance(data, list) else (data.get("data") or data.get("vehicles") or data.get("content") or [])
            if not items:
                break

            current_ids = {str(item.get("id") or item.get("vehicleId")) for item in items if (item.get("id") or item.get("vehicleId"))}
            if current_ids and current_ids.issubset(seen_ids):
                break
            seen_ids.update(current_ids)

            async with AsyncSessionLocal() as session:
                for item in items:
                    bike_id = item.get("id") or item.get("vehicleId")
                    if not bike_id:
                        continue
                    bike_id = int(bike_id)

                    raw_name = item.get("name") or item.get("licensePlate") or item.get("VIN") or item.get("qrCode")
                    name = str(raw_name).strip() if raw_name and not isinstance(raw_name, dict) else f"BK-{bike_id}"

                    latest_state = item.get("vehicleLatestState") or {}
                    if not isinstance(latest_state, dict):
                        latest_state = {}

                    raw_batt = latest_state.get("batteryPct") if latest_state.get("batteryPct") is not None else item.get("batteryPct")
                    battery_pct = 0
                    is_online = bool(item.get("isOnline", True))
                    if raw_batt is not None:
                        try:
                            val = float(raw_batt)
                            battery_pct = int(val * 100) if 0.0 < val <= 1.0 else max(0, min(100, int(val)))
                        except Exception:
                            battery_pct = 0
                            is_online = False

                    raw_state_obj = item.get("serviceState")
                    incoming_state = (
                        str(raw_state_obj.get("code") or raw_state_obj.get("name") or "FUNCTIONAL").upper()
                        if isinstance(raw_state_obj, dict) else
                        str(item.get("serviceStateCode") or item.get("status") or "FUNCTIONAL").upper()
                    )
                    if incoming_state in ["3", "OK", "ACTIVE", "READY"]: incoming_state = "FUNCTIONAL"
                    elif incoming_state in ["1", "2", "MAINTENANCE", "REPAIR", "WORKSHOP"]: incoming_state = "SERVICE_WORKSHOP"
                    elif incoming_state in ["EXTERNAL", "OFFSITE", "SERVICE_EXTERNAL", "33", "4"]: incoming_state = "SERVICE_EXTERNAL"
                    elif incoming_state in ["COLLECT", "COLLECTION"]: incoming_state = "COLLECT"

                    raw_station_id = item.get("stationId") or (item.get("connectedStation") or {}).get("id")
                    station_id = int(raw_station_id) if raw_station_id else None

                    raw_dock = str(item.get("dockStatus") or latest_state.get("dockStatus") or "").upper()
                    dock_status = "DOCKED" if (station_id or "DOCK" in raw_dock) else "UNDOCKED"

                    raw_lat, raw_lng = None, None
                    pos_top = item.get("position") or {}
                    coords = pos_top.get("coordinates") if isinstance(pos_top, dict) else None
                    if coords and len(coords) >= 2:
                        raw_lng, raw_lat = float(coords[0]), float(coords[1])
                    elif isinstance(latest_state.get("position"), dict):
                        raw_lat = float(latest_state["position"].get("lat") or 0.0)
                        raw_lng = float(latest_state["position"].get("lon") or latest_state["position"].get("lng") or 0.0)

                    rental_state = str(item.get("rentalState") or "").lower()
                    is_in_rental = bool(item.get("IsInRental") or rental_state in ["in-trip", "driving", "in_rental"])
                    is_available = (battery_pct >= 20 and incoming_state == "FUNCTIONAL" and dock_status == "DOCKED" and not is_in_rental and is_online)

                    ble_key = str(item.get("bleKey") or item.get("BLEKey") or "") or None
                    raw_hub_locked = item.get("hubLockStatus") or latest_state.get("hubLockStatus") or item.get("isLocked")
                    hub_lock_state = "LOCKED" if str(raw_hub_locked).lower() in ["locked", "true", "1"] else "UNLOCKED"
                    raw_charging = str(item.get("chargingState") or latest_state.get("chargingState") or "Not charging").upper()
                    charging_state = "CHARGING" if "CHARG" in raw_charging and "NOT" not in raw_charging else "NOT_CHARGING"

                    q = await session.execute(select(Bike).filter_by(id=bike_id))
                    bike = q.scalars().first()

                    if bike:
                        bike.name = name
                        bike.vin = str(item.get("VIN") or item.get("vin") or "") or None
                        bike.iot_imei = str(item.get("iotIMEI") or item.get("imei") or "") or None
                        bike.ble_key = ble_key
                        bike.battery_pct = battery_pct
                        bike.hub_lock_state = hub_lock_state
                        bike.charging_state = charging_state
                        bike.service_state_code = incoming_state if not bike.is_locally_pinned else bike.service_state_code
                        bike.legacy_service_state_code = incoming_state
                        bike.dock_status = dock_status
                        bike.station_id = station_id
                        bike.is_available = is_available
                        bike.is_in_rental = is_in_rental
                        bike.is_online = is_online
                        if raw_lat: bike.last_lat = raw_lat
                        if raw_lng: bike.last_lng = raw_lng
                    else:
                        session.add(Bike(
                            id=bike_id,
                            name=name,
                            vin=str(item.get("VIN") or item.get("vin") or "") or None,
                            iot_imei=str(item.get("iotIMEI") or item.get("imei") or "") or None,
                            ble_key=ble_key,
                            battery_pct=battery_pct,
                            hub_lock_state=hub_lock_state,
                            charging_state=charging_state,
                            service_state_code=incoming_state,
                            legacy_service_state_code=incoming_state,
                            dock_status=dock_status,
                            station_id=station_id,
                            is_available=is_available,
                            is_in_rental=is_in_rental,
                            is_online=is_online,
                            last_lat=raw_lat,
                            last_lng=raw_lng
                        ))

                    await session.commit()
                    total_synced += 1

            print(f"  • Batch #{batch}: Ingested {len(items)} bikes (Total: {total_synced})")
            last_item = items[-1]
            next_cursor = (data.get("nextCursor") if isinstance(data, dict) else None) or last_item.get("cursor") or last_item.get("id")
            if str(next_cursor) == str(cursor):
                break
            cursor = next_cursor
            batch += 1
            await asyncio.sleep(0.08)

    print(f"\n🎉 [COMPLETE] Successfully synchronized {total_synced} vehicles into joco_fleet.db!\n")

if __name__ == "__main__":
    asyncio.run(run_sync())
