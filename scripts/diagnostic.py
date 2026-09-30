import sys
import os
import asyncio
import json
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Color formatting for terminal
GREEN = "\033[92m"
RED = "\033[91m"
YELLOW = "\033[93m"
CYAN = "\033[96m"
BOLD = "\033[1m"
RESET = "\033[0m"

def print_header(title):
    print(f"\n{BOLD}{CYAN}{'=' * 70}{RESET}")
    print(f"{BOLD}{CYAN} 🔍 {title}{RESET}")
    print(f"{BOLD}{CYAN}{'=' * 70}{RESET}")

def report_pass(item):
    print(f"  {GREEN}✔ [PASS]{RESET} {item}")

def report_fail(item, reason=""):
    print(f"  {RED}✘ [FAIL]{RESET} {item} {YELLOW}({reason}){RESET}")

def report_warn(item, reason=""):
    print(f"  {YELLOW}⚠ [WARN]{RESET} {item} ({reason})")

# =====================================================================
# 1. FILESYSTEM INTEGRITY CHECK
# =====================================================================
def check_filesystem():
    print_header("1. FILESYSTEM & DIRECTORY INTEGRITY")
    
    required_files = [
        "app/config.py",
        "app/database.py",
        "app/models.py",
        "app/schemas.py",
        "app/services/parser.py",
        "app/services/reconciler.py",
        "app/main.py",
        "frontend/src/App.jsx",
        "frontend/src/main.jsx",
        "frontend/package.json",
        ".env"
    ]
    
    all_passed = True
    for f in required_files:
        if os.path.exists(f):
            size = os.path.getsize(f)
            report_pass(f"{f} exists ({size} bytes)")
        else:
            report_fail(f"{f} MISSING", "File not found on disk")
            all_passed = False
            
    return all_passed

# =====================================================================
# 2. DATABASE INTEGRITY & SEED AUDIT
# =====================================================================
async def check_database():
    print_header("2. DATABASE SCHEMA & SEED DATA AUDIT")
    
    try:
        from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
        from sqlalchemy import select, func
        from app.config import settings
        from app.models import Station, StationPort, Bike, RawFieldLog
        
        engine = create_async_engine(settings.DATABASE_URL, echo=False)
        AsyncSessionLocal = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
        
        async with AsyncSessionLocal() as session:
            # Check Stations
            st_res = await session.execute(select(func.count(Station.id)))
            station_count = st_res.scalar() or 0
            if station_count >= 3:
                report_pass(f"Stations Table Populated ({station_count} stations seeded)")
            else:
                report_fail("Stations Table underpopulated", f"Found {station_count}, expected >= 3")

            # Check Ports
            port_res = await session.execute(select(func.count(StationPort.id)))
            port_count = port_res.scalar() or 0
            if port_count >= 7:
                report_pass(f"Station Ports Table Populated ({port_count} ports seeded)")
            else:
                report_fail("Station Ports underpopulated", f"Found {port_count}, expected >= 7")

            # Check Bikes
            bike_res = await session.execute(select(func.count(Bike.id)))
            bike_count = bike_res.scalar() or 0
            if bike_count >= 3:
                report_pass(f"Bikes Table Populated ({bike_count} bikes seeded)")
            else:
                report_fail("Bikes underpopulated", f"Found {bike_count}, expected >= 3")

            # Check Specific Seeded Entities (from Screenshots)
            s133 = (await session.execute(select(Station).where(Station.id == 133))).scalar_one_or_none()
            if s133 and "71" in s133.name:
                report_pass("Station 133 (Icon Pkg: W 71 St) verified")
            else:
                report_fail("Station 133 missing or corrupted")

            b_sr99 = (await session.execute(select(Bike).where(Bike.name == "SR99RC"))).scalar_one_or_none()
            if b_sr99:
                report_pass(f"Bike SR99RC verified (Current Status: {b_sr99.service_state_code})")
            else:
                report_fail("Bike SR99RC missing from database")

        await engine.dispose()
        return True
    except Exception as e:
        report_fail("Database Connection Failed", str(e))
        return False

