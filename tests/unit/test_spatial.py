"""Unit tests for the spatial classification engine."""
from datetime import datetime, timedelta

from app.services.spatial_engine import SpatialIntelligenceEngine, StationGeofence

NOW = datetime.utcnow()

STATION = StationGeofence(
    station_id=1, name="Midtown", lat=40.7580, lng=-73.9855, radius_meters=35.0
)
FAR_STATION = StationGeofence(
    station_id=2, name="Downtown", lat=40.7000, lng=-74.0000, radius_meters=35.0
)


def test_distance_matches_known_separation():
    d = SpatialIntelligenceEngine.calculate_distance_meters(40.7580, -73.9855, 40.7580, -73.9755)
    assert 840 < d < 860


def test_distance_is_zero_for_same_point():
    assert SpatialIntelligenceEngine.calculate_distance_meters(40.0, -73.0, 40.0, -73.0) == 0.0


def test_jitter_without_history_is_not_a_jump():
    assert SpatialIntelligenceEngine.is_jitter_jump(None, None, None, 40.0, -73.0, NOW) is False


def test_jitter_non_positive_dt_is_not_a_jump():
    assert SpatialIntelligenceEngine.is_jitter_jump(
        40.0, -73.0, NOW, 40.1, -73.1, NOW
    ) is False


def test_slow_move_is_not_a_jump():
    assert SpatialIntelligenceEngine.is_jitter_jump(
        40.7580, -73.9855, NOW, 40.7581, -73.9856, NOW + timedelta(minutes=5)
    ) is False


def test_teleport_is_a_jump():
    assert SpatialIntelligenceEngine.is_jitter_jump(
        40.7580, -73.9855, NOW, 40.9000, -73.9000, NOW + timedelta(seconds=1)
    ) is True


def test_missing_gps_is_unknown():
    out = SpatialIntelligenceEngine.classify_bike_position("B1", "DOCKED", None, None, [STATION])
    assert out.classification == "UNKNOWN_NO_GPS"
    assert out.distance_to_station_meters == 99999.0
    assert out.nearest_station_id is None


def test_docked_inside_radius_is_in_station():
    out = SpatialIntelligenceEngine.classify_bike_position(
        "B1", "DOCKED", 40.7580, -73.9855, [STATION]
    )
    assert out.classification == "IN_STATION"
    assert out.nearest_station_id == 1


def test_in_van_is_transit():
    out = SpatialIntelligenceEngine.classify_bike_position(
        "B1", "IN_VAN", 40.7580, -73.9855, [STATION]
    )
    assert out.classification == "IN_TRANSIT"


def test_undocked_near_station_is_proximity_dumped():
    out = SpatialIntelligenceEngine.classify_bike_position(
        "B1", "UNDOCKED", 40.7580, -73.9855, [STATION]
    )
    assert out.classification == "PROXIMITY_DUMPED"


def test_far_away_is_misplaced():
    out = SpatialIntelligenceEngine.classify_bike_position(
        "B1", "UNDOCKED", 40.6000, -73.6000, [STATION, FAR_STATION]
    )
    assert out.classification == "MISPLACED"
    assert out.nearest_station_id in (1, 2)
