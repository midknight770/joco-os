"""Integration tests for observability + the replay resolver."""
from datetime import datetime, timedelta

import pytest

from app.models import Bike, FleetEvent, Rental
from app.routers.audit import get_audit_summary
from app.routers.insights import replay_entity
from app.routers.ops import metrics

pytestmark = pytest.mark.asyncio

NOW = datetime.utcnow()


async def test_metrics_exposes_key_gauges(db):
    db.add(Bike(id=1, name="M1", service_state_code="FUNCTIONAL", iot_battery_pct=50))
    db.add(Bike(id=2, name="M2", service_state_code="FUNCTIONAL"))
    db.add(Rental(id=1, bike_id=1, status="ACTIVE", started_at=NOW - timedelta(minutes=5)))
    await db.commit()

    body = await metrics(db=db)

    assert "joco_active_rentals 1" in body
    assert "joco_iot_battery_coverage_ratio" in body
    assert "joco_undocked_stale_positions" in body


async def test_audit_summary_reports_slo(db):
    db.add(Bike(id=1, name="S1", legacy_last_synced_at=NOW - timedelta(minutes=1)))
    db.add(Bike(id=2, name="S2", legacy_last_synced_at=NOW - timedelta(hours=5)))
    await db.commit()

    res = await get_audit_summary(db=db)
    slo = res["slo"]

    assert slo["bikes"] == 2
    assert slo["fresh_bikes"] == 1
    assert slo["coverage_pct"] == 50.0
    assert slo["meeting_target"] is False


async def test_replay_resolves_bike_code(db):
    db.add(Bike(id=2991, name="36FUQP", service_state_code="FUNCTIONAL"))
    db.add(FleetEvent(
        entity_id="2991", source="TEST", event_type="VEHICLE_ONLINE",
        payload='{"message": "came online"}', source_timestamp=NOW - timedelta(hours=1),
    ))
    await db.commit()

    res = await replay_entity(entity_type="bike", entity_id="36FUQP", hours=24, limit=10, db=db)

    assert res["resolved"] is True
    assert res["resolved_from"] == "36FUQP"
    assert res["entity_id"] == "2991"
    assert res["events"] == 1


async def test_replay_unknown_code_is_not_found(db):
    res = await replay_entity(entity_type="bike", entity_id="NOPE99", hours=24, limit=10, db=db)
    assert res["resolved"] is False
    assert res["events"] == 0


async def test_replay_still_accepts_numeric_id(db):
    db.add(Bike(id=42, name="NUM42", service_state_code="FUNCTIONAL"))
    db.add(FleetEvent(
        entity_id="42", source="TEST", event_type="VEHICLE_ONLINE",
        payload="{}", source_timestamp=NOW - timedelta(minutes=30),
    ))
    await db.commit()

    res = await replay_entity(entity_type="bike", entity_id="42", hours=24, limit=10, db=db)

    assert res["resolved"] is True
    assert res["resolved_from"] is None
    assert res["events"] == 1
