"""Integration test for the rentals feed — the active count must be the true
total, not the size of the returned page."""
from datetime import datetime, timedelta

import pytest

from app.models import Bike, Rental
from app.routers.rentals import get_rentals_feed

pytestmark = pytest.mark.asyncio


async def test_active_count_is_total_not_page(db):
    now = datetime.utcnow()
    db.add(Bike(id=1, name="FEED1", service_state_code="FUNCTIONAL"))
    for i in range(60):
        db.add(Rental(
            id=1000 + i, bike_id=1, status="ACTIVE",
            started_at=now - timedelta(minutes=i + 1),
        ))
    await db.commit()

    res = await get_rentals_feed(limit=10, db=db)

    assert res["active_count"] == 60
    assert len(res["items"]) == 10
    assert res["page_active_count"] == 10


async def test_active_rentals_lead_the_feed(db):
    now = datetime.utcnow()
    db.add(Bike(id=1, name="FEED2", service_state_code="FUNCTIONAL"))
    db.add(Rental(id=1, bike_id=1, status="COMPLETED",
                  started_at=now - timedelta(minutes=5), duration_minutes=10))
    db.add(Rental(id=2, bike_id=1, status="ACTIVE",
                  started_at=now - timedelta(minutes=1)))
    await db.commit()

    res = await get_rentals_feed(limit=10, db=db)

    assert res["items"][0]["id"] == 2
    assert res["active_count"] == 1
