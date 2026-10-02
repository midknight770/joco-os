#!/usr/bin/env python3
"""Build a compact, anonymized demo snapshot of the JOCO OS mirror.

Reads the live database READ-ONLY, copies it, drops the append-only history
(`fleet_events`, `rental_tracks`, closed rentals) and closes the anonymization
gap by:

  * anonymizing customer names + emails (everything else kept verbatim),
  * synthesizing a plausible recent history so the demo isn't hollow —
    ~30 days of completed rentals (fleet economics), ~2 days of fleet events
    (activity stream), and GPS polylines for the last few days (replay/trails),
  * seeding the pass-catalog cache so economics can price subscriptions offline.

    venv/bin/python scripts/export_demo.py
    venv/bin/python scripts/export_demo.py --out demo/joco_demo.db --no-history
"""
import argparse
import gzip
import json
import math
import os
import random
import shutil
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta

FIRST_NAMES = [
    "Alex", "Sam", "Jordan", "Taylor", "Morgan", "Casey", "Riley", "Jamie",
    "Avery", "Quinn", "Cameron", "Drew", "Hayden", "Reese", "Skyler", "Emerson",
    "Rowan", "Sawyer", "Parker", "Charlie", "Amari", "Kai", "Noor", "Priya",
    "Diego", "Mateo", "Lucas", "Maya", "Layla", "Omar", "Yara", "Ivan",
    "Nina", "Theo", "Zara", "Leo", "Mila", "Hugo", "Iris", "Elena",
]

LAST_NAMES = [
    "Rivera", "Bennett", "Hayes", "Nguyen", "Okafor", "Silva", "Rossi",
    "Kowalski", "Haddad", "Costa", "Novak", "Dubois", "Weber", "Moreau",
    "Fischer", "Andersson", "Petrov", "Yamamoto", "Kim", "Patel", "Osei",
    "Mensah", "Diallo", "Traore", "Ferrari", "Marino", "Bauer", "Lindqvist",
    "Santos", "Reyes", "Flores", "Cruz", "Ortiz", "Mehta", "Chowdhury",
    "Ivanov", "Sokolov", "Larsen", "Bianchi", "Cohen",
]

PASSES = [
    ("7 Day Pass", "WEEKLY", 79.0),
    ("24 Hour Pass", "DAILY", 24.0),
    ("6 Hour Pass", "HOURLY", 15.0),
]

EVENT_TYPES = [
    ("UNLOCK_SUCCESS", "Unlocked"),
    ("LOCK_SUCCESS", "Locked"),
    ("DOCK_COMPLETE", "Docked"),
    ("UNDOCK_SUCCESS", "Undocked"),
    ("VEHICLE_COMMAND_SUCCESS", "Command succeeded"),
    ("BLE_LOG_AUDIT", "Ble Log Audit"),
    ("RESERVE_VEHICLE", "Reserved"),
    ("RENTAL_CREATED", "Rental started"),
    ("RENTAL_COMPLETED", "Rental ended"),
    ("VEHICLE_CHARGING_STARTED", "Charging started"),
    ("VEHICLE_CHARGING_STOPPED", "Charging stopped"),
    ("LOCK_ATTEMPT_FAILED", "Lock attempt failed"),
    ("UNLOCK_DEVICE_UNREACHABLE", "Unlock device unreachable"),
    ("VEHICLE_LOW_BATTERY", "Low battery"),
]

NOW = datetime.utcnow()
SYNTHETIC_RENTAL_BASE = 9_000_000


def parse_args():
    ap = argparse.ArgumentParser(description="Export an anonymized demo snapshot.")
    ap.add_argument("--source", default="joco_fleet.db", help="live database (read-only)")
    ap.add_argument("--out", default="demo/joco_demo.db", help="output path (will be gzipped)")
    ap.add_argument("--keep-raw", action="store_true", help="keep the uncompressed .db")
    ap.add_argument("--history-days", type=int, default=30, help="days of synthetic rental history")
    ap.add_argument("--no-history", action="store_true", help="state-only: no synthetic history")
    return ap.parse_args()


def copy_database(source: str, out: str) -> None:
    src = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    try:
        try:
            src.execute("VACUUM INTO ?", (out,))
        except sqlite3.OperationalError:
            dst = sqlite3.connect(out)
            src.backup(dst)
            dst.close()
    finally:
        src.close()


