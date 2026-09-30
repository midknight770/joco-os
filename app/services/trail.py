# app/services/trail.py
"""Bike trail engine — the dense, seamless GPS trail for one bike.

Primary source is the per-rental geometry legacy already gives us
(`rental_tracks.polyline`, a Google-encoded polyline), which is what makes the
trail continuous instead of a handful of event pings. `fleet_events.pos` fills
the gaps between rentals (moves while idle/service) and supplies the event
chapters. Legacy stays read-only; everything derives from the local mirror.
"""
import json
import logging
import math
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Bike, FleetEvent, Rental, RentalTrack, Station

logger = logging.getLogger("joco.trail")

TRAIL_MOMENTS = {
    "RENTAL_CREATED": ("Rental started", "#38BDF8"),
    "RESERVATION_CREATED": ("Reserved", "#9D4EDD"),
    "UNLOCK_SUCCESS": ("Unlocked", "#38BDF8"),
    "UNDOCK_SUCCESS": ("Undocked", "#00E5FF"),
    "LOCK_SUCCESS": ("Locked", "#FFD166"),
    "DOCK_COMPLETE": ("Docked", "#00FF66"),
    "VEHICLE_DOCKED": ("Docked", "#00FF66"),
    "RENTAL_COMPLETED": ("Rental ended", "#FFD166"),
    "STAFF_END_TRIP": ("Staff ended trip", "#8A96A3"),
    "VEHICLE_CHARGING_STARTED": ("Charging started", "#D4FF00"),
    "VEHICLE_CHARGING_STOPPED": ("Charging stopped", "#D4FF00"),
    "CONCIERGE_SWAP_BATTERY": ("Battery swapped", "#D4FF00"),
    "VEHICLE_LOW_BATTERY": ("Low battery", "#da702c"),
}

TRAIL_CHAPTER_EVENTS = {
    "RENTAL_CREATED",
    "RENTAL_COMPLETED",
    "RESERVATION_CREATED",
    "DOCK_COMPLETE",
    "VEHICLE_DOCKED",
    "STAFF_END_TRIP",
    "CONCIERGE_SWAP_BATTERY",
    "VEHICLE_LOW_BATTERY",
    "VEHICLE_CHARGING_STARTED",
    "VEHICLE_CHARGING_STOPPED",
}

DOCK_EVENTS = {"DOCK_COMPLETE", "VEHICLE_DOCKED"}
MAX_PLAUSIBLE_SPEED_KMH = 40.0
MIN_MOVING_SPEED_KMH = 2.0
GAP_SECONDS = 1800
GAP_METERS = 5000.0
DEDUPE_SECONDS = 90
DEDUPE_METERS = 15.0
SIMPLIFY_TOLERANCE_M = 2.0
STOP_RADIUS_M = 60.0
STOP_MIN_SECONDS = 240.0
STATION_MATCH_M = 200.0
DEFAULT_FALLBACK_SPEED_KMH = 12.0


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def decode_polyline(encoded: Optional[str]) -> List[Tuple[float, float]]:
    """Decode a Google-encoded polyline into [(lat, lng), ...]."""
    points: List[Tuple[float, float]] = []
    if not encoded:
        return points
    index = lat = lng = 0
    size = len(encoded)
    try:
        while index < size:
            for is_lat in (True, False):
                shift = result = 0
                while True:
                    b = ord(encoded[index]) - 63
                    index += 1
                    result |= (b & 0x1F) << shift
                    shift += 5
                    if b < 0x20:
                        break
                delta = ~(result >> 1) if (result & 1) else (result >> 1)
                if is_lat:
                    lat += delta
                else:
                    lng += delta
            points.append((lat / 1e5, lng / 1e5))
    except Exception:
        return points
    return points


