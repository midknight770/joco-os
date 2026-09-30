"""Integration tests for the bike trail engine against a real SQLite schema."""
from datetime import datetime, timedelta

import pytest

from app.models import Bike, Rental, RentalTrack
from app.services.trail import build_bike_trail
from _helpers import encode_polyline, line_around

pytestmark = pytest.mark.asyncio

NOW = datetime.utcnow()


def _add_rental(db, rid, bike_id, started, ended, polyline, duration_minutes=60):
    db.add(Rental(
        id=rid, bike_id=bike_id, status="COMPLETED",
        started_at=started, ended_at=ended, duration_minutes=duration_minutes,
    ))
    db.add(RentalTrack(rental_id=rid, polyline=encode_polyline(polyline)))


async def test_trail_renders_rental_geometry(db):
    db.add(Bike(id=1, name="TEST01", service_state_code="FUNCTIONAL"))
    _add_rental(
        db, 1, 1,
        started=NOW - timedelta(hours=20),
        ended=NOW - timedelta(hours=19, minutes=30),
        polyline=line_around(40.7500, -73.9800, n=10, step_deg=0.003),
        duration_minutes=30,
    )
    await db.commit()

    trail = await build_bike_trail(db, 1, hours=24)

    assert trail["summary"]["point_count"] >= 2
    assert trail["summary"]["distance_km"] > 0
    assert trail["summary"]["top_speed_kmh"] > 0
    assert trail["last_position"] is not None
    assert trail["points"][0]["source"] == "track"


async def test_trail_includes_rental_that_started_before_window(db):
    """A ride beginning before the window must still contribute its in-window part."""
    db.add(Bike(id=1, name="TEST02", service_state_code="FUNCTIONAL"))
    _add_rental(
        db, 1, 1,
        started=NOW - timedelta(hours=30),
        ended=NOW - timedelta(hours=1),
        polyline=line_around(40.7600, -73.9700, n=6),
        duration_minutes=1740,
    )
    await db.commit()

    trail = await build_bike_trail(db, 1, hours=24)

    assert trail["summary"]["point_count"] >= 1, "overlapping rental was dropped"
    for point in trail["points"]:
        assert datetime.fromisoformat(point["t"]) >= NOW - timedelta(hours=24, minutes=1)


async def test_trail_empty_window_falls_back_to_bike_position(db):
    db.add(Bike(
        id=1, name="TEST03", service_state_code="FUNCTIONAL",
        last_lat=40.756453, last_lng=-73.977260,
        last_online=NOW - timedelta(hours=2), updated_at=NOW - timedelta(hours=2),
    ))
    await db.commit()

    trail = await build_bike_trail(db, 1, hours=24)

    assert trail["points"] == []
    assert trail["last_position"]["lat"] == 40.756453
    assert trail["last_position"]["src"] == "bike"
    assert trail["suggested_hours"] is None


async def test_trail_prefers_freshest_position(db):
    """A fresh bike row must beat an older rental-track end."""
    db.add(Bike(
        id=1, name="TEST04", service_state_code="FUNCTIONAL",
        last_lat=40.700000, last_lng=-73.900000,
        last_online=NOW - timedelta(hours=1), updated_at=NOW - timedelta(hours=1),
    ))
    _add_rental(
        db, 1, 1,
        started=NOW - timedelta(hours=45),
        ended=NOW - timedelta(hours=40),
        polyline=line_around(40.8000, -73.9500, n=4),
    )
    await db.commit()

    trail = await build_bike_trail(db, 1, hours=24)

    assert trail["last_position"]["src"] == "bike"
    assert trail["last_position"]["lat"] == 40.700000
    assert trail["suggested_hours"] == 168
