import asyncio
import httpx
import os
import re
from app.config import settings
from app.database import AsyncSessionLocal
from app.services.legacy_syncer import process_legacy_stations_batch, process_legacy_batch

def update_env_file(new_token, new_refresh=None):
    env_path = os.path.expanduser("~/joco-backend/.env")
    if not os.path.exists(env_path):
        return
    with open(env_path, "r") as f:
        content = f.read()

    content = re.sub(r'LEGACY_AUTH_TOKEN=.*', f'LEGACY_AUTH_TOKEN={new_token}', content)
    if new_refresh:
        content = re.sub(r'LEGACY_REFRESH_TOKEN=.*', f'LEGACY_REFRESH_TOKEN={new_refresh}', content)

    with open(env_path, "w") as f:
        f.write(content)
    print("✔ Updated .env with fresh supervisor tokens.")

async def refresh_and_sync():
    base_url = getattr(settings, "LEGACY_API_BASE", "https://api.jocofleet.com/api").rstrip("/")
    refresh_token = getattr(settings, "LEGACY_REFRESH_TOKEN", None)

    if not refresh_token:
        print("❌ No LEGACY_REFRESH_TOKEN found in .env. Use Option 2 below.")
        return

    print("🔄 Attempting supervisor session refresh with api.jocofleet.com...")
    async with httpx.AsyncClient(timeout=30.0) as client:
        rf_res = await client.post(
            f"{base_url}/auth/refresh",
            json={"token": refresh_token},
            headers={"Content-Type": "application/json", "Accept": "application/json"}
        )

        if rf_res.status_code not in [200, 201]:
            print(f"❌ Session refresh rejected (HTTP {rf_res.status_code}): {rf_res.text}")
            print("\n👉 Your supervisor login session timed out. Use Option 2 to re-authenticate in 5 seconds.")
            return

        data = rf_res.json()
        new_token = data.get("token")
        new_refresh = data.get("refreshToken")
        update_env_file(new_token, new_refresh)

        headers = {
            "Authorization": f"Bearer {new_token}",
            "Accept": "application/json",
            "User-Agent": "JOCO-OS-Core/5.3"
        }

        # 1. Sync Stations
        print("\n📍 Ingesting physical stations...")
        st_res = await client.get(f"{base_url}/stations", headers=headers)
        if st_res.status_code == 200:
            st_data = st_res.json()
            raw_stations = st_data if isinstance(st_data, list) else (st_data.get("stations") or st_data.get("data") or [])
            async with AsyncSessionLocal() as session:
                st_result = await process_legacy_stations_batch(raw_stations, session)
                print(f"✔ Stations Synced: {st_result.get('synced_stations')} stations ({st_result.get('synced_ports')} dock ports)")

        # 2. Sync Vehicles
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
    asyncio.run(refresh_and_sync())
