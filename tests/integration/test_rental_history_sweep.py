"""Integration tests for the bounded rental-history repair sweep."""
from datetime import datetime, timedelta

import pytest

from app.models import Bike
from app.services.legacy_syncer import LegacyFleetSyncer

pytestmark = pytest.mark.asyncio

NOW = datetime.utcnow()


@pytest.fixture
def stub_history(monkeypatch):
    calls = []

    async def _stub(db, bike_id, days_back=1):
        calls.append(bike_id)
        return {"synced": 0, "skipped": 0, "error": None}

    monkeypatch.setattr(LegacyFleetSyncer, "sync_rental_history", _stub)
    return calls


async def test_sweep_scopes_to_recent_and_flagged(db, stub_history):
    db.add(Bike(id=1, name="RECENT", service_state_code="FUNCTIONAL", updated_at=NOW))
    db.add(Bike(
        id=2, name="OLD", service_state_code="FUNCTIONAL",
        updated_at=NOW - timedelta(days=10),
        last_moved_at=NOW - timedelta(days=10),
        last_online=NOW - timedelta(days=10),
    ))
    db.add(Bike(
        id=3, name="FLAGGED", service_state_code="FUNCTIONAL",
        legacy_service_state_code="COLLECT",
        updated_at=NOW - timedelta(days=10),
        last_moved_at=NOW - timedelta(days=10),
        last_online=NOW - timedelta(days=10),
    ))
    db.add(Bike(
        id=4, name="IDLE", service_state_code="FUNCTIONAL",
        updated_at=NOW - timedelta(days=30),
        last_moved_at=NOW - timedelta(days=30),
        last_online=NOW - timedelta(days=30),
    ))
    await db.commit()

    res = await LegacyFleetSyncer.sync_all_rental_histories(db, max_bikes=50)

    assert res["fleet_size"] == 4
    assert res["scoped_bikes"] == 2
    assert set(stub_history) == {1, 3}


async def test_sweep_respects_max_bikes_cap(db, stub_history):
    for i in range(5):
        db.add(Bike(
            id=i + 1, name=f"R{i}", service_state_code="FUNCTIONAL",
            updated_at=NOW - timedelta(minutes=i),
        ))
    await db.commit()

    res = await LegacyFleetSyncer.sync_all_rental_histories(db, max_bikes=2)

    assert res["scoped_bikes"] == 2
    assert len(stub_history) == 2


async def test_sweep_prefers_flagged_over_recent(db, stub_history):
    db.add(Bike(id=1, name="RECENT", service_state_code="FUNCTIONAL", updated_at=NOW))
    db.add(Bike(
        id=2, name="FLAGGED", service_state_code="COLLECT", updated_at=NOW,
    ))
    await db.commit()

    await LegacyFleetSyncer.sync_all_rental_histories(db, max_bikes=1)

    assert stub_history == [2]
