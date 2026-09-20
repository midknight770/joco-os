# app/routers/station_logs.py
import json
from datetime import datetime
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from sqlalchemy import desc
from app.database import get_db
from app.models import FleetEvent, RawFieldLog

router = APIRouter(prefix="/api/v1/stations", tags=["Station Logs"])


@router.get("/{station_id}/logs")
async def get_station_activity_logs(station_id: int, db: AsyncSession = Depends(get_db)):
    """
    Returns a deduplicated timeline for a station, combining field audits and
    fleet events that are explicitly attributed to this station.
    """
    # 1. Fetch RawFieldLogs (human audits)
    field_res = await db.execute(
        select(RawFieldLog)
        .where(RawFieldLog.station_id == station_id)
        .order_by(desc(RawFieldLog.created_at))
        .limit(20)
    )
    field_logs = field_res.scalars().all()

    # 2. Fetch recent fleet events; attribute by stationId in the payload
    event_res = await db.execute(
        select(FleetEvent)
        .order_by(desc(FleetEvent.created_at))
        .limit(200)
    )
    fleet_events = event_res.scalars().all()

    raw_entries = []

    for fl in field_logs:
        raw_entries.append({
            "id": f"field_{fl.id}",
            "type": "FIELD_AUDIT",
            "actor": fl.associate_name or "Field Associate",
            "actor_type": "ASSOCIATE",
            "title": f"Field Audit by {fl.associate_name}",
            "details": fl.raw_text,
            "badge_color": "#D4FF00",
            "timestamp": fl.created_at.isoformat() if fl.created_at else datetime.utcnow().isoformat()
        })

    for fe in fleet_events:
        try:
            payload = json.loads(fe.payload) if fe.payload else {}
        except Exception:
            payload = {}

        # Only include events explicitly attributed to this station.
        # Unattributed events are skipped (previously they leaked into every station).
        event_station_id = payload.get("stationId")
        if event_station_id is None:
            continue
        try:
            if int(event_station_id) != station_id:
                continue
        except (TypeError, ValueError):
            continue

        event_type = fe.event_type or "TELEMETRY"
        actor_type = "SYSTEM"
        badge_color = "#00E5FF"

        if "DOCK_COMPLETE" in event_type:
            actor_type = "CUSTOMER"; badge_color = "#00FF66"
        elif "UNLOCK" in event_type:
            actor_type = "CUSTOMER"; badge_color = "#FFD166"
        elif "LOCK" in event_type:
            actor_type = "CUSTOMER"; badge_color = "#FFD166"
        elif "RENTAL_CREATED" in event_type:
            actor_type = "CUSTOMER"; badge_color = "#38BDF8"
        elif "VEHICLE_CHARGING" in event_type:
            actor_type = "SYSTEM"; badge_color = "#D4FF00"
        elif "VEHICLE_DOCKED" in event_type:
            actor_type = "SYSTEM"; badge_color = "#00E5FF"
        elif "REPAIR" in event_type:
            actor_type = "MECHANIC"; badge_color = "#00FF66"
        elif "ADMIN" in event_type:
            actor_type = "DISPATCH"; badge_color = "#EF476F"

        message = payload.get("message", fe.payload[:140] if fe.payload else "Telemetry snapshot")
        customer_id = payload.get("customerId")
        rental_id = payload.get("rentalId")
        if customer_id and rental_id:
            title = f"Rental #{rental_id} - {event_type.replace('_', ' ').title()}"
        else:
            title = event_type.replace('_', ' ').title()

        raw_entries.append({
            "id": f"event_{fe.id}",
            "type": event_type,
            "actor": fe.source or "Telemetry Ingress",
            "actor_type": actor_type,
            "title": title,
            "details": message,
            "badge_color": badge_color,
            "timestamp": fe.created_at.isoformat() if fe.created_at else datetime.utcnow().isoformat()
        })

    raw_entries.sort(key=lambda x: x["timestamp"], reverse=True)

    deduped_timeline = []
    for item in raw_entries:
        if deduped_timeline:
            last = deduped_timeline[-1]
            if last["title"] == item["title"] and last["actor"] == item["actor"]:
                last["repeat_count"] = last.get("repeat_count", 1) + 1
                last["details"] = f"{last['title']} repeated ×{last['repeat_count']} times"
                continue
        item["repeat_count"] = 1
        deduped_timeline.append(item)

    return {
        "station_id": station_id,
        "total_events": len(deduped_timeline),
        "timeline": deduped_timeline[:25]
    }