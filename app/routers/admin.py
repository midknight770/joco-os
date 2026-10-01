# app/routers/admin.py
"""Admin / maintenance endpoints: on-demand sync jobs, the background
full-sync trigger, and local recompute helpers."""
import asyncio
import logging
from datetime import datetime
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.config import settings
from app.models import Bike
from app.services import runtime_options
from app.services.api_shared import (
    FULL_SYNC_STATE as _full_sync_state,
    broadcast_event,
    run_full_sync as _run_full_sync,
)
from app.services.legacy_syncer import LegacyFleetSyncer

logger = logging.getLogger("joco.admin")

router = APIRouter(prefix="/api/v1/admin", tags=["Admin"])


@router.post("/sync-damages", tags=["Admin"])
async def admin_sync_damages(max_vehicles: int = 200, db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.sync_all_damages(db, max_vehicles)


@router.post("/sync-rentals-delta", tags=["Admin"])
async def admin_sync_rentals_delta(db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.sync_rentals_delta(db)


@router.post("/sync-rentals-backfill", tags=["Admin"])
async def admin_sync_rentals_backfill(days: int = 30, db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.sync_rentals_backfill(db, days)


@router.post("/sync-customers-backfill", tags=["Admin"])
async def admin_sync_customers_backfill(
    pages: int = 100,
    restart: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Force the customer/user directory catch-up from legacy.

    ``pages`` bounds the sweep (200 customers per page). ``restart=true``
    clears the saved cursor and re-walks from the newest updatedAt — safe
    because every row is upserted."""
    return await LegacyFleetSyncer.sync_customers_backfill(
        db, max_pages=max(1, pages), restart=restart
    )


@router.post("/full-sync", tags=["Admin"])
async def admin_full_sync():
    """Manually trigger a full telemetry reconciliation from legacy (all
    vehicles, event stream catch-up, station detail, flag events, customer
    backfill, prunes + audit). Runs in the background so the request returns
    immediately; poll /api/v1/admin/full-sync/status for completion."""
    if _full_sync_state["running"]:
        return {
            "status": "already_running",
            "started_at": _full_sync_state["started_at"],
        }
    _full_sync_state.update({
        "running": True,
        "started_at": datetime.utcnow().isoformat(),
        "finished_at": None,
        "error": None,
        "result": None,
    })
    asyncio.create_task(_run_full_sync())
    await broadcast_event("FULL_SYNC_STARTED", {"timestamp": _full_sync_state["started_at"]})
    return {"status": "started", "started_at": _full_sync_state["started_at"]}


@router.get("/full-sync/status", tags=["Admin"])
async def admin_full_sync_status():
    return _full_sync_state


@router.post("/sync-history/{bike_id}")
async def sync_bike_history(bike_id: int, days_back: int = 1, db: AsyncSession = Depends(get_db)):
    result = await LegacyFleetSyncer.sync_rental_history(db, bike_id, days_back)
    return result


@router.post("/sync-all-histories")
async def sync_all_histories(
    days_back: int = 1,
    max_bikes: Optional[int] = None,
    db: AsyncSession = Depends(get_db),
):
    result = await LegacyFleetSyncer.sync_all_rental_histories(db, days_back, max_bikes)
    return result


@router.post("/reconcile-rentals")
async def reconcile_rentals(db: AsyncSession = Depends(get_db)):
    return await LegacyFleetSyncer.reconcile_active_rentals(db)


@router.post("/sync-pass-prices")
async def sync_pass_prices(per_run: int = 200, db: AsyncSession = Depends(get_db)):
    """Manually run the bounded exact-pricing sweep harder than the background
    cadence (still bounded to ``per_run`` purchases this call)."""
    return await LegacyFleetSyncer.sync_rental_pass_prices(db, per_run=per_run)


@router.get("/sync/status")
async def sync_status(db: AsyncSession = Depends(get_db)):
    return {
        "paused": await LegacyFleetSyncer.is_sync_paused(db),
        "enabled": bool(getattr(settings, "LEGACY_SYNC_ENABLED", False)),
    }


@router.post("/sync/pause")
async def sync_pause(db: AsyncSession = Depends(get_db)):
    await LegacyFleetSyncer.set_sync_paused(db, True)
    return {"paused": True}


@router.post("/sync/resume")
async def sync_resume(db: AsyncSession = Depends(get_db)):
    await LegacyFleetSyncer.set_sync_paused(db, False)
    return {"paused": False}


class OptionsPatch(BaseModel):
    values: Dict[str, Any]


@router.get("/options", tags=["Admin"])
async def admin_get_options():
    """The Developer Options panel: every runtime-tunable knob, its schema and
    current value. Read-only here; PATCH to change."""
    return runtime_options.describe()


@router.patch("/options", tags=["Admin"])
async def admin_set_options(patch: OptionsPatch, db: AsyncSession = Depends(get_db)):
    try:
        values = await runtime_options.update(db, patch.values)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"values": values}


@router.post("/options/reset", tags=["Admin"])
async def admin_reset_options(db: AsyncSession = Depends(get_db)):
    return {"values": await runtime_options.reset(db)}


@router.post("/maintenance/prune", tags=["Admin"])
async def admin_prune(db: AsyncSession = Depends(get_db)):
    """Prune past-retention events/rentals/tracks and reclaim space, now."""
    events = await LegacyFleetSyncer.prune_fleet_events(db)
    rentals = await LegacyFleetSyncer.prune_rentals(db)
    await LegacyFleetSyncer.prune_rental_tracks(db)
    reclaim = await LegacyFleetSyncer.reclaim_space()
    return {"fleet_events": events, "rentals": rentals, "reclaim": reclaim}


@router.post("/maintenance/reclaim", tags=["Admin"])
async def admin_reclaim():
    """Run incremental_vacuum + WAL truncate without pruning."""
    return await LegacyFleetSyncer.reclaim_space()


@router.post("/maintenance/vacuum", tags=["Admin"])
async def admin_vacuum():
    """Full DB compaction (VACUUM). Heavy and one-time — blocks writes while it
    runs. Reclaims every free page left by pruning."""
    return await LegacyFleetSyncer.vacuum_full()


@router.post("/force-vehicle-sync")
async def force_vehicle_sync(db: AsyncSession = Depends(get_db)):
    try:
        await LegacyFleetSyncer._sync_all_vehicles(db)
        return {"status": "Full vehicle sync completed successfully"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/recalculate-availability")
async def recalculate_availability(db: AsyncSession = Depends(get_db)):
    from app.services.reconciler import reconcile_bike
    result = await db.execute(select(Bike))
    bikes = result.scalars().all()
    count = 0
    for bike in bikes:
        await reconcile_bike(bike)
        count += 1
    await db.commit()
    return {"status": f"Recalculated is_available for {count} bikes"}
