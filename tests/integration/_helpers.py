"""Helpers to build synthetic mirrors in tests."""
import math


def encode_polyline(coords, precision: int = 5) -> str:
    """Encode [(lat, lng), ...] like legacy rental_tracks.polyline."""
    factor = 10 ** precision
    out = []
    prev_lat = prev_lng = 0
    for lat, lng in coords:
        ilat = round(lat * factor)
        ilng = round(lng * factor)
        for delta in (ilat - prev_lat, ilng - prev_lng):
            v = ~(delta << 1) if delta < 0 else (delta << 1)
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        prev_lat, prev_lng = ilat, ilng
    return "".join(out)


def line_around(lat, lng, n=6, step_deg=0.0006):
    """A straight walk of n points starting at (lat, lng)."""
    return [(lat + i * step_deg, lng + i * step_deg) for i in range(n)]


def haversine_m(lat1, lng1, lat2, lng2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))
