import sqlite3
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.environ.get("JOCO_DB_PATH", os.path.join(ROOT, "joco_fleet.db"))

if not os.path.exists(DB_PATH):
    print(f"❌ Database not found at: {DB_PATH}")
    exit(1)

conn = sqlite3.connect(DB_PATH)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

print("\n" + "=" * 80)
print(" 📊 JOCO OS COMPLETE FLEET & STATION DATABASE AUDIT")
print("=" * 80)

# 1. Station Breakdown
print("\n--- 1. STATION AUDIT LEDGER ---")
stations = cursor.execute("SELECT * FROM stations").fetchall()
for s in stations:
    s_id = s["id"]
    st_name = s["name"]
    tot_docks = s["total_docks"]
    audit_cnt = s["last_human_audit_count"]
    audit_ext = s["last_human_audit_ext"]
    audit_time = s["last_human_audit_at"] or "None"
    
    ports = cursor.execute(
        "SELECT state, COUNT(*) as count FROM station_ports WHERE station_id = ? GROUP BY state", 
        (s_id,)
    ).fetchall()
    port_summary = {p["state"]: p["count"] for p in ports}
    occ_ports = port_summary.get("OCCUPIED", 0)
    vac_ports = port_summary.get("VACANT", 0)
    bikes_at_st = cursor.execute("SELECT COUNT(*) FROM bikes WHERE station_id = ?", (s_id,)).fetchone()[0]
    
    print(f"📍 Station #{s_id} | {st_name}")
    print(f"   • Total Docks: {tot_docks}")
    print(f"   • Hardware Ports: {occ_ports} Occupied / {vac_ports} Vacant")
    print(f"   • Linked Bikes in DB: {bikes_at_st}")
    print(f"   • Level 1 Field Audit: {audit_cnt} Deployed, {audit_ext} External (At: {audit_time})")

# 2. Fleet Status Summary
print("\n--- 2. FLEET STATUS BREAKDOWN ---")
status_counts = cursor.execute("SELECT service_state_code, COUNT(*) as count FROM bikes GROUP BY service_state_code").fetchall()
for sc in status_counts:
    st_code = sc["service_state_code"]
    cnt = sc["count"]
    print(f"   • {st_code}: {cnt} bikes")

dock_counts = cursor.execute("SELECT dock_status, COUNT(*) as count FROM bikes GROUP BY dock_status").fetchall()
print("\n--- 3. DOCK & TRANSIT BREAKDOWN ---")
for dc in dock_counts:
    d_status = dc["dock_status"]
    cnt = dc["count"]
    print(f"   • {d_status}: {cnt} bikes")

low_batt = cursor.execute("SELECT COUNT(*) FROM bikes WHERE battery_pct < 20").fetchone()[0]
in_van = cursor.execute("SELECT COUNT(*) FROM bikes WHERE in_custody_of IS NOT NULL OR dock_status = 'IN_VAN'").fetchone()[0]
total_bikes = cursor.execute("SELECT COUNT(*) FROM bikes").fetchone()[0]

print("\n--- 4. TELEMETRY & HEALTH SUMMARY ---")
print(f"   • Total Tracked Bikes: {total_bikes}")
print(f"   • Low Battery Warnings (<20%): {low_batt}")
print(f"   • Currently In-Transit in Vans: {in_van}")

# 5. Sample of 10 Ingested Bikes
print("\n--- 5. RECENTLY INGESTED FLEET ASSETS (Sample 10) ---")
sample_bikes = cursor.execute("SELECT name, service_state_code, dock_status, station_id, battery_pct, in_custody_of FROM bikes LIMIT 10").fetchall()
print(f"{'BIKE CODE':<12} | {'STATUS':<18} | {'DOCK STATE':<12} | {'STATION':<12} | {'BATT':<6} | {'CUSTODY':<12}")
print("-" * 80)
for b in sample_bikes:
    b_name = b["name"]
    s_code = b["service_state_code"]
    d_stat = b["dock_status"]
    s_id_val = b["station_id"]
    st_label = f"#{s_id_val}" if s_id_val else "None"
    batt = f"{b['battery_pct']}%"
    custody = b["in_custody_of"] or "None"
    print(f"{b_name:<12} | {s_code:<18} | {d_stat:<12} | {st_label:<12} | {batt:<6} | {custody:<12}")

conn.close()
print("\n" + "=" * 80 + "\n")