def prune(con: sqlite3.Connection) -> None:
    con.execute("PRAGMA foreign_keys=OFF")
    con.executescript(
        """
        DELETE FROM fleet_events;
        DELETE FROM rental_tracks;
        DELETE FROM rentals WHERE status NOT IN ('ACTIVE', 'RESERVED');
        DELETE FROM sync_state;
        """
    )


def anonymize(con: sqlite3.Connection) -> None:
    rng = random.Random(20261001)
    for (cid,) in con.execute("select id from customers").fetchall():
        con.execute(
            "update customers set first_name=?, last_name=?, email=? where id=?",
            (rng.choice(FIRST_NAMES), rng.choice(LAST_NAMES), f"rider.{cid}@example.com", cid),
        )
    con.execute(
        "update trip_report_rows "
        "set customer_email = 'rider.' || coalesce(rental_id, id) || '@example.com'"
    )


def _encode_value(value: int) -> str:
    value = ~(value << 1) if value < 0 else (value << 1)
    chars = []
    while value >= 0x20:
        chars.append(chr((0x20 | (value & 0x1F)) + 63))
        value >>= 5
    chars.append(chr(value + 63))
    return "".join(chars)


def encode_polyline(points, precision: int = 5) -> str:
    factor = 10 ** precision
    out = []
    prev_lat = prev_lng = 0
    for lat, lng in points:
        lat_i = int(round(lat * factor))
        lng_i = int(round(lng * factor))
        out.append(_encode_value(lat_i - prev_lat))
        out.append(_encode_value(lng_i - prev_lng))
        prev_lat, prev_lng = lat_i, lng_i
    return "".join(out)


def _walk(rng, lat, lng, n):
    pts = [(lat, lng)]
    for _ in range(n - 1):
        meters = rng.uniform(40, 160)
        bearing = rng.uniform(0, 2 * math.pi)
        dlat = (meters * math.cos(bearing)) / 111_320.0
        dlng = (meters * math.sin(bearing)) / (111_320.0 * max(math.cos(math.radians(lat)), 0.1))
        lat += dlat
        lng += dlng
        pts.append((lat, lng))
    return pts