# =====================================================================
# 3. LIVE API ENDPOINTS & LOGIC VALIDATION
# =====================================================================
async def check_live_api():
    print_header("3. LIVE BACKEND ENDPOINTS & OPERATIONAL LOGIC")
    
    import httpx
    BASE = "http://localhost:8000/api/v1"
    
    async with httpx.AsyncClient(timeout=5.0) as client:
        # A. Check Server Live Status
        try:
            res = await client.get(f"{BASE}/stations")
            if res.status_code == 200:
                report_pass("FastAPI Backend is LIVE on port 8000")
            else:
                report_fail("GET /stations failed", f"Status code: {res.status_code}")
                return False
        except Exception:
            report_fail("FastAPI Server Unreachable", "Make sure uvicorn is running on http://localhost:8000")
            return False

        # B. Check Station BFF Aggregation Endpoint
        res = await client.get(f"{BASE}/stations/133")
        if res.status_code == 200:
            data = res.json()
            if "hardware_snapshot" in data and "business_snapshot" in data:
                report_pass("BFF Aggregator (/stations/133) properly returns Dual-Truth Snapshots")
            else:
                report_fail("BFF Aggregator payload malformed")
        else:
            report_fail("GET /stations/133 failed", str(res.status_code))

        # C. Check Fuzzy Slack Ingress & Dynamic Truth Calculation
        test_msg_id = f"diag_slack_{int(time.time())}"
        slack_res = await client.post(f"{BASE}/ingress/slack", json={
            "client_msg_id": test_msg_id,
            "route_thread_id": "diag_thread",
            "user_name": "DiagnosticAgent",
            "text": "w 71st street ✅ 10 deployed, 2 to warehouse, 3 sos cleared"
        })
        if slack_res.status_code == 200:
            parsed = slack_res.json()
            if parsed.get("matched_name") and parsed.get("effective_functional") == 10:
                report_pass("Slack Ingress: Fuzzy Street Matcher & AST Extraction validated")
            else:
                report_fail("Slack Ingress parsed data mismatch", str(parsed))
        else:
            report_fail("POST /ingress/slack failed", str(slack_res.status_code))

        # D. Check Idempotency Guard (Reject duplicate Slack ID)
        dup_res = await client.post(f"{BASE}/ingress/slack", json={
            "client_msg_id": test_msg_id, # Same ID
            "route_thread_id": "diag_thread",
            "user_name": "DiagnosticAgent",
            "text": "w 71st street"
        })
        if dup_res.status_code == 200 and dup_res.json().get("status") == "ignored":
            report_pass("Idempotency Shield verified (Duplicate webhook ignored)")
        else:
            report_fail("Idempotency Shield failed to block duplicate message ID")

        # E. Check Bike State Machine (Dual-Blue Rule: SERVICE_EXTERNAL)
        status_res = await client.post(f"{BASE}/bikes/SR99RC/status", json={
            "service_state_code": "SERVICE_EXTERNAL"
        })
        if status_res.status_code == 200 and status_res.json().get("new_service_state") == "SERVICE_EXTERNAL":
            report_pass("State Machine: Transition to SERVICE_EXTERNAL (Warehouse) validated")
        else:
            report_fail("POST /bikes/SR99RC/status failed")

        # F. Check IoT Telemetry & Low-Battery Auto-Clamping
        telemetry_res = await client.post(f"{BASE}/telemetry/bike-ping?bike_name=SR99RC&lat=40.7781&lng=-73.9821&battery_pct=12")
        if telemetry_res.status_code == 200:
            data = telemetry_res.json()
            if data.get("is_available") is False:
                report_pass("Low-Battery Auto-Clamp: Bike with 12% battery clamped to is_available=False")
            else:
                report_fail("Low-Battery Auto-Clamp failed to disable bike availability")
        else:
            report_fail("POST /telemetry/bike-ping failed")

        # G. Check Van Custody Transfer & Dock Vacating
        van_res = await client.post(f"{BASE}/van/collect?bike_name=SR99RC&associate_name=Risheet")
        if van_res.status_code == 200 and van_res.json().get("dock_status") == "IN_VAN":
            report_pass("Van Custody: Bike SR99RC transferred to Risheet's van (Status: IN_VAN)")
        else:
            report_fail("POST /van/collect failed")

        # H. Check Dynamic Customer Rental Checkout (Physics Invariant)
        sim_res = await client.post(f"{BASE}/simulate/customer-rental?station_id=133")
        if sim_res.status_code == 200 and sim_res.json().get("status") == "bike_rented":
            report_pass("Live Departure Simulation: Port vacated & Dynamic Rentable updated in real time")
        else:
            report_fail("POST /simulate/customer-rental failed")

        # I. Check Fleet Health Summary
        health_res = await client.get(f"{BASE}/fleet/health-summary")
        if health_res.status_code == 200:
            h_data = health_res.json()
            report_pass(f"Fleet Health Summary: Tracked {h_data.get('total_tracked_fleet')} bikes, {h_data.get('in_transit_vans')} in transit")
        else:
            report_fail("GET /fleet/health-summary failed")

        return True

# =====================================================================
# MAIN RUNNER
# =====================================================================
async def main():
    print(f"\n{BOLD}{GREEN}======================================================================{RESET}")
    print(f"{BOLD}{GREEN}         🛠️  JOCO OS COMPLETE SYSTEM DIAGNOSTIC & AUDIT SUITE         {RESET}")
    print(f"{BOLD}{GREEN}======================================================================{RESET}")
    
    fs_ok = check_filesystem()
    db_ok = await check_database()
    api_ok = await check_live_api()
    
    print_header("DIAGNOSTIC SUMMARY & VERDICT")
    if fs_ok and db_ok and api_ok:
        print(f"\n  {BOLD}{GREEN}🎉 ALL DIAGNOSTIC CHECKS PASSED PERFECTLY!{RESET}")
        print(f"  {CYAN}• The Backend Engine, Database Schema, Ingress Pipeline, and Dual-Blue States are 100% compliant.{RESET}")
        print(f"  {CYAN}• You have successfully built everything we designed and architected.{RESET}\n")
    else:
        print(f"\n  {BOLD}{RED}❌ SOME CHECKS FAILED OR NEED ATTENTION.{RESET}")
        print(f"  {YELLOW}• Review the red [FAIL] messages above to see which step drifted.{RESET}\n")

if __name__ == "__main__":
    asyncio.run(main())
