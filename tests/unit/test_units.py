"""Unit tests for pure helpers. Run: venv/bin/python -m pytest tests/unit -q"""
from app.services.trail import (
    decode_polyline,
    haversine_m,
    simplify_segment,
    _point_segment_m,
)
from app.routers.ops import estimate_eta_minutes, FALLBACK_SPEED_KMH, MOVING_SPEED_MIN_KMH
from app.services.legacy_syncer import sane_distance_meters


def test_haversine_known_distance():
    d = haversine_m(40.7580, -73.9855, 40.7580, -73.9755)
    assert 840 < d < 860


def test_decode_polyline_round_trip():
    encoded = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
    pts = decode_polyline(encoded)
    assert len(pts) == 3
    assert abs(pts[0][0] - 38.5) < 0.01
    assert abs(pts[0][1] - (-120.2)) < 0.01
    assert decode_polyline(None) == []
    assert decode_polyline("") == []


def test_simplify_segment_drops_collinear_points():
    pts = [{"lat": 40.0, "lng": -73.0 + i * 0.0001} for i in range(10)]
    out = simplify_segment(pts, tolerance_m=1.0)
    assert len(out) == 2
    assert out[0] is pts[0]
    assert out[-1] is pts[-1]


def test_simplify_segment_keeps_real_shape():
    pts = [
        {"lat": 40.0, "lng": -73.0},
        {"lat": 40.001, "lng": -73.0005},
        {"lat": 40.002, "lng": -73.0},
    ]
    assert len(simplify_segment(pts, tolerance_m=1.0)) == 3


def test_point_segment_distance():
    assert _point_segment_m(40.0005, -73.0, 40.0, -73.0, 40.001, -73.0) < 1.0


def test_estimate_eta_moving_uses_live_speed():
    eta, moving = estimate_eta_minutes(20.0, 20.0)
    assert moving is True
    assert eta == 60


def test_estimate_eta_parked_uses_fallback_speed():
    eta, moving = estimate_eta_minutes(20.0, 0.0)
    assert moving is False
    assert eta == int(round(20.0 / FALLBACK_SPEED_KMH * 60))
    assert eta > 60


def test_estimate_eta_threshold_and_missing_range():
    eta, moving = estimate_eta_minutes(10.0, MOVING_SPEED_MIN_KMH)
    assert moving is True and eta is not None
    assert estimate_eta_minutes(None, 5.0) == (None, False)


def test_sane_distance_rejects_garbage():
    assert sane_distance_meters(-5000, 30) is None
    assert sane_distance_meters(1_000_000, 100) is None
    assert sane_distance_meters("nope", 30) is None
    assert sane_distance_meters(None, 30) is None


def test_sane_distance_accepts_plausible():
    assert sane_distance_meters(5000, 30) == 5000
    assert sane_distance_meters(20000, 60) == 20000


def test_sane_distance_without_duration_uses_absolute_cap():
    assert sane_distance_meters(5000, None) == 5000
    assert sane_distance_meters(45000, None) is None
