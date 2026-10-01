"""Reconcile closes stale ACTIVE rentals and flags the affected bikes."""
from datetime import datetime, timedelta

import pytest

from app.models import Bike, Rental
from app.services import legacy_syncer
from app.services.legacy_syncer import LegacyFleetSyncer

pytestmark = pytest.mark.asyncio

NOW = datetime.utcnow()


class _Resp:
    def __init__(self, body, status_code=200):
        self._body = body
        self.status_code = status_code

    def json(self):
        return self._body


def _fake_legacy(active_rows):
    async def _get(method, url, **kwargs):
        return _Resp({"data": active_rows, "hasMore": False})

    return _get


async def test_reconcile_closes_stale_rental_and_flags_bike(db, monkeypatch):
    monkeypatch.setattr(legacy_syncer, "request_with_auth_retry", _fake_legacy([]))

    db.add(Bike(id=1, name="SYNC1", service_state_code="FUNCTIONAL"))
    db.add(Rental(id=100, bike_id=1, status="ACTIVE", started_at=NOW - timedelta(hours=3)))
    await db.commit()

    res = await LegacyFleetSyncer.reconcile_active_rentals(db)

    assert res["closed"] == 1
    assert res["bikes_flagged"] == 1
    assert (await db.get(Rental, 100)).status == "COMPLETED"
    bike = await db.get(Bike, 1)
    assert bike.sync_state == "OUT_OF_SYNC"
    assert "legacy" in (bike.sync_state_reason or "")


async def test_reconcile_respects_grace_window(db, monkeypatch):
    monkeypatch.setattr(legacy_syncer, "request_with_auth_retry", _fake_legacy([]))

    db.add(Bike(id=2, name="SYNC2", service_state_code="FUNCTIONAL"))
    db.add(Rental(id=200, bike_id=2, status="ACTIVE", started_at=NOW - timedelta(minutes=2)))
    await db.commit()

    res = await LegacyFleetSyncer.reconcile_active_rentals(db, grace_minutes=20)

    assert res["closed"] == 0
    assert (await db.get(Rental, 200)).status == "ACTIVE"
    assert (await db.get(Bike, 2)).sync_state in (None, "IN_SYNC")


async def test_reconcile_keeps_still_active_rental(db, monkeypatch):
    monkeypatch.setattr(
        legacy_syncer, "request_with_auth_retry", _fake_legacy([{"id": 300}])
    )

    db.add(Bike(id=3, name="SYNC3", service_state_code="FUNCTIONAL"))
    db.add(Rental(id=300, bike_id=3, status="ACTIVE", started_at=NOW - timedelta(hours=1)))
    await db.commit()

    res = await LegacyFleetSyncer.reconcile_active_rentals(db)

    assert res["closed"] == 0
    assert (await db.get(Rental, 300)).status == "ACTIVE"
