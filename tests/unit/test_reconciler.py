"""Unit tests for rentability and reconciliation.

`compute_is_available` is the single source of truth for rentability, so every
branch is pinned here. `reconcile_bike` is async but needs no DB.
"""
from datetime import datetime, timedelta

from app.models import Bike, Station, StationPort
from app.services.reconciler import (
    compute_is_available,
    reconcile_bike,
    build_station_bff_response,
    MIN_RENTABLE_BATTERY_PCT,
    RENTABLE_DOCK_STATES,
)

NOW = datetime.utcnow()


def make_bike(**over):
    values = dict(
        id=1,
        name="BIKE",
        is_admin_locked=False,
        battery_pct=80,
        is_in_rental=False,
        is_online=True,
        service_state_code="FUNCTIONAL",
        dock_status="DOCKED",
    )
    values.update(over)
    return Bike(**values)


def test_happy_path_is_available():
    assert compute_is_available(make_bike()) is True


def test_none_bike_is_not_available():
    assert compute_is_available(None) is False


def test_admin_lock_blocks_rentability():
    assert compute_is_available(make_bike(is_admin_locked=True)) is False


def test_battery_threshold_boundary():
    assert compute_is_available(make_bike(battery_pct=MIN_RENTABLE_BATTERY_PCT)) is True
    assert compute_is_available(make_bike(battery_pct=MIN_RENTABLE_BATTERY_PCT - 1)) is False


def test_missing_or_zero_battery_blocks_rentability():
    assert compute_is_available(make_bike(battery_pct=None)) is False
    assert compute_is_available(make_bike(battery_pct=0)) is False


def test_in_rental_blocks_rentability():
    assert compute_is_available(make_bike(is_in_rental=True)) is False


def test_offline_blocks_rentability():
    assert compute_is_available(make_bike(is_online=False)) is False


def test_non_functional_service_state_blocks_rentability():
    for state in ("COLLECT", "SERVICE_WORKSHOP", "SERVICE_EXTERNAL", "SERVICE_ON_SITE"):
        assert compute_is_available(make_bike(service_state_code=state)) is False


def test_default_service_state_when_missing_is_functional():
    assert compute_is_available(make_bike(service_state_code=None)) is True


def test_only_rentable_dock_states_pass():
    for state in RENTABLE_DOCK_STATES:
        assert compute_is_available(make_bike(dock_status=state)) is True
    for state in ("UNDOCKED", "IN_VAN", "ADMIN_DOCKED", None):
        assert compute_is_available(make_bike(dock_status=state)) is False


async def test_reconcile_flags_mismatch_without_pin():
    bike = make_bike(service_state_code="FUNCTIONAL", legacy_service_state_code="COLLECT")
    await reconcile_bike(bike)
    assert bike.has_contradiction is True
    assert "Investigation required" in bike.contradiction_details
    assert bike.is_available is True


async def test_reconcile_shields_mismatch_when_locally_pinned():
    bike = make_bike(
        service_state_code="FUNCTIONAL",
        legacy_service_state_code="COLLECT",
        is_locally_pinned=True,
    )
    await reconcile_bike(bike)
    assert bike.has_contradiction is True
    assert "shield" in bike.contradiction_details.lower()
    assert bike.is_available is True


async def test_reconcile_clears_contradiction_when_states_agree():
    bike = make_bike(
        service_state_code="FUNCTIONAL",
        legacy_service_state_code="FUNCTIONAL",
        has_contradiction=True,
        contradiction_details="stale",
    )
    await reconcile_bike(bike)
    assert bike.has_contradiction is False
    assert bike.contradiction_details is None
    assert bike.is_available is True


async def test_reconcile_causal_invalidation_breaks_pin_after_trip():
    override_at = NOW - timedelta(hours=5)
    bike = make_bike(
        service_state_code="FUNCTIONAL",
        legacy_service_state_code="SERVICE_WORKSHOP",
        is_locally_pinned=True,
        last_status_override_at=override_at,
        last_trip_end_at=override_at + timedelta(hours=1),
    )
    await reconcile_bike(bike)
    assert bike.is_locally_pinned is False
    assert bike.service_state_code == "SERVICE_WORKSHOP"
    assert bike.local_override_source is None
    assert "Causal Invalidation" in bike.local_override_reason
    assert bike.is_available is False


