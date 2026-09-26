# app/services/trip_watch.py
"""Trip Watch: the locally-generated 6-hour recovery report.

Mirrors the WhatsApp 'NEW YORK - 6 HOUR REPORT' the support team maintains by
hand: a snapshot of every active rental older than the threshold, bucketed
NEED TO RECOVER vs TRIP OVER 6 HOURS (NO ACTION REQUIRED), with the bike code,
customer email, and trip duration per row.

Generated exclusively from the local mirror. The legacy API is never written;
call-outcome annotations live in local tables only.
"""
import logging
from datetime import datetime, timedelta
from typing import Optional

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Bike, Customer, Rental, TripReport, TripReportRow

logger = logging.getLogger("joco.trip_watch")

TRIP_AGE_THRESHOLD_HOURS = 6
# Support-flagged states that promote a long trip into NEED TO RECOVER.
RECOVERY_STATES = {"INSPECT", "COLLECT"}

# Local-only call outcomes (mirrors the notes support types into the WA chat).
CALL_OUTCOMES = {
    "VOICEMAIL": "went to voicemail, bike is locked.",
    "RETURNING": "returning soon.",
    "ALREADY_RETURNED": "bike already returned.",
    "RECOVERED": "recovered.",
}


def format_age(seconds) -> str:
    if seconds is None:
        return "—"
    total = max(0, int(seconds))
    days, rem = divmod(total, 86400)
    hours, rem = divmod(rem, 3600)
    minutes = rem // 60
    return f"{days}d {hours}h {minutes}m"


def _row_outcome_text(row: TripReportRow) -> str:
    if row.call_outcome == "OTHER":
        return (row.outcome_notes or "").strip()
    return CALL_OUTCOMES.get(row.call_outcome or "", "")


def format_report_text(report: TripReport, rows: list) -> str:
    """Render the snapshot in the same shape as the WhatsApp report."""
    stamp = report.generated_at.strftime("%d/%m/%Y") if report.generated_at else ""
    lines = [f"NEW YORK - 6 HOUR REPORT {stamp}", ""]

    recovery = [r for r in rows if r.bucket == "NEEDS_RECOVERY"]
    no_action = [r for r in rows if r.bucket != "NEEDS_RECOVERY"]

    lines.append("NEED TO RECOVER")
    lines.append("")
    for r in recovery:
        lines.append(f"{format_age(r.age_seconds)} {r.bike_name} - {r.customer_email or 'unknown'} NEED TO RECOVER")

    lines.append("")
    lines.append("TRIP OVER 6 HOURS (NO ACTION REQUIRED)")
    lines.append("")
    for r in no_action:
        suffix = _row_outcome_text(r)
        line = f"{format_age(r.age_seconds)} {r.bike_name} - {r.customer_email or 'unknown'}"
        if suffix:
            line = f"{line} {suffix}"
        lines.append(line)

    return "\n".join(lines).rstrip() + "\n"


def _serialize_row(row: TripReportRow) -> dict:
    return {
        "id": row.id,
        "report_id": row.report_id,
        "rental_id": row.rental_id,
        "bike_id": row.bike_id,
        "bike_name": row.bike_name,
        "customer_email": row.customer_email,
        "started_at": row.started_at.isoformat() if row.started_at else None,
        "age_seconds": row.age_seconds,
        "age_label": format_age(row.age_seconds),
        "bucket": row.bucket,
        "service_state_code": row.service_state_code,
        "battery_pct": row.battery_pct,
        "is_online": bool(row.is_online),
        "coordinates": {"lat": row.lat, "lng": row.lng} if row.lat is not None else None,
        "address": row.address,
        "call_outcome": row.call_outcome,
        "outcome_notes": row.outcome_notes,
    }