def _point_segment_m(plat, plng, alat, alng, blat, blng) -> float:
    k = max(0.1, math.cos(math.radians(plat)))
    px, py = plng * k, plat
    ax, ay = alng * k, alat
    bx, by = blng * k, blat
    dx, dy = bx - ax, by - ay
    if dx == 0.0 and dy == 0.0:
        return haversine_m(plat, plng, alat, alng)
    t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    cx, cy = ax + t * dx, ay + t * dy
    return math.hypot((px - cx) / k, py - cy) * 111320.0


def simplify_segment(points: List[Dict], tolerance_m: float = SIMPLIFY_TOLERANCE_M) -> List[Dict]:
    """Douglas–Peucker on lat/lng, so shape is preserved while point count drops."""
    n = len(points)
    if n < 3:
        return points
    keep = [False] * n
    keep[0] = keep[n - 1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = points[a]["lat"], points[a]["lng"]
        bx, by = points[b]["lat"], points[b]["lng"]
        max_d, idx = -1.0, -1
        for i in range(a + 1, b):
            d = _point_segment_m(points[i]["lat"], points[i]["lng"], ax, ay, bx, by)
            if d > max_d:
                max_d, idx = d, i
        if max_d > tolerance_m and idx != -1:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for i, p in enumerate(points) if keep[i]]


