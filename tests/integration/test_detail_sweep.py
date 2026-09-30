"""Integration tests for the vehicle-detail telemetry sweep (iotBatteryPct)."""
import pytest
from sqlalchemy import func, select

from app.models import Bike
from app.services.legacy_syncer import LegacyFleetSyncer

pytestmark = pytest.mark.asyncio


def _payload_with_battery(pct=55):
    return {"vehicleLatestState": {"iotBatteryPct": pct}}


async def test_detail_sweep_backfills_missing_iot(db, monkeypatch):
    for i in range(1, 21):
        db.add(Bike(id=i, name=f"SW{i:02d}", service_state_code="FUNCTIONAL"))
    await db.commit()

    async def fake(cls, bike_id):
        return _payload_with_battery(55)

    monkeypatch.setattr(LegacyFleetSyncer, "fetch_vehicle_detail_payload", classmethod(fake))

    res = await LegacyFleetSyncer.sync_vehicle_details_sweep(db, per_run=5)

    assert res["refreshed"] == 5
    filled = (
        await db.execute(
            select(func.count()).select_from(Bike).where(Bike.iot_battery_pct.isnot(None))
        )
    ).scalar()
    assert filled == 5


async def test_detail_sweep_rotates_backlog(db, monkeypatch):
    from app.models import SyncState

    for i in range(1, 11):
        db.add(Bike(id=i, name=f"RO{i:02d}", service_state_code="FUNCTIONAL"))
    await db.commit()

    async def fake(cls, bike_id):
        return _payload_with_battery(70)

    monkeypatch.setattr(LegacyFleetSyncer, "fetch_vehicle_detail_payload", classmethod(fake))

    async def filled():
        return (
            await db.execute(
                select(func.count()).select_from(Bike).where(Bike.iot_battery_pct.isnot(None))
            )
        ).scalar()

    await LegacyFleetSyncer.sync_vehicle_details_sweep(db, per_run=4)
    after_first = await filled()
    await LegacyFleetSyncer.sync_vehicle_details_sweep(db, per_run=4)
    after_second = await filled()

    assert after_first >= 2, "backlog lane made no progress"
    assert after_second > after_first, "backlog cursor did not rotate to new bikes"
    cursor = await db.get(SyncState, LegacyFleetSyncer.IOT_BACKFILL_CURSOR)
    assert cursor is not None and int(cursor.value) > 0


async def test_detail_sweep_skips_retired(db, monkeypatch):
    db.add(Bike(id=1, name="RET01", service_state_code="RETIRED"))
    db.add(Bike(id=2, name="LIVE1", service_state_code="FUNCTIONAL"))
    await db.commit()

    async def fake(cls, bike_id):
        return _payload_with_battery(40)

    monkeypatch.setattr(LegacyFleetSyncer, "fetch_vehicle_detail_payload", classmethod(fake))

    await LegacyFleetSyncer.sync_vehicle_details_sweep(db, per_run=5)

    retired = await db.get(Bike, 1)
    live = await db.get(Bike, 2)
    assert retired.iot_battery_pct is None
    assert live.iot_battery_pct == 40
