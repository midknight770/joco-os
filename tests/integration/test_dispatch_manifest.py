"""DB-backed integration tests for the leg-based dispatch manifest."""
import pytest

from app.models import Bike, Station
from app.services.optimizer import ShiftDispatchOptimizer

pytestmark = pytest.mark.asyncio

FIELD_LAT, FIELD_LNG = 40.7580, -73.9855


async def test_collect_picks_up_low_battery_bike(db):
    db.add(Bike(
        id=1, name="LOW1", last_lat=FIELD_LAT, last_lng=FIELD_LNG,
        battery_pct=5, service_state_code="FUNCTIONAL", dock_status="UNDOCKED",
    ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(
        db, mode="collect", vehicle_capacity=10, max_legs=2
    )

    assert res["total_lifts"] == 1
    assert res["deposited_total"] == 1
    assert res["remaining_pickups"] == 0
    types = [s["type"] for s in res["manifest"]]
    assert "COLLECT_TO_VAN" in types
    assert types[-1] == "WAREHOUSE"


async def test_bike_inside_depot_is_never_collected(db):
    db.add(Bike(
        id=1, name="DEPOT1", last_lat=40.7525, last_lng=-73.9965,
        battery_pct=5, service_state_code="FUNCTIONAL", dock_status="UNDOCKED",
    ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(db, mode="collect")

    assert res["total_lifts"] == 0
    assert res["manifest"] == []


async def test_in_rental_bike_is_never_collected(db):
    db.add(Bike(
        id=1, name="RENT1", last_lat=FIELD_LAT, last_lng=FIELD_LNG,
        battery_pct=5, is_in_rental=True, service_state_code="FUNCTIONAL", dock_status="UNDOCKED",
    ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(db, mode="collect")

    assert res["total_lifts"] == 0
    assert res["manifest"] == []


async def test_admin_docked_bike_is_collected_as_hold(db):
    db.add(Bike(
        id=1, name="HOLD1", last_lat=FIELD_LAT, last_lng=FIELD_LNG,
        battery_pct=90, service_state_code="FUNCTIONAL", dock_status="ADMIN_DOCKED",
    ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(db, mode="collect")

    assert res["total_lifts"] == 1
    reasons = [s["details"] for s in res["manifest"] if s["type"] == "COLLECT_TO_VAN"]
    assert any("FUNCTIONAL" in r for r in reasons)


async def test_capacity_splits_collection_into_multiple_legs(db):
    for i in range(5):
        db.add(Bike(
            id=i + 1, name=f"B{i}", last_lat=FIELD_LAT + i * 0.0001, last_lng=FIELD_LNG,
            battery_pct=5, service_state_code="FUNCTIONAL", dock_status="UNDOCKED",
        ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(
        db, mode="collect", vehicle_capacity=2, max_legs=4
    )

    assert res["total_lifts"] == 5
    assert res["deposited_total"] == 5
    assert len(res["legs"]) == 3
    assert res["remaining_pickups"] == 0


async def test_deploy_replenishes_station_deficit(db):
    db.add(Station(
        id=1, name="DEFICIT", lat=FIELD_LAT, lng=FIELD_LNG,
        total_docks=20, last_human_audit_count=0,
    ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(
        db, mode="deploy", warehouse_stock=5, vehicle_capacity=10, max_legs=2
    )

    assert res["loaded_total"] == 5
    assert res["total_lifts"] == 5
    assert res["warehouse_stock_remaining"] == 0
    assert res["stock_clamped"] is False
    types = [s["type"] for s in res["manifest"]]
    assert "WAREHOUSE" in types
    assert "DEPLOY_STOCK" in types


async def test_deploy_without_stock_produces_no_legs(db):
    db.add(Station(
        id=1, name="DEFICIT", lat=FIELD_LAT, lng=FIELD_LNG,
        total_docks=20, last_human_audit_count=0,
    ))
    await db.commit()

    res = await ShiftDispatchOptimizer.generate_shift_manifest(
        db, mode="deploy", warehouse_stock=0
    )

    assert res["loaded_total"] == 0
    assert res["manifest"] == []
    assert res["remaining_dropoffs"] >= 1
