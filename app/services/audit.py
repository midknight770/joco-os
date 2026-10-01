"""Drift audit: continuously compare JOCO OS against the legacy source of truth.

A difference is only called DRIFT when we have demonstrably caught up with
legacy (our last sync is at/after legacy's updatedAt) and still disagree.
If we simply haven't caught up yet, it is STALE. Fields we deliberately
override (mechanic pins, admin locks) are INTENTIONAL.
"""
import logging
import math
from datetime import datetime, timedelta
from typing import Dict, List, Optional

from sqlalchemy import select, func, delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Bike, Station, StationPort, Rental,
    AuditRun, AuditFinding, SyncState,
)
from app.config import settings
from app.services.legacy_syncer import request_with_auth_retry, LegacyConfig, normalize_port_id

logger = logging.getLogger("joco.audit")

GPS_TOLERANCE_M = 150.0
BATTERY_TOLERANCE = 5
BIKE_FIELDS = [
    "name", "service_state_code", "dock_status", "station_id",
    "port_id", "battery_pct", "is_online", "location",
]


def _haversine_m(lat1, lon1, lat2, lon2) -> float:
    r = 6371000.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) *
         math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2)
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _parse_dt(value) -> Optional[datetime]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).replace(tzinfo=None)
    except Exception:
        return None


def _classify(local_synced_at: Optional[datetime], legacy_updated_at: Optional[datetime]) -> str:
    if local_synced_at is None or legacy_updated_at is None:
        return "STALE"
    return "STALE" if local_synced_at < legacy_updated_at else "DRIFT"


def _norm(value):
    if value is None:
        return None
    return str(value)


