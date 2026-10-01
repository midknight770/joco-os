"""The audit pass labels bikes OUT_OF_SYNC when it proves DRIFT, and clears it
when the bike agrees with legacy."""
from datetime import datetime

import pytest

from app.models import Bike
from app.services.audit import AuditEngine

pytestmark = pytest.mark.asyncio


async def test_audit_flags_drifted_bike_out_of_sync(db, monkeypatch):
    async def fake_vehicle(bike_id):
        return {
            "licensePlate": "AUD1",
            "name": "AUD1",
            "serviceState": {"code": "COLLECT"},
            "updatedAt": "2026-01-01T00:00:00Z",
            "vehicleLatestState": {},
        }

    monkeypatch.setattr(AuditEngine, "_legacy_vehicle", fake_vehicle)

    db.add(Bike(
        id=1, name="AUD1", service_state_code="FUNCTIONAL",
        legacy_service_state_code="FUNCTIONAL",
        legacy_last_synced_at=datetime(2026, 1, 2, 0, 0, 0),
    ))
    await db.commit()

    await AuditEngine.run(db, scope="BIKES", bike_limit=5)

    bike = await db.get(Bike, 1)
    assert bike.sync_state == "OUT_OF_SYNC"
    assert "service_state_code" in (bike.sync_state_reason or "")


async def test_audit_clears_label_when_in_sync(db, monkeypatch):
    async def fake_vehicle(bike_id):
        return {
            "licensePlate": "AUD2",
            "name": "AUD2",
            "serviceState": {"code": "FUNCTIONAL"},
            "updatedAt": "2026-01-01T00:00:00Z",
            "vehicleLatestState": {},
        }

    monkeypatch.setattr(AuditEngine, "_legacy_vehicle", fake_vehicle)

    db.add(Bike(
        id=2, name="AUD2", service_state_code="FUNCTIONAL",
        legacy_service_state_code="FUNCTIONAL",
        sync_state="OUT_OF_SYNC", sync_state_reason="stale",
    ))
    await db.commit()

    await AuditEngine.run(db, scope="BIKES", bike_limit=5)

    bike = await db.get(Bike, 2)
    assert bike.sync_state == "IN_SYNC"
    assert bike.sync_state_reason is None