def _track_points(polyline: str, started: Optional[datetime], ended: Optional[datetime], rental_id: int) -> List[Dict]:
    """Decode a rental polyline and interpolate timestamps by cumulative distance."""
    coords = decode_polyline(polyline)
    if len(coords) < 2 or started is None:
        return []
    cumulative = [0.0]
    for i in range(1, len(coords)):
        cumulative.append(
            cumulative[-1]
            + haversine_m(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
        )
    total = cumulative[-1]
    if ended is None or ended <= started:
        minutes = max(5.0, (total / 1000.0) / DEFAULT_FALLBACK_SPEED_KMH * 60.0)
        ended = started + timedelta(minutes=minutes)
    span = max(1.0, (ended - started).total_seconds())
    out = []
    for i, (la, lo) in enumerate(coords):
        frac = (cumulative[i] / total) if total > 0 else (i / (len(coords) - 1))
        out.append({
            "lat": la,
            "lng": lo,
            "ts": started + timedelta(seconds=span * frac),
            "event_type": "TRACK",
            "source": "track",
            "rental_id": rental_id,
        })
    return out


def _nearest_station(lat: float, lng: float, stations: List[Tuple[str, float, float]], within_m: float = STATION_MATCH_M) -> Optional[str]:
    best_name, best_d = None, within_m
    for name, slat, slng in stations:
        d = haversine_m(lat, lng, slat, slng)
        if d <= best_d:
            best_d, best_name = d, name
    return best_name


def _dwell_chapters(points: List[Dict], stations: List[Tuple[str, float, float]]) -> List[Dict]:
    chapters = []
    i = 0
    n = len(points)

    def at(p):
        return datetime.fromisoformat(p["t"])

    while i < n:
        j = i + 1
        while j < n:
            d = haversine_m(points[i]["lat"], points[i]["lng"], points[j]["lat"], points[j]["lng"])
            if d > STOP_RADIUS_M or (at(points[j]) - at(points[i])).total_seconds() > 6 * 3600:
                break
            j += 1
        duration = (at(points[j - 1]) - at(points[i])).total_seconds()
        if j - i >= 3 and duration >= STOP_MIN_SECONDS:
            lat, lng = round(points[i]["lat"], 6), round(points[i]["lng"], 6)
            chapters.append({
                "kind": "stop",
                "label": "Parked",
                "event_type": "DWELL",
                "color": "#b7b1a4",
                "started_at": points[i]["t"],
                "ended_at": points[j - 1]["t"],
                "duration_min": round(duration / 60.0, 1),
                "lat": lat,
                "lng": lng,
                "station_id": None,
                "station_name": _nearest_station(lat, lng, stations),
                "rental_id": None,
            })
            i = j
        else:
            i += 1
    return chapters


def _collapse_chapters(chapters: List[Dict]) -> List[Dict]:
    chapters.sort(key=lambda c: c["started_at"])
    out: List[Dict] = []
    for c in chapters:
        if out:
            prev = out[-1]
            same = (
                prev["kind"] == c["kind"]
                and prev.get("label") == c.get("label")
                and prev.get("station_name") == c.get("station_name")
            )
            if same:
                try:
                    gap = (
                        datetime.fromisoformat(c["started_at"])
                        - datetime.fromisoformat(prev["ended_at"])
                    ).total_seconds()
                except Exception:
                    gap = 10 ** 9
                if gap <= 600:
                    prev["ended_at"] = max(prev["ended_at"], c["ended_at"])
                    if c.get("duration_min"):
                        prev["duration_min"] = round(
                            (prev.get("duration_min") or 0) + c["duration_min"], 1
                        )
                    continue
        out.append(c)
    return out[-40:]


async def build_bike_trail(
    db: AsyncSession,
    bike_id: int,
    hours: int = 6,
    from_ts: Optional[str] = None,
    to_ts: Optional[str] = None,
) -> Dict:
    hours = min(max(hours, 1), 24 * 14)
    now = datetime.utcnow()
    since, until = now - timedelta(hours=hours), now
    if from_ts:
        try:
            since = datetime.fromisoformat(from_ts.replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            pass
    if to_ts:
        try:
            until = datetime.fromisoformat(to_ts.replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            pass

    station_rows = (await db.execute(select(Station.id, Station.name, Station.lat, Station.lng))).all()
    station_name = {s.id: s.name for s in station_rows}
    station_points = [(s.name, s.lat, s.lng) for s in station_rows if s.lat is not None and s.lng is not None]

    track_points: List[Dict] = []
    rental_rows = (await db.execute(
        select(Rental.id, Rental.started_at, Rental.ended_at, RentalTrack.polyline)
        .join(RentalTrack, RentalTrack.rental_id == Rental.id)
        .where(Rental.bike_id == bike_id)
        .where(Rental.started_at <= until)
        .where(or_(
            Rental.ended_at.is_(None),
            Rental.ended_at >= since - timedelta(hours=2),
        ))
        .order_by(Rental.started_at.asc())
    )).all()
    for rid, started, ended, polyline in rental_rows:
        for tp in _track_points(polyline, started, ended, rid):
            if since <= tp["ts"] <= until:
                track_points.append(tp)

    events: List[Dict] = []
    event_points: List[Dict] = []
    seen_events = set()
    event_rows = (await db.execute(
        select(FleetEvent)
        .where(FleetEvent.entity_id == str(bike_id))
        .where(FleetEvent.source_timestamp >= since)
        .where(FleetEvent.source_timestamp <= until)
        .order_by(FleetEvent.source_timestamp.asc())
        .limit(4000)
    )).scalars().all()
    for ev in event_rows:
        if ev.source_timestamp is None:
            continue
        try:
            payload = json.loads(ev.payload) if ev.payload else {}
        except Exception:
            payload = {}
        ts = ev.source_timestamp
        et = ev.event_type or "UNKNOWN"
        moment = TRAIL_MOMENTS.get(et)
        message = payload.get("message") or ""
        pos = payload.get("pos")
        if moment:
            key = (et, message, int(ts.timestamp() // 60))
            if key not in seen_events:
                seen_events.add(key)
                station_id = payload.get("stationId")
                station_label = station_name.get(station_id) if et in DOCK_EVENTS and station_id else None
                events.append({
                    "t": ts.isoformat(),
                    "event_type": et,
                    "label": moment[0],
                    "color": moment[1],
                    "lat": pos.get("lat") if isinstance(pos, dict) else None,
                    "lng": (pos.get("lon") or pos.get("lng")) if isinstance(pos, dict) else None,
                    "rental_id": payload.get("rentalId"),
                    "station_id": station_id,
                    "station_name": station_label,
                    "message": message,
                })
        if not isinstance(pos, dict) or pos.get("lat") is None:
            continue
        lng = pos.get("lon") if pos.get("lon") is not None else pos.get("lng")
        if lng is None:
            continue
        event_points.append({
            "lat": float(pos["lat"]),
            "lng": float(lng),
            "ts": ts,
            "event_type": et,
            "source": "event",
            "rental_id": payload.get("rentalId"),
        })

    merged = sorted(track_points + event_points, key=lambda p: p["ts"])
    deduped: List[Dict] = []
    for p in merged:
        if deduped:
            prev = deduped[-1]
            dt = abs((p["ts"] - prev["ts"]).total_seconds())
            d = haversine_m(prev["lat"], prev["lng"], p["lat"], p["lng"])
            if dt < DEDUPE_SECONDS and d < DEDUPE_METERS:
                continue
        deduped.append(p)

    points: List[Dict] = []
    seg = 0
    distance_m = moving_s = top_speed = 0.0
    gap_count = 0
    prev = None
    for p in deduped:
        step_m = speed = None
        if prev is not None:
            dt = (p["ts"] - prev["ts"]).total_seconds()
            d = haversine_m(prev["lat"], prev["lng"], p["lat"], p["lng"])
            raw_speed = (d / dt * 3.6) if dt > 0 else None
            same_track = p.get("rental_id") is not None and p.get("rental_id") == prev.get("rental_id")
            if same_track and raw_speed is not None and raw_speed > MAX_PLAUSIBLE_SPEED_KMH:
                continue
            if dt <= 0 or dt > GAP_SECONDS or d > GAP_METERS or (raw_speed is not None and raw_speed > MAX_PLAUSIBLE_SPEED_KMH):
                seg += 1
                gap_count += 1
            else:
                step_m = round(d, 1)
                speed = raw_speed
                if speed is not None and speed >= MIN_MOVING_SPEED_KMH:
                    distance_m += d
                    top_speed = max(top_speed, speed)
                    moving_s += dt
        points.append({
            "lat": round(p["lat"], 6),
            "lng": round(p["lng"], 6),
            "t": p["ts"].isoformat(),
            "event_type": p["event_type"],
            "source": p.get("source", "event"),
            "speed_kmh": round(speed, 1) if speed is not None else None,
            "step_m": step_m,
            "seg": seg,
        })
        prev = p

    simplified: List[Dict] = []
    current_seg: Optional[int] = None
    bucket: List[Dict] = []
    for pt in points:
        if current_seg is None or pt["seg"] != current_seg:
            if bucket:
                simplified.extend(simplify_segment(bucket))
            bucket = [pt]
            current_seg = pt["seg"]
        else:
            bucket.append(pt)
    if bucket:
        simplified.extend(simplify_segment(bucket))

    chapters: List[Dict] = []
    for e in events:
        if e["event_type"] not in TRAIL_CHAPTER_EVENTS:
            continue
        label = e["label"]
        chapters.append({
            "kind": "event",
            "label": label,
            "event_type": e["event_type"],
            "color": e["color"],
            "started_at": e["t"],
            "ended_at": e["t"],
            "duration_min": None,
            "lat": e["lat"],
            "lng": e["lng"],
            "station_id": e.get("station_id"),
            "station_name": e.get("station_name"),
            "rental_id": e.get("rental_id"),
        })
    chapters.extend(_dwell_chapters(points, station_points))
    chapters = _collapse_chapters(chapters)

    candidates: List[Dict] = []
    if points:
        candidates.append({"lat": points[-1]["lat"], "lng": points[-1]["lng"], "at": points[-1]["t"], "src": "point"})

    track_row = (await db.execute(
        select(Rental.id, Rental.started_at, Rental.ended_at, RentalTrack.polyline)
        .join(RentalTrack, RentalTrack.rental_id == Rental.id)
        .where(Rental.bike_id == bike_id)
        .where(Rental.started_at >= now - timedelta(days=30))
        .order_by(Rental.started_at.desc())
        .limit(1)
    )).first()
    if track_row and track_row.polyline:
        coords = decode_polyline(track_row.polyline)
        if coords:
            la, lo = coords[-1]
            at = track_row.ended_at or track_row.started_at
            candidates.append({"lat": round(la, 6), "lng": round(lo, 6), "at": at.isoformat() if at else None, "src": "track"})

    if not points:
        # A positioned event older than the window still beats nothing.
        recent = (await db.execute(
            select(FleetEvent)
            .where(FleetEvent.entity_id == str(bike_id))
            .where(FleetEvent.source_timestamp >= now - timedelta(days=30))
            .order_by(FleetEvent.source_timestamp.desc())
            .limit(200)
        )).scalars().all()
        for ev in recent:
            try:
                payload = json.loads(ev.payload) if ev.payload else {}
            except Exception:
                payload = {}
            pos = payload.get("pos")
            if isinstance(pos, dict) and pos.get("lat") is not None:
                lng = pos.get("lon") if pos.get("lon") is not None else pos.get("lng")
                if lng is not None:
                    candidates.append({
                        "lat": round(float(pos["lat"]), 6),
                        "lng": round(float(lng), 6),
                        "at": ev.source_timestamp.isoformat() if ev.source_timestamp else None,
                        "src": "event",
                    })
                    break

    bike_row = await db.get(Bike, bike_id)
    if bike_row is not None and bike_row.last_lat is not None and bike_row.last_lng is not None:
        candidates.append({
            "lat": round(float(bike_row.last_lat), 6),
            "lng": round(float(bike_row.last_lng), 6),
            "at": (bike_row.last_online or bike_row.updated_at).isoformat()
            if (bike_row.last_online or bike_row.updated_at) else None,
            "src": "bike",
        })

    # Freshest known position wins — a fresh bike row must not lose to an old
    # rental-track end, which is what made the marker look frozen.
    last_position = max(candidates, key=lambda c: c.get("at") or "") if candidates else None

    # The "jump to last activity" suggestion keys off trail data only (never the
    # bike row), so it still appears when the position is fresh but the window
    # has no trail.
    trail_ats = [c["at"] for c in candidates if c.get("src") != "bike" and c.get("at")]
    trail_latest = max(trail_ats) if trail_ats else None

    suggested_hours = None
    if trail_latest:
        try:
            age_hours = (now - datetime.fromisoformat(trail_latest)).total_seconds() / 3600
            for preset in (1, 6, 24, 168):
                if age_hours <= preset:
                    if preset > hours:
                        suggested_hours = preset
                    break
        except Exception:
            pass

    total_s = (
        (datetime.fromisoformat(points[-1]["t"]) - datetime.fromisoformat(points[0]["t"])).total_seconds()
        if len(points) > 1 else 0.0
    )
    summary = {
        "distance_km": round(distance_m / 1000.0, 2),
        "top_speed_kmh": round(top_speed, 1),
        "avg_speed_kmh": round(distance_m / moving_s * 3.6, 1) if moving_s > 0 else 0.0,
        "moving_min": round(moving_s / 60.0, 1),
        "stopped_min": round(max(0.0, total_s - moving_s) / 60.0, 1),
        "point_count": len(simplified),
        "raw_point_count": len(points),
        "track_point_count": len(track_points),
        "event_point_count": len(event_points),
        "stop_count": sum(1 for c in chapters if c["kind"] == "stop"),
        "gap_count": gap_count,
    }
    current = (
        {"lat": points[-1]["lat"], "lng": points[-1]["lng"], "at": points[-1]["t"]}
        if points else last_position
    )

    return {
        "bike_id": bike_id,
        "hours": hours,
        "window": {"from": since.isoformat(), "to": until.isoformat()},
        "points": simplified,
        "events": events[-400:],
        "chapters": chapters,
        "summary": summary,
        "current": current,
        "last_position": last_position,
        "suggested_hours": suggested_hours,
    }
