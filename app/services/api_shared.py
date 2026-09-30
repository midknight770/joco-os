# app/services/api_shared.py
"""State shared by app.main and the API routers.

Response cache, SSE fan-out, the manual full-sync job and row serializers live
here so routers can use them without importing app.main (which would be a
circular import).
"""
import json
import logging
import time
from datetime import datetime

from app.database import AsyncSessionLocal

logger = logging.getLogger("joco.api")

RESPONSE_CACHE = {}
CACHE_TTL_SECONDS = 15.0


def cache_get(key):
    hit = RESPONSE_CACHE.get(key)
    if hit is not None and (time.time() - hit[0]) < CACHE_TTL_SECONDS:
        return hit[1]
    return None


def cache_set(key, value):
    RESPONSE_CACHE[key] = (time.time(), value)
    return value


def cache_clear():
    RESPONSE_CACHE.clear()


subscribers = set()


async def broadcast_event(event_type: str, data: dict):
    payload = f"data: {json.dumps({'type': event_type, 'data': data})}\n\n"
    for queue in list(subscribers):
        try:
            queue.put_nowait(payload)
        except Exception:
            pass


FULL_SYNC_STATE = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "error": None,
    "result": None,
}


async def run_full_sync():
    """Run LegacyFleetSyncer.full_sync in the background (own session) and
    publish the outcome so the cockpit's hard-refresh button can report it."""
    from app.services.legacy_syncer import LegacyFleetSyncer

    try:
        async with AsyncSessionLocal() as db:
            await LegacyFleetSyncer.full_sync(db, broadcast_callback=broadcast_event)
        FULL_SYNC_STATE.update({
            "finished_at": datetime.utcnow().isoformat(),
            "error": None,
            "result": {"status": "completed"},
        })
        await broadcast_event("FULL_SYNC_COMPLETE", {"timestamp": datetime.utcnow().isoformat()})
    except Exception as e:
        FULL_SYNC_STATE.update({
            "finished_at": datetime.utcnow().isoformat(),
            "error": str(e),
        })
        logger.exception("Manual full sync failed")
    finally:
        FULL_SYNC_STATE["running"] = False


def serialize_rental(r) -> dict:
    return {
        "id": r.id,
        "status": r.status,
        "bike_id": r.bike_id,
        "customer_id": r.customer_id,
        "started_at": r.started_at.isoformat() if r.started_at else None,
        "ended_at": r.ended_at.isoformat() if r.ended_at else None,
        "duration_minutes": r.duration_minutes,
        "distance_meters": r.distance_meters,
        "late_fee": r.late_fee_charged_at is not None,
        "late_fee_charged_at": r.late_fee_charged_at.isoformat() if r.late_fee_charged_at else None,
        "start_station_id": r.start_station_id,
        "end_station_id": r.end_station_id,
        "start": {"lat": r.start_lat, "lng": r.start_lng} if r.start_lat else None,
        "end": {"lat": r.end_lat, "lng": r.end_lng} if r.end_lat else None,
        "pass_name": r.pass_name,
        "pass_type": r.pass_type,
        "overage": json.loads(r.overage_json) if r.overage_json else [],
        "overage_total": r.overage_total,
        "start_station_address": r.start_station_address,
        "end_station_address": r.end_station_address,
        "legacy_updated_at": r.legacy_updated_at.isoformat() if r.legacy_updated_at else None,
    }


def serialize_damage(d) -> dict:
    parts = json.loads(d.damaged_parts_json) if d.damaged_parts_json else []
    images = json.loads(d.image_urls_json) if d.image_urls_json else []
    reporter = "Customer" if d.customer_id else ("Employee" if d.user_id else "System")
    return {
        "id": d.id,
        "vehicle_id": d.vehicle_id,
        "rental_id": d.rental_id,
        "damaged_parts": parts,
        "title": ", ".join(parts) if parts else "Damage reported",
        "images": images,
        "notes": d.notes,
        "status": d.status,
        "severity": d.severity,
        "reported_by": reporter,
        "reported_by_id": d.customer_id or d.user_id,
        "created_at": d.created_at.isoformat() if d.created_at else None,
    }
