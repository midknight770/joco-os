"""Integration tests for the ops analytics endpoints."""
from datetime import datetime, timedelta

import pytest

from app.models import Bike, Rental
from app.routers.ops import battery_eta, economics

pytestmark = pytest.mark.asyncio

NOW = datetime.utcnow()


async def test_economics_ignores_insane_distances(db):
    db.add(Bike(id=1, name="ECON1", service_state_code="FUNCTIONAL"))
    db.add(Bike(id=2, name="ECON2", service_state_code="FUNCTIONAL"))
    base = dict(status="COMPLETED", started_at=NOW - timedelta(days=2), duration_minutes=30)
    db.add(Rental(id=1, bike_id=1, distance_meters=5000, **base))
    db.add(Rental(id=2, bike_id=1, distance_meters=-9000, **base))
    db.add(Rental(id=3, bike_id=2, distance_meters=10_000_000, **base))
    await db.commit()

    res = await economics(days=30, db=db)

    assert res["summary"]["total_rentals"] == 3
    assert res["summary"]["total_distance_km"] == 5.0
    assert all(r["distance_km"] >= 0 for r in res["worst"] + res["best"])


async def test_economics_reports_idle_bikes(db):
    db.add(Bike(id=1, name="IDLE1", service_state_code="FUNCTIONAL"))
    db.add(Bike(id=2, name="BUSY1", service_state_code="FUNCTIONAL"))
    db.add(Rental(
        id=1, bike_id=2, status="COMPLETED",
        started_at=NOW - timedelta(days=1), duration_minutes=120, distance_meters=8000,
    ))
    await db.commit()

    res = await economics(days=30, db=db)

    assert res["summary"]["idle_bikes"] == 1
    assert res["summary"]["bikes"] == 2


async def test_battery_eta_uses_range_and_speed(db):
    db.add(Bike(
        id=1, name="ETA1", service_state_code="FUNCTIONAL",
        battery_pct=50, estimated_range_km=25.0, speed_kmh=15.0,
    ))
    await db.commit()

    res = await battery_eta(db=db)

    assert res["count"] == 1
    item = res["items"][0]
    assert item["eta_min"] == 100
    assert item["moving"] is True


async def test_battery_eta_marks_parked_bikes(db):
    db.add(Bike(
        id=1, name="ETA2", service_state_code="FUNCTIONAL",
        battery_pct=10, estimated_range_km=6.0, speed_kmh=0.0,
    ))
    await db.commit()

    res = await battery_eta(db=db)

    item = res["items"][0]
    assert item["moving"] is False
    assert item["eta_min"] == 24  # 6 km / 15 km/h fallback