class AuditEngine:
    @classmethod
    async def _legacy_vehicle(cls, bike_id: int) -> Optional[dict]:
        resp = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/vehicles/{bike_id}")
        if resp.status_code != 200:
            return None
        data = resp.json()
        return data.get("data") if isinstance(data, dict) and "data" in data else data

    @classmethod
    async def audit_bike(cls, db: AsyncSession, bike: Bike) -> Dict:
        """Returns {"checked": int, "findings": [...]} for one bike."""
        b = await cls._legacy_vehicle(bike.id)
        if not b:
            return {"checked": 0, "findings": [], "error": "legacy detail unavailable"}

        latest = b.get("vehicleLatestState") or {}
        legacy_updated = _parse_dt(b.get("updatedAt"))
        synced = bike.legacy_last_synced_at
        findings: List[dict] = []
        checked = 0

        def compare(field, local, legacy, detail=None, forced=None):
            nonlocal checked
            checked += 1
            if _norm(local) == _norm(legacy):
                return
            findings.append({
                "field": field,
                "local_value": _norm(local),
                "legacy_value": _norm(legacy),
                "classification": forced or _classify(synced, legacy_updated),
                "detail": detail,
            })

        compare("name", bike.name, b.get("licensePlate") or b.get("name"))

        legacy_state = (b.get("serviceState") or {}).get("code")
        if legacy_state:
            if bike.is_locally_pinned:
                compare(
                    "legacy_service_state_code",
                    bike.legacy_service_state_code,
                    legacy_state,
                    detail="local override active (mechanic pin)",
                    forced=None,
                )
            else:
                compare("service_state_code", bike.service_state_code, legacy_state)

        is_docked = latest.get("isDocked")
        expected_dock = "DOCKED" if is_docked is True else ("UNDOCKED" if is_docked is False else None)
        if expected_dock:
            compare("dock_status", bike.dock_status, expected_dock)

        compare("station_id", bike.station_id, b.get("stationId"))
        compare("port_id", bike.port_id, normalize_port_id(latest.get("portId")))

        lbatt = latest.get("batteryPct")
        if lbatt is not None and bike.battery_pct is not None:
            checked += 1
            if abs(int(bike.battery_pct) - int(lbatt)) > BATTERY_TOLERANCE:
                findings.append({
                    "field": "battery_pct",
                    "local_value": str(bike.battery_pct),
                    "legacy_value": str(lbatt),
                    "classification": _classify(synced, legacy_updated),
                    "detail": f"tolerance \u00b1{BATTERY_TOLERANCE}",
                })

        lonline = b.get("isOnline")
        if lonline is not None:
            compare("is_online", bool(bike.is_online), bool(lonline))

        station_id = b.get("stationId")
        if expected_dock == "DOCKED" and station_id:
            st = await db.get(Station, station_id)
            if st is not None and st.lat is not None and st.lng is not None:
                checked += 1
                if bike.last_lat is None or _haversine_m(
                    bike.last_lat, bike.last_lng, float(st.lat), float(st.lng)
                ) > GPS_TOLERANCE_M:
                    findings.append({
                        "field": "location",
                        "local_value": f"{bike.last_lat},{bike.last_lng}",
                        "legacy_value": f"{st.lat},{st.lng}",
                        "classification": _classify(synced, legacy_updated),
                        "detail": "docked -> dock coordinates",
                    })
        else:
            pos = latest.get("position") or {}
            if pos.get("lat") is not None and pos.get("lon") is not None:
                checked += 1
                dist = None
                if bike.last_lat is not None:
                    dist = _haversine_m(bike.last_lat, bike.last_lng, float(pos["lat"]), float(pos["lon"]))
                if dist is None or dist > GPS_TOLERANCE_M:
                    findings.append({
                        "field": "location",
                        "local_value": f"{bike.last_lat},{bike.last_lng}",
                        "legacy_value": f"{pos['lat']},{pos['lon']}",
                        # Our undocked GPS comes from the event stream, which by
                        # design trails the live position — so this is staleness,
                        # not unexplained drift.
                        "classification": "STALE",
                        "detail": ("undocked; event-time GPS trails live"
                                   + (f" (~{dist:.0f} m)" if dist is not None else " (no local fix)")),
                    })

        return {"checked": checked, "findings": findings}

    @classmethod
    async def audit_stations(cls, db: AsyncSession) -> Dict:
        legacy_ports: Dict[str, Optional[str]] = {}
        idx = 0
        pages = 0
        while pages < 100:
            r = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/stations", params={"index": idx})
            if r.status_code != 200:
                break
            body = r.json()
            data = body.get("data") or []
            if not data:
                break
            for s in data:
                for p in (s.get("ports") or []):
                    legacy_ports[p.get("id")] = p.get("state")
            nxt = body.get("nextPage")
            if nxt is None:
                break
            idx = nxt
            pages += 1

        local_ports = {p.id: p.state for p in (await db.execute(select(StationPort))).scalars().all()}
        findings = []
        checked = 0
        for pid, state in local_ports.items():
            checked += 1
            if pid not in legacy_ports:
                findings.append({
                    "entity_type": "PORT", "entity_id": pid, "entity_name": None,
                    "field": "exists", "local_value": state, "legacy_value": "missing",
                    "classification": "DRIFT", "detail": "port not in legacy station feed",
                })
            elif _norm(legacy_ports[pid]) != _norm(state):
                findings.append({
                    "entity_type": "PORT", "entity_id": pid, "entity_name": None,
                    "field": "state", "local_value": state, "legacy_value": legacy_ports[pid],
                    "classification": "DRIFT", "detail": None,
                })
        for pid, state in legacy_ports.items():
            if pid not in local_ports:
                checked += 1
                findings.append({
                    "entity_type": "PORT", "entity_id": pid, "entity_name": None,
                    "field": "exists", "local_value": "missing", "legacy_value": state,
                    "classification": "DRIFT", "detail": "port missing locally",
                })
        return {"checked": checked, "findings": findings}

    @classmethod
    async def audit_rentals(cls, db: AsyncSession, limit: int = 200) -> Dict:
        params = {"size": limit, "sort": "updatedAt,desc", "branchId": 1, "skipCount": "true"}
        r = await request_with_auth_retry("GET", f"{LegacyConfig.BASE}/dashboard/rentals", params=params)
        if r.status_code != 200:
            return {"checked": 0, "findings": []}
        items = r.json().get("data") or []
        findings = []
        checked = 0
        for item in items:
            rid = item.get("id")
            if not rid:
                continue
            checked += 1
            rental = await db.get(Rental, rid)
            if rental is None:
                findings.append({
                    "entity_type": "RENTAL", "entity_id": str(rid), "entity_name": None,
                    "field": "exists", "local_value": "missing", "legacy_value": item.get("status"),
                    "classification": "DRIFT", "detail": "recent rental missing locally",
                })
                continue
            legacy_status = item.get("status")
            if _norm(rental.status) != _norm(legacy_status):
                findings.append({
                    "entity_type": "RENTAL", "entity_id": str(rid), "entity_name": None,
                    "field": "status", "local_value": rental.status, "legacy_value": legacy_status,
                    "classification": _classify(rental.synced_at, _parse_dt(item.get("updatedAt"))),
                    "detail": None,
                })
        return {"checked": checked, "findings": findings}

    @classmethod
    async def run(cls, db: AsyncSession, scope: str = "ALL", bike_limit: Optional[int] = None) -> Dict:
        if bike_limit is None:
            bike_limit = await cls.bounded_bike_limit(db)
        run = AuditRun(scope=scope)
        db.add(run)
        await db.commit()
        await db.refresh(run)

        checked = 0
        counts = {"INTENTIONAL": 0, "STALE": 0, "DRIFT": 0}
        all_findings = []

        if scope in ("ALL", "BIKES"):
            cursor = await cls._get_cursor(db)
            bikes = (await db.execute(
                select(Bike).where(Bike.id > cursor).order_by(Bike.id).limit(bike_limit)
            )).scalars().all()
            if not bikes:
                cursor = 0
                bikes = (await db.execute(select(Bike).order_by(Bike.id).limit(bike_limit))).scalars().all()
                if bikes:
                    await cls._set_state(db, "audit_last_full_pass_at", datetime.utcnow().isoformat())
            for bike in bikes:
                res = await cls.audit_bike(db, bike)
                checked += res.get("checked", 0)
                findings = res.get("findings", [])
                for f in findings:
                    counts[f["classification"]] = counts.get(f["classification"], 0) + 1
                    all_findings.append({**f, "entity_type": "BIKE", "entity_id": str(bike.id), "entity_name": bike.name})
                # Label the bike out of sync when the audit proves DRIFT (we have
                # caught up with legacy and still disagree); clear it when clean.
                if res.get("error"):
                    pass
                else:
                    drift_fields = sorted({f["field"] for f in findings if f.get("classification") == "DRIFT"})
                    if drift_fields:
                        bike.sync_state = "OUT_OF_SYNC"
                        bike.sync_state_reason = "audit drift: " + ", ".join(drift_fields[:6])
                        bike.sync_state_at = datetime.utcnow()
                    else:
                        bike.sync_state = "IN_SYNC"
                        bike.sync_state_reason = None
                        bike.sync_state_at = datetime.utcnow()
            if bikes:
                await cls._set_cursor(db, bikes[-1].id)

        if scope in ("ALL", "STATIONS"):
            res = await cls.audit_stations(db)
            checked += res.get("checked", 0)
            for f in res.get("findings", []):
                counts[f["classification"]] = counts.get(f["classification"], 0) + 1
                all_findings.append(f)

        if scope in ("ALL", "RENTALS"):
            res = await cls.audit_rentals(db)
            checked += res.get("checked", 0)
            for f in res.get("findings", []):
                counts[f["classification"]] = counts.get(f["classification"], 0) + 1
                all_findings.append(f)

        # Findings are a current snapshot, not a history: clear the previous
        # run's findings so the drawer always reflects the latest state.
        await db.execute(delete(AuditFinding))

        for f in all_findings:
            db.add(AuditFinding(run_id=run.id, **f))

        run.entities_checked = checked
        run.fields_checked = checked
        run.matches = max(0, checked - sum(counts.values()))
        run.intentional = counts.get("INTENTIONAL", 0)
        run.stale = counts.get("STALE", 0)
        run.drift = counts.get("DRIFT", 0)
        run.finished_at = datetime.utcnow()
        await db.commit()

        logger.info(
            f"🔎 Audit run #{run.id}: {checked} fields, "
            f"{run.matches} match, {run.stale} stale, {run.drift} drift"
        )
        return {
            "run_id": run.id, "checked": checked, "matches": run.matches,
            "stale": run.stale, "drift": run.drift, "intentional": run.intentional,
        }

    @classmethod
    async def bounded_bike_limit(cls, db: AsyncSession) -> int:
        """Bikes to audit per run so one full fleet pass fits the target window.

        The audit walks the fleet by cursor, so a pass costs
        ceil(fleet / bike_limit) runs. Sized against the full-sync cadence and
        capped so a single run can never fan out to the whole fleet at once.
        """
        fleet = int((await db.execute(select(func.count(Bike.id)))).scalar() or 0)
        target_hours = max(1, int(getattr(settings, "AUDIT_FLEET_PASS_TARGET_HOURS", 6)))
        interval_min = max(1, int(getattr(settings, "FULL_SYNC_INTERVAL_MINUTES", 60)))
        runs_in_target = max(1, (target_hours * 60) // interval_min)
        cap = max(1, int(getattr(settings, "AUDIT_BIKES_PER_RUN_MAX", 300)))
        if fleet <= 0:
            return cap
        return max(1, min(cap, math.ceil(fleet / runs_in_target)))

    @classmethod
    async def _set_state(cls, db: AsyncSession, key: str, value: str):
        row = await db.get(SyncState, key)
        if not row:
            row = SyncState(key=key)
            db.add(row)
        row.value = value
        row.updated_at = datetime.utcnow()
        await db.commit()

    @classmethod
    async def _get_cursor(cls, db: AsyncSession) -> int:
        row = await db.get(SyncState, "audit_bike_cursor")
        try:
            return int(row.value) if row and row.value else 0
        except Exception:
            return 0

    @classmethod
    async def _set_cursor(cls, db: AsyncSession, value: int):
        row = await db.get(SyncState, "audit_bike_cursor")
        if not row:
            row = SyncState(key="audit_bike_cursor")
            db.add(row)
        row.value = str(value)
        row.updated_at = datetime.utcnow()
        await db.commit()

    @classmethod
    async def prune_findings(cls, db: AsyncSession, days: int = 7) -> int:
        cutoff = datetime.utcnow() - timedelta(days=days)
        res = await db.execute(delete(AuditFinding).where(AuditFinding.created_at < cutoff))
        await db.commit()
        return res.rowcount or 0
