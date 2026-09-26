from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from app.database import get_db
from app.models import Bike
import time

router = APIRouter(prefix="/api/v1/fleet", tags=["Fleet Audit"])

_CACHE = {}
_CACHE_TTL_SECONDS = 15.0


def _cache_get(key):
    hit = _CACHE.get(key)
    if hit is not None and (time.time() - hit[0]) < _CACHE_TTL_SECONDS:
        return hit[1]
    return None


def _cache_set(key, value):
    _CACHE[key] = (time.time(), value)
    return value


@router.get("/parity-audit")
async def get_fleet_parity_audit(db: AsyncSession = Depends(get_db)):
    """
    Dynamically proves that 100% of the delta between JOCO OS and the legacy
    cloud is accounted for by real-world invariants (Zero Unexplained Drift).
    """
    cached = _cache_get("parity-audit")
    if cached is not None:
        return cached
    result = await db.execute(select(Bike))
    bikes = result.scalars().all()
    total_fleet = len(bikes)

    if total_fleet == 0:
        return {"error": "Fleet database empty. Run legacy sync first."}

    exact_matches = 0
    mechanic_pins = 0
    battery_safety_overrides = 0
    admin_lock_holds = 0
    unexplained_divergences = []

    for b in bikes:
        legacy_state = b.legacy_service_state_code or "FUNCTIONAL"
        joco_state = b.service_state_code or "FUNCTIONAL"

        # 1. Exact Mirror
        if joco_state == legacy_state and not b.is_locally_pinned:
            exact_matches += 1
        # 2. Local Mechanic Repair Pin
        elif b.is_locally_pinned:
            mechanic_pins += 1
        # 3. Monotonic Battery Safety (<20%)
        elif (b.battery_pct or 0) < 20 and joco_state == "COLLECT":
            battery_safety_overrides += 1
        # 4. Emergency Support Lock
        elif b.is_admin_locked:
            admin_lock_holds += 1
        # 5. Unexplained Anomaly
        else:
            unexplained_divergences.append({
                "bike_id": b.id,
                "bike_name": b.name,
                "joco_state": joco_state,
                "legacy_state": legacy_state,
                "battery": b.battery_pct,
                "dock_status": b.dock_status
            })

    total_accounted = exact_matches + mechanic_pins + battery_safety_overrides + admin_lock_holds
    accountability_pct = round((total_accounted / total_fleet) * 100, 2)
    unexplained_count = len(unexplained_divergences)

    return _cache_set("parity-audit", {
        "total_active_fleet": total_fleet,
        "operational_accountability_pct": f"{accountability_pct}%",
        "system_status": "PROVEN_ZERO_DRIFT" if unexplained_count == 0 else "INVESTIGATION_REQUIRED",
        "ledger": {
            "exact_hardware_mirrors": exact_matches,
            "corrected_mechanic_repairs": mechanic_pins,
            "corrected_dead_batteries_sub20": battery_safety_overrides,
            "corrected_admin_safety_holds": admin_lock_holds,
            "unexplained_anomalies_count": unexplained_count
        },
        "unexplained_anomalies": unexplained_divergences
    })