async def test_reconcile_keeps_pin_when_no_trip_after_override():
    override_at = NOW - timedelta(hours=5)
    bike = make_bike(
        service_state_code="FUNCTIONAL",
        legacy_service_state_code="SERVICE_WORKSHOP",
        is_locally_pinned=True,
        last_status_override_at=override_at,
        last_trip_end_at=override_at - timedelta(hours=1),
    )
    await reconcile_bike(bike)
    assert bike.is_locally_pinned is True
    assert bike.service_state_code == "FUNCTIONAL"


async def test_reconcile_none_bike_is_a_noop():
    assert await reconcile_bike(None) is None


def make_station(**over):
    values = dict(id=1, name="Station", lat=40.0, lng=-73.0, total_docks=10)
    values.update(over)
    return Station(**values)


def test_station_bff_hardware_origin_without_audit():
    station = make_station()
    station.ports = [
        StationPort(id="p1", station_id=1, state="OCCUPIED", bike_id=1),
        StationPort(id="p2", station_id=1, state="OCCUPIED", bike_id=2),
        StationPort(id="p3", station_id=1, state="OCCUPIED", bike_id=3),
        StationPort(id="p4", station_id=1, state="VACANT"),
        StationPort(id="p5", station_id=1, state="VACANT"),
    ]
    station.bikes = [
        Bike(id=1, name="A", dock_status="DOCKED", is_available=True),
        Bike(id=2, name="B", dock_status="DOCKED", is_available=True),
        Bike(id=3, name="C", dock_status="DOCKED", is_available=False),
    ]
    out = build_station_bff_response(station)
    assert out["hardware_snapshot"]["occupied_ports_count"] == 3
    assert out["hardware_snapshot"]["vacant_ports_count"] == 2
    assert out["business_snapshot"]["origin"] == "HARDWARE_TELEMETRY_SYNCED"
    assert out["business_snapshot"]["effective_rentable_count"] == 2
    assert out["business_snapshot"]["verified_external_repair_count"] == 1
    assert out["reconciliation"]["state_flag"] == "ATTENTION_REQUIRED"


def test_station_bff_hybrid_origin_with_recent_audit():
    station = make_station(last_human_audit_at=NOW, last_human_audit_ext=1)
    station.ports = [
        StationPort(id="p1", station_id=1, state="OCCUPIED", bike_id=1),
        StationPort(id="p2", station_id=1, state="OCCUPIED", bike_id=2),
        StationPort(id="p3", station_id=1, state="OCCUPIED", bike_id=3),
    ]
    station.bikes = [
        Bike(id=1, name="A", dock_status="DOCKED", is_available=True),
        Bike(id=2, name="B", dock_status="DOCKED", is_available=True),
        Bike(id=3, name="C", dock_status="DOCKED", is_available=True),
    ]
    out = build_station_bff_response(station)
    assert out["business_snapshot"]["origin"] == "DYNAMIC_HUMAN_HARDWARE_HYBRID"
    assert out["business_snapshot"]["effective_rentable_count"] == 2
    assert out["business_snapshot"]["verified_external_repair_count"] == 1


def test_station_bff_expired_audit_falls_back_to_hardware():
    station = make_station(
        last_human_audit_at=NOW - timedelta(hours=10),
        last_human_audit_ext=5,
    )
    station.ports = [StationPort(id="p1", station_id=1, state="OCCUPIED", bike_id=1)]
    station.bikes = [Bike(id=1, name="A", dock_status="DOCKED", is_available=True)]
    out = build_station_bff_response(station)
    assert out["business_snapshot"]["origin"] == "HARDWARE_TELEMETRY_SYNCED"
    assert out["business_snapshot"]["effective_rentable_count"] == 1
    assert out["business_snapshot"]["verified_external_repair_count"] == 0
