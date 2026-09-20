# app/services/reconciler.py
from datetime import datetime, timedelta
from app.models import Station, Bike
from app.config import settings
import logging

logger = logging.getLogger("joco.reconciler")

# --- Single source of truth for rentability ---
MIN_RENTABLE_BATTERY_PCT = 20
RENTABLE_DOCK_STATES = ("DOCKED", "DOCKED_UNASSIGNED")


def compute_is_available(bike: Bike) -> bool:
    """The ONLY place rentability is decided.
    Called by reconcile_bike and by every endpoint that mutates a bike."""
    if bike is None:
        return False

    if bike.is_admin_locked:
        return False
    if (bike.battery_pct or 0) < MIN_RENTABLE_BATTERY_PCT:
        return False
    if bike.is_in_rental:
        return False
    if bike.is_online is False:
        return False
    if (bike.service_state_code or "FUNCTIONAL") != "FUNCTIONAL":
        return False
    if bike.dock_status not in RENTABLE_DOCK_STATES:
        return False

    return True


def build_station_bff_response(station: Station, bikes=None) -> dict:
    now = datetime.utcnow()
    ttl = timedelta(hours=settings.HUMAN_AUDIT_TTL_HOURS)

    ports = station.ports or []
    if bikes is None:
        bikes = station.bikes or []

    occupied_ports = sum(1 for p in ports if p.state == "OCCUPIED")
    vacant_ports = sum(1 for p in ports if p.state == "VACANT")

    docked_bikes = [b for b in bikes if b.dock_status == "DOCKED"]
    true_rentable_bikes_count = sum(1 for b in docked_bikes if b.is_available)

    is_audit_active = (
        station.last_human_audit_at is not None
        and (now - station.last_human_audit_at) <= ttl
    )

    if is_audit_active:
        verified_broken = station.last_human_audit_ext or 0
        effective_rentable = max(0, occupied_ports - verified_broken)
        origin = "DYNAMIC_HUMAN_HARDWARE_HYBRID"
    else:
        verified_broken = max(0, occupied_ports - true_rentable_bikes_count)
        effective_rentable = true_rentable_bikes_count
        origin = "HARDWARE_TELEMETRY_SYNCED"

    return {
        "station_id": station.id,
        "name": station.name,
        "address": station.address,
        "coordinates": {"lat": float(station.lat or 0.0), "lng": float(station.lng or 0.0)},
        "total_docks": station.total_docks or len(ports),
        "hardware_snapshot": {
            "occupied_ports_count": occupied_ports,
            "vacant_ports_count": vacant_ports,
            "ports": [{"id": p.id, "state": p.state, "bike_id": p.bike_id} for p in ports]
        },
        "business_snapshot": {
            "effective_rentable_count": effective_rentable,
            "verified_external_repair_count": verified_broken,
            "origin": origin,
            "last_audit_at": station.last_human_audit_at.isoformat() if station.last_human_audit_at else None,
            "last_audit_photo_url": station.last_audit_photo_url
        },
        "reconciliation": {
            "delta_hardware_vs_business": occupied_ports - effective_rentable,
            "state_flag": "SYNCED" if (occupied_ports == effective_rentable) else "ATTENTION_REQUIRED"
        }
    }


async def reconcile_bike(bike: Bike) -> None:
    if not bike:
        return

    joco_state = bike.service_state_code or "FUNCTIONAL"
    legacy_state = bike.legacy_service_state_code or "FUNCTIONAL"

    is_mismatch = (joco_state != legacy_state)
    is_broken_legacy = legacy_state in ["SERVICE_WORKSHOP", "COLLECT", "SERVICE_EXTERNAL", "SERVICE_ON_SITE"]

    bike.has_contradiction = False
    bike.contradiction_details = None

    if is_mismatch and not bike.is_locally_pinned:
        bike.has_contradiction = True
        bike.contradiction_details = (
            f"Legacy cloud reports '{legacy_state}', but JOCO OS says '{joco_state}'. "
            f"No local pin active. Investigation required."
        )
    elif is_mismatch and bike.is_locally_pinned:
        bike.has_contradiction = True
        bike.contradiction_details = (
            f"🛡️ Mechanic pin shields '{joco_state}' against legacy cloud '{legacy_state}'. "
            f"Supervisor can confirm or override."
        )

    # Causal invalidation
    if (
        bike.is_locally_pinned
        and bike.last_status_override_at is not None
        and bike.last_trip_end_at is not None
        and bike.last_trip_end_at > bike.last_status_override_at
        and is_broken_legacy
    ):
        logger.info(
            f"🔄 Causal Invalidation for Bike {bike.name}: "
            f"Trip ended after repair, breaking pin."
        )
        bike.is_locally_pinned = False
        bike.service_state_code = legacy_state
        bike.local_override_source = None
        bike.local_override_reason = "Causal Invalidation: Trip after repair, bike broken again."
        bike.last_status_override_at = datetime.utcnow()

    # Rentability now has exactly one definition (no duplicated/looser math)
    bike.is_available = compute_is_available(bike)
    bike.updated_at = datetime.utcnow()
