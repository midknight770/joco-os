# app/routers/audit.py
"""Drift-audit endpoints: summary, findings, on-demand run and per-bike audit."""
import logging
import math
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import case, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.models import AuditFinding, AuditRun, Bike, SyncState
from app.services.audit import AuditEngine

logger = logging.getLogger("joco.audit")

router = APIRouter(tags=["Audit"])

MIRROR_LAG_TARGET_SECONDS = 900


async def _mirror_slo(db: AsyncSession) -> dict:
    """How far the mirror trails legacy, and how much of the fleet is covered.

    "Behind legacy" is measured from `bikes.legacy_last_synced_at`: the share of
    the fleet synced within the target is the audit coverage, and the average /
    worst age of that timestamp is the lag. The event-stream watermark adds the
    live-feed side of the same SLO."""
    now = datetime.utcnow()
    cutoff = now - timedelta(seconds=MIRROR_LAG_TARGET_SECONDS)
    lag_seconds = (
        func.julianday("now") - func.julianday(Bike.legacy_last_synced_at)
    ) * 86400.0
    row = (await db.execute(
        select(
            func.count(Bike.id),
            func.sum(case((Bike.legacy_last_synced_at >= cutoff, 1), else_=0)),
            func.avg(lag_seconds),
            func.max(lag_seconds),
        )
    )).first()
    total = int(row[0] or 0)
    fresh = int(row[1] or 0)
    coverage_pct = round(fresh / total * 100, 1) if total else 0.0
    avg_lag = round(float(row[2]), 1) if row[2] is not None else None
    max_lag = round(float(row[3]), 1) if row[3] is not None else None

    stream_lag = None
    wm = await db.get(SyncState, "event_stream_watermark")
    if wm is not None and wm.value:
        try:
            stream_lag = round(max(0.0, (now - datetime.fromisoformat(wm.value)).total_seconds()), 1)
        except Exception:
            stream_lag = None

    return {
        "target_seconds": MIRROR_LAG_TARGET_SECONDS,
        "bikes": total,
        "fresh_bikes": fresh,
        "coverage_pct": coverage_pct,
        "avg_lag_seconds": avg_lag,
        "max_lag_seconds": max_lag,
        "event_stream_lag_seconds": stream_lag,
        "meeting_target": bool(total and coverage_pct >= 95.0),
    }


async def _fleet_pass_slo(db: AsyncSession) -> dict:
    """Bound on how long one full-fleet drift pass takes, plus last completion.

    The audit walks bikes by cursor `bikes_per_run` at a time on the full-sync
    cadence, so a complete pass costs `runs_per_pass` runs. This is the
    "≤ target hours behind" guarantee for the audit itself."""
    fleet = int((await db.execute(select(func.count(Bike.id)))).scalar() or 0)
    bikes_per_run = await AuditEngine.bounded_bike_limit(db)
    interval_min = max(1, int(getattr(settings, "FULL_SYNC_INTERVAL_MINUTES", 60)))
    target_hours = max(1, int(getattr(settings, "AUDIT_FLEET_PASS_TARGET_HOURS", 6)))
    runs_per_pass = math.ceil(fleet / bikes_per_run) if bikes_per_run else 0
    est_hours = round(runs_per_pass * interval_min / 60.0, 1)
    last = await db.get(SyncState, "audit_last_full_pass_at")
    return {
        "fleet": fleet,
        "bikes_per_run": bikes_per_run,
        "runs_per_pass": runs_per_pass,
        "target_hours": target_hours,
        "estimated_pass_hours": est_hours,
        "meeting_target": bool(fleet and est_hours <= target_hours),
        "last_full_pass_at": last.value if last and last.value else None,
    }


@router.get("/api/v1/audit/summary", status_code=status.HTTP_200_OK, tags=["Audit"])
async def get_audit_summary(db: AsyncSession = Depends(get_db)):
    slo = await _mirror_slo(db)
    fleet_pass = await _fleet_pass_slo(db)
    run = (await db.execute(
        select(AuditRun)
        .where(AuditRun.finished_at.isnot(None))
        .order_by(AuditRun.id.desc())
        .limit(1)
    )).scalar_one_or_none()
    if not run:
        return {"has_run": False, "slo": slo, "fleet_pass": fleet_pass}
    drift_rows = (await db.execute(
        select(AuditFinding)
        .where(AuditFinding.classification == "DRIFT")
        .order_by(AuditFinding.created_at.desc())
        .limit(100)
    )).scalars().all()
    match_pct = round((run.matches / run.fields_checked) * 100, 2) if run.fields_checked else None
    return {
        "has_run": True,
        "slo": slo,
        "fleet_pass": fleet_pass,
        "run_id": run.id,
        "scope": run.scope,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
        "fields_checked": run.fields_checked,
        "matches": run.matches,
        "stale": run.stale,
        "drift": run.drift,
        "intentional": run.intentional,
        "match_pct": match_pct,
        "drift_findings": [
            {
                "entity_type": f.entity_type,
                "entity_id": f.entity_id,
                "entity_name": f.entity_name,
                "field": f.field,
                "local_value": f.local_value,
                "legacy_value": f.legacy_value,
                "detail": f.detail,
                "created_at": f.created_at.isoformat() if f.created_at else None,
            }
            for f in drift_rows
        ],
    }


@router.get("/api/v1/audit/findings", status_code=status.HTTP_200_OK, tags=["Audit"])
async def get_audit_findings(
    classification: Optional[str] = None,
    limit: int = 200,
    db: AsyncSession = Depends(get_db),
):
    stmt = select(AuditFinding).order_by(AuditFinding.created_at.desc()).limit(min(limit, 500))
    if classification:
        stmt = stmt.where(AuditFinding.classification == classification.upper())
    rows = (await db.execute(stmt)).scalars().all()
    return [
        {
            "id": f.id, "entity_type": f.entity_type, "entity_id": f.entity_id,
            "entity_name": f.entity_name, "field": f.field,
            "local_value": f.local_value, "legacy_value": f.legacy_value,
            "classification": f.classification, "detail": f.detail,
            "created_at": f.created_at.isoformat() if f.created_at else None,
        }
        for f in rows
    ]


@router.post("/api/v1/audit/run", status_code=status.HTTP_200_OK, tags=["Audit"])
async def trigger_audit(
    scope: str = "ALL",
    bike_limit: int = 90,
    db: AsyncSession = Depends(get_db),
):
    return await AuditEngine.run(db, scope=scope.upper(), bike_limit=min(max(bike_limit, 1), 300))


@router.get("/api/v1/audit/bike/{bike_id}", status_code=status.HTTP_200_OK, tags=["Audit"])
async def verify_bike(bike_id: int, db: AsyncSession = Depends(get_db)):
    bike = await db.get(Bike, bike_id)
    if not bike:
        raise HTTPException(status_code=404, detail="Bike not found")
    res = await AuditEngine.audit_bike(db, bike)
    return {
        "bike_id": bike_id,
        "name": bike.name,
        "checked": res.get("checked", 0),
        "findings": res.get("findings", []),
        "error": res.get("error"),
    }
