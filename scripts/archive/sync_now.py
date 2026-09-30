import asyncio
import httpx
from app.config import settings
from app.database import AsyncSessionLocal
from app.services.legacy_syncer import process_legacy_stations_batch, process_legacy_batch

async def trigger_full_sync():
    print("\n⚡ [JOCO OS Quick-Sync] Connecting to api.jocofleet.com...")
    base_url = getattr(settings, "LEGACY_API_BASE", "https://api.jocofleet.com/api").rstrip("/")
    token = getattr(settings, "LEGACY_AUTH_TOKEN", None)

    headers = {
        "Accept": "application/json",
        "User-Agent": "JOCO-OS-Core/5.3"
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    async with httpx.AsyncClient(timeout=30.0) as client:
        # 1. Fetch Stations
        print("📍 Fetching physical station hardware...")
        st_res = await client.get(f"{base_url}/stations", headers=headers)
        if st_res.status_code == 200:
            st_data = st_res.json()
            raw_stations = st_data if isinstance(st_data, list) else (st_data.get("stations") or st_data.get("data") or [])
            async with AsyncSessionLocal() as session:
                st_result = await process_legacy_stations_batch(raw_stations, session)
                print(f"✔ Stations Synced: {st_result.get('synced_stations')} stations ({st_result.get('synced_ports')} dock ports)")
        else:
            print(f"❌ Stations fetch failed (HTTP {st_res.status_code}): {st_res.text[:100]}")

        # 2. Fetch Vehicles via Cursor
        print("\n🚲 Ingesting fleet assets across all NYC branches...")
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
                print(f"❌ Batch #{batch} failed (HTTP {v_res.status_code}): {v_res.text[:100]}")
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
                v_res = await process_legacy_batch(items, session)
                batch_synced = v_res.get("total_synced", 0)
                total_synced += batch_synced
                print(f"  • Batch #{batch}: Ingested {batch_synced} bikes (Total: {total_synced})")

            last_item = items[-1]
            next_cursor = (data.get("nextCursor") if isinstance(data, dict) else None) or last_item.get("cursor") or last_item.get("id")
            if str(next_cursor) == str(cursor):
                break
            cursor = next_cursor
            batch += 1
            await asyncio.sleep(0.1)

    print(f"\n✨ [Sync Complete] Total Active Fleet in DB: {total_synced} vehicles.\n")

if __name__ == "__main__":
    asyncio.run(trigger_full_sync())