async def generate_trip_report(db: AsyncSession, trigger: str = "scheduled") -> dict:
    """Snapshot every ongoing trip older than the threshold into a TripReport.

    An 'ongoing trip' is a bike currently flagged is_in_rental by telemetry,
    paired with its most recent ACTIVE rental. This avoids the stale
    ACTIVE-status rows in the mirror (ended trips never closed locally) and
    guarantees one row per bike.
    """
    now = datetime.utcnow()
    cutoff = now - timedelta(hours=TRIP_AGE_THRESHOLD_HOURS)

    bikes = (await db.execute(select(Bike).where(Bike.is_in_rental.is_(True)))).scalars().all()
    bike_ids = [b.id for b in bikes]
    latest_by_bike = {}
    if bike_ids:
        rentals = (await db.execute(
            select(Rental)
            .where(
                Rental.status == "ACTIVE",
                Rental.bike_id.in_(bike_ids),
                Rental.started_at.isnot(None),
            )
            .order_by(Rental.started_at.desc())
        )).scalars().all()
        for r in rentals:
            if r.bike_id not in latest_by_bike:
                latest_by_bike[r.bike_id] = r

    customer_ids = {r.customer_id for r in latest_by_bike.values() if r.customer_id}
    customers = {}
    if customer_ids:
        c_res = await db.execute(select(Customer).where(Customer.id.in_(list(customer_ids))))
        customers = {c.id: c for c in c_res.scalars().all()}

    report = TripReport(generated_at=now, trigger=trigger, total_trips=0, needs_recovery=0, no_action=0)
    db.add(report)
    await db.flush()

    rows: list = []
    for bike in bikes:
        rental = latest_by_bike.get(bike.id)
        if rental is None or rental.started_at is None:
            continue
        age_seconds = int((now - rental.started_at).total_seconds())
        if age_seconds < TRIP_AGE_THRESHOLD_HOURS * 3600 or rental.started_at > cutoff:
            continue
        customer = customers.get(rental.customer_id)
        local_state = (bike.service_state_code or "").upper()
        legacy_state = (bike.legacy_service_state_code or "").upper()
        needs_recovery = bool(local_state in RECOVERY_STATES or legacy_state in RECOVERY_STATES)
        row = TripReportRow(
            report_id=report.id,
            rental_id=rental.id,
            bike_id=bike.id,
            bike_name=bike.name,
            customer_email=customer.email if customer else None,
            started_at=rental.started_at,
            age_seconds=age_seconds,
            bucket="NEEDS_RECOVERY" if needs_recovery else "NO_ACTION",
            service_state_code=bike.service_state_code,
            battery_pct=bike.battery_pct,
            is_online=bool(bike.is_online),
            lat=bike.last_lat,
            lng=bike.last_lng,
            address=bike.address,
        )
        db.add(row)
        rows.append(row)
        if needs_recovery:
            report.needs_recovery += 1
        else:
            report.no_action += 1
        report.total_trips += 1

    await db.commit()
    logger.info(
        f"📋 Trip Watch #{report.id} ({trigger}): {report.total_trips} trips "
        f"({report.needs_recovery} need recovery, {report.no_action} no action)"
    )
    return await _serialize_report(db, report, fresh=True)


async def prune_trip_reports(db: AsyncSession, keep: int = 40) -> int:
    """Keep only the newest `keep` snapshots (local hygiene, mirrors D6)."""
    ids = (await db.execute(
        select(TripReport.id).order_by(TripReport.id.desc()).offset(keep)
    )).scalars().all()
    if not ids:
        return 0
    res = await db.execute(delete(TripReport).where(TripReport.id.in_(ids)))
    await db.commit()
    return res.rowcount or 0


async def _serialize_report(db: AsyncSession, report: TripReport, fresh: bool = False) -> dict:
    row_res = await db.execute(
        select(TripReportRow)
        .where(TripReportRow.report_id == report.id)
        .order_by(TripReportRow.age_seconds.desc())
    )
    rows = row_res.scalars().all()
    recovery = [r for r in rows if r.bucket == "NEEDS_RECOVERY"]
    no_action = [r for r in rows if r.bucket != "NEEDS_RECOVERY"]

    return {
        "report": {
            "id": report.id,
            "generated_at": report.generated_at.isoformat() if report.generated_at else None,
            "trigger": report.trigger,
            "total_trips": report.total_trips,
            "needs_recovery": report.needs_recovery,
            "no_action": report.no_action,
            "threshold_hours": TRIP_AGE_THRESHOLD_HOURS,
            "whatsapp_text": format_report_text(report, rows),
        },
        "needs_recovery": [_serialize_row(r) for r in recovery],
        "no_action": [_serialize_row(r) for r in no_action],
        "row_count": len(rows),
        "freshly_generated": fresh,
    }


async def get_latest_trip_report(db: AsyncSession) -> Optional[dict]:
    report = (await db.execute(
        select(TripReport).order_by(TripReport.generated_at.desc(), TripReport.id.desc()).limit(1)
    )).scalar_one_or_none()
    if report is None:
        return None
    return await _serialize_report(db, report)


async def get_trip_report_history(db: AsyncSession, limit: int = 10) -> list[dict]:
    reports = (await db.execute(
        select(TripReport)
        .order_by(TripReport.generated_at.desc(), TripReport.id.desc())
        .limit(min(max(limit, 1), 50))
    )).scalars().all()
    return [
        {
            "id": r.id,
            "generated_at": r.generated_at.isoformat() if r.generated_at else None,
            "trigger": r.trigger,
            "total_trips": r.total_trips,
            "needs_recovery": r.needs_recovery,
            "no_action": r.no_action,
        }
        for r in reports
    ]
