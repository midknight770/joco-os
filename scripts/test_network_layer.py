import asyncio
import httpx
import sqlite3
from datetime import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.config import settings

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

GREEN = "\033[92m"
RED = "\033[91m"
YELLOW = "\033[93m"
CYAN = "\033[96m"
BOLD = "\033[1m"
RESET = "\033[0m"

async def test_network():
    print(f"\n{BOLD}{CYAN}{'=' * 65}{RESET}")
    print(f"{BOLD}{CYAN} 🌐 JOCO OS NETWORK LAYER & BRIDGE VERIFICATION PROBE{RESET}")
    print(f"{BOLD}{CYAN}{'=' * 65}{RESET}\n")

    # 1. Check Configuration in .env
    print(f"{BOLD}1. Checking Configuration (.env)...{RESET}")
    if not settings.LEGACY_AUTH_TOKEN:
        print(f"  {RED}✘ LEGACY_AUTH_TOKEN is missing or empty in .env{RESET}")
        return
    else:
        print(f"  {GREEN}✔ LEGACY_AUTH_TOKEN loaded ({settings.LEGACY_AUTH_TOKEN[:20]}...){RESET}")

    if not settings.LEGACY_REFRESH_TOKEN:
        print(f"  {YELLOW}⚠ LEGACY_REFRESH_TOKEN is missing (auto-refresh disabled){RESET}")
    else:
        print(f"  {GREEN}✔ LEGACY_REFRESH_TOKEN loaded ({settings.LEGACY_REFRESH_TOKEN[:20]}...){RESET}")

    print(f"  {GREEN}✔ Sync Interval: {settings.LEGACY_SYNC_INTERVAL_SECONDS}s | Enabled: {settings.LEGACY_SYNC_ENABLED}{RESET}\n")

    # 2. Test Live Handshake with api.jocofleet.com
    print(f"{BOLD}2. Testing Live HTTP Handshake with api.jocofleet.com...{RESET}")
    headers = {
        "Authorization": f"Bearer {settings.LEGACY_AUTH_TOKEN}",
        "Accept": "application/json",
        "User-Agent": "JOCO-OS-Probe/5.2"
    }

    async with httpx.AsyncClient(timeout=10.0) as client:
        # Test Stations Endpoint
        try:
            st_res = await client.get(f"{settings.LEGACY_API_BASE}/dashboard/stations", headers=headers)
            if st_res.status_code == 200:
                data = st_res.json()
                count = len(data) if isinstance(data, list) else len(data.get("stations", data.get("content", [])))
                print(f"  {GREEN}✔ [200 OK] Stations Handshake Successful! (Received {count} stations){RESET}")
            elif st_res.status_code == 401:
                print(f"  {RED}✘ [401 Unauthorized] Access token expired or invalid.{RESET}")
                if settings.LEGACY_REFRESH_TOKEN:
                    print(f"  {YELLOW}🔄 Attempting auto-refresh with refreshToken...{RESET}")
                    rf_res = await client.post(f"{settings.LEGACY_API_BASE}/auth/refresh", json={"refreshToken": settings.LEGACY_REFRESH_TOKEN})
                    if rf_res.status_code == 200:
                        print(f"  {GREEN}✔ Refresh Endpoint WORKS! New token acquired.{RESET}")
                    else:
                        print(f"  {RED}✘ Refresh failed: {rf_res.status_code} - {rf_res.text}{RESET}")
            else:
                print(f"  {RED}✘ Stations request failed: {st_res.status_code}{RESET}")
        except Exception as e:
            print(f"  {RED}✘ Connection to legacy API failed: {e}{RESET}")

        # Test Vehicles Endpoint
        try:
            v_res = await client.get(f"{settings.LEGACY_API_BASE}/dashboard/vehicles?size=20", headers=headers)
            if v_res.status_code == 200:
                v_data = v_res.json()
                v_count = len(v_data) if isinstance(v_data, list) else len(v_data.get("vehicles", v_data.get("content", [])))
                print(f"  {GREEN}✔ [200 OK] Vehicles Handshake Successful! (Sample batch received: {v_count} bikes){RESET}")
            else:
                print(f"  {RED}✘ Vehicles request failed: {v_res.status_code}{RESET}")
        except Exception as e:
            print(f"  {RED}✘ Vehicles connection error: {e}{RESET}")

    # 3. Check SQLite Database Write Freshness
    print(f"\n{BOLD}3. Checking joco_fleet.db Write Activity...{RESET}")
    try:
        conn = sqlite3.connect(os.path.join(ROOT, "joco_fleet.db"))
        cursor = conn.cursor()
        
        row = cursor.execute("SELECT max(updated_at), count(*) FROM bikes").fetchone()
        latest_ts, total_bikes = row[0], row[1]
        
        print(f"  • Total Tracked Bikes in DB  : {total_bikes}")
        print(f"  • Latest Database Write Time : {latest_ts or 'None'}")
        
        if latest_ts:
            latest_dt = datetime.fromisoformat(str(latest_ts).replace("Z", ""))
            seconds_ago = (datetime.utcnow() - latest_dt).total_seconds()
            if seconds_ago < 60:
                print(f"  {GREEN}✔ Database is LIVE! Last write was {int(seconds_ago)}s ago.{RESET}")
            else:
                print(f"  {YELLOW}⚠ Database has not updated in {int(seconds_ago)}s (check if uvicorn is running).{RESET}")
        conn.close()
    except Exception as e:
        print(f"  {RED}✘ Could not inspect joco_fleet.db: {e}{RESET}")

    print(f"\n{BOLD}{CYAN}{'=' * 65}{RESET}\n")

if __name__ == "__main__":
    asyncio.run(test_network())
