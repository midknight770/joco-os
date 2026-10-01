"""Vehicles BFF: bounded pagination on the fleet list."""
import pytest

from app.models import Bike
from app.routers.vehicles import get_vehicles

pytestmark = pytest.mark.asyncio


async def test_vehicles_respects_limit_and_offset(db):
    for i in range(5):
        db.add(Bike(id=i + 1, name=f"PAG{i}", service_state_code="FUNCTIONAL"))
    await db.commit()

    assert len(await get_vehicles(limit=2, offset=0, db=db)) == 2
    assert len(await get_vehicles(limit=2, offset=2, db=db)) == 2
    assert len(await get_vehicles(limit=2, offset=4, db=db)) == 1


async def test_vehicles_limit_is_capped_not_unbounded(db):
    for i in range(3):
        db.add(Bike(id=i + 1, name=f"CAP{i}", service_state_code="FUNCTIONAL"))
    await db.commit()

    assert len(await get_vehicles(limit=10_000_000, offset=0, db=db)) == 3
