"""Unit tests for the dispatch optimizer's pure spatial helpers."""
from app.services.optimizer import ShiftDispatchOptimizer


def test_inside_manhattan_depot():
    assert ShiftDispatchOptimizer.is_inside_depot(40.7525, -73.9965) is True


def test_inside_brooklyn_depot():
    assert ShiftDispatchOptimizer.is_inside_depot(40.6800, -73.9600) is True


def test_outside_all_depots():
    assert ShiftDispatchOptimizer.is_inside_depot(40.7580, -73.9855) is False


def test_missing_coordinates_are_not_in_depot():
    assert ShiftDispatchOptimizer.is_inside_depot(None, None) is False
    assert ShiftDispatchOptimizer.is_inside_depot(0.0, 0.0) is False


def test_haversine_known_distance_km():
    d = ShiftDispatchOptimizer._haversine(40.7580, -73.9855, 40.7580, -73.9755)
    assert 0.84 < d < 0.87