def synthesize(con: sqlite3.Connection, history_days: int) -> None:
    rng = random.Random(424242)
    bike_ids = [r[0] for r in con.execute("select id from bikes")]
    customer_ids = [r[0] for r in con.execute("select id from customers limit 20000")]
    stations = con.execute("select id, lat, lng from stations where lat is not null").fetchall()
    if not bike_ids or not customer_ids:
        return

    weight = [6, 6, 5, 4, 4, 3, 2, 2, 2, 2, 2, 1, 1, 1]
    types = [e[0] for e in EVENT_TYPES]
    messages = {e[0]: e[1] for e in EVENT_TYPES}

    # --- completed rentals over the history window (economic + operational depth)
    rental_rows = []
    purchase_id = 5_000_000
    rid = SYNTHETIC_RENTAL_BASE
    per_day = 210
    for day in range(history_days):
        for _ in range(rng.randint(per_day - 60, per_day + 60)):
            rid += 1
            bike_id = rng.choice(bike_ids)
            cust = rng.choice(customer_ids)
            start_dt = NOW - timedelta(days=day, seconds=rng.randint(0, 86399))
            dur = rng.randint(4, 85)
            end_dt = start_dt + timedelta(minutes=dur)
            dist = dur * rng.uniform(90, 260)
            pass_name, pass_type, _price = rng.choices(PASSES, weights=[5, 4, 3])[0]
            purchase_id += 1
            overage = round(rng.uniform(2, 18), 2) if rng.random() < 0.08 else None
            st = rng.choice(stations)
            en = rng.choice(stations)
            start_s = start_dt.strftime("%Y-%m-%d %H:%M:%S.%f")
            end_s = end_dt.strftime("%Y-%m-%d %H:%M:%S.%f")
            rental_rows.append((
                rid, cust, bike_id, "COMPLETED",
                start_s, end_s, dur, round(dist, 1), 1,
                pass_name, pass_type, purchase_id, overage,
                st[1], st[2], en[1], en[2], st[0], en[0],
                start_s,
            ))
    con.executemany(
        """
        insert into rentals
        (id, customer_id, bike_id, status, started_at, ended_at, duration_minutes,
         distance_meters, branch_id, pass_name, pass_type, purchase_id,
         overage_total, start_lat, start_lng, end_lat, end_lng,
         start_station_id, end_station_id, legacy_created_at)
        values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        rental_rows,
    )

    # --- fleet events over the last ~2 days (activity stream + trail chapters)
    event_rows = []
    total_events = 4000
    for i in range(total_events):
        bike_id = rng.choice(bike_ids)
        et = rng.choices(types, weights=weight)[0]
        ts = NOW - timedelta(seconds=rng.randint(0, 2 * 86400))
        payload = {
            "eventId": str(uuid.uuid4()),
            "eventClass": "VEHICLE",
            "bikeId": bike_id,
            "message": messages[et],
            "ts": ts.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
        }
        if et in ("UNDOCK_SUCCESS", "UNLOCK_SUCCESS", "LOCK_SUCCESS", "DOCK_COMPLETE"):
            payload["pos"] = {"lat": rng.uniform(40.70, 40.80), "lng": rng.uniform(-74.02, -73.94)}
        event_rows.append((
            "BIKE", str(bike_id), "LEGACY_EVENT_STREAM", et,
            json.dumps(payload),
            ts.strftime("%Y-%m-%d %H:%M:%S.%f"),
            ts.strftime("%Y-%m-%d %H:%M:%S.%f"),
        ))
    con.executemany(
        "insert into fleet_events (entity_type, entity_id, source, event_type, payload, source_timestamp, created_at) "
        "values (?,?,?,?,?,?,?)",
        event_rows,
    )

    # --- GPS polylines for recent/active rentals (replay + trails)
    track_targets = [r[0] for r in con.execute(
        "select id from rentals where status = 'ACTIVE' order by started_at desc limit 240"
    )]
    track_targets += [r[0] for r in con.execute(
        "select id from rentals where status = 'COMPLETED' order by started_at desc limit 60"
    )]
    track_rows = []
    for rental_id in track_targets:
        st = rng.choice(stations)
        pts = _walk(rng, st[1], st[2], rng.randint(18, 34))
        start = NOW - timedelta(minutes=rng.randint(5, 360))
        cap = start.strftime("%Y-%m-%d %H:%M:%S.%f")
        exp = (start + timedelta(minutes=15)).strftime("%Y-%m-%d %H:%M:%S.%f")
        track_rows.append((rental_id, encode_polyline(pts), cap, exp))
    con.executemany(
        "insert into rental_tracks (rental_id, polyline, captured_at, expires_at) values (?,?,?,?)",
        track_rows,
    )

    # --- seed the pass-catalog cache so economics prices subscriptions offline
    catalog = {name: price for name, _t, price in PASSES}
    con.execute(
        "insert or replace into sync_state (key, value, updated_at) values (?,?,?)",
        ("pass_catalog_cache", json.dumps(catalog), NOW.strftime("%Y-%m-%d %H:%M:%S")),
    )


def summarize(con: sqlite3.Connection, out: str) -> None:
    print(f"demo snapshot: {out}  ({os.path.getsize(out) / 1e6:.1f} MB uncompressed)")
    tables = [
        r[0] for r in con.execute(
            "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name"
        )
    ]
    for t in tables:
        n = con.execute(f"select count(*) from '{t}'").fetchone()[0]
        if n:
            print(f"  {t:<24}{n:>10,}")


def main() -> int:
    args = parse_args()
    if not os.path.exists(args.source):
        sys.exit(f"source database not found: {args.source}")

    out = args.out
    gz = out + ".gz"
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    for path in (out, gz):
        if os.path.exists(path):
            os.remove(path)

    print(f"copying {args.source} -> {out} (consistent snapshot)…")
    copy_database(args.source, out)

    con = sqlite3.connect(out)
    try:
        prune(con)
        anonymize(con)
        if not args.no_history:
            synthesize(con, args.history_days)
        con.commit()
        con.execute("VACUUM")
        con.commit()
        summarize(con, out)
    finally:
        con.close()

    with open(out, "rb") as fi, gzip.open(gz, "wb", compresslevel=9) as fo:
        shutil.copyfileobj(fi, fo, length=1 << 20)
    if not args.keep_raw:
        os.remove(out)
    print(f"compressed: {gz}  ({os.path.getsize(gz) / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
