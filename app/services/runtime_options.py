# app/services/runtime_options.py
"""Runtime-tunable knobs for the background loops, editable from the cockpit's
Developer Options panel.

Values live in the ``sync_state`` table under a single JSON key so they survive
restarts. A module-level cache makes reads free for the hot loops (they call
``get_options()`` every iteration); writes refresh the cache.
"""
import json
import logging

from app.database import AsyncSessionLocal
from app.models import SyncState

logger = logging.getLogger("joco.options")

STATE_KEY = "runtime_options"


def _opt(default, kind, group, label, help_, choices=None, minimum=None, maximum=None):
    return {
        "default": default,
        "type": kind,
        "group": group,
        "label": label,
        "help": help_,
        "choices": choices,
        "min": minimum,
        "max": maximum,
    }


SCHEMA = {
    "warm_cache_seconds": _opt(
        30, "int", "Performance",
        "Cache warmer interval",
        "How often the heavy BFF caches are pre-computed. 0 disables warming entirely.",
        choices=[0, 6, 15, 30],
    ),
    "warm_cache_only_with_clients": _opt(
        True, "bool", "Performance",
        "Warm only when a client is connected",
        "Skip cache warming when no cockpit tab is attached.",
    ),
    "sync_interval_seconds": _opt(
        30, "int", "Sync cadence",
        "Incremental sync interval",
        "Seconds between legacy incremental sync passes.",
        choices=[10, 15, 30, 60],
    ),
    "event_stream_max_pages": _opt(
        8, "int", "Sync cadence",
        "Event-stream page cap",
        "Max pages (x500 events) fetched per event-stream pass.",
        minimum=1, maximum=40,
    ),
    "pass_price_sync_per_cycle": _opt(
        0, "int", "Sync cadence",
        "Pass-price refinement per cycle",
        "Exact post-tax purchases refined per sync pass. 0 disables the sweep.",
        choices=[0, 5, 10, 25],
    ),
    "full_sync_interval_minutes": _opt(
        60, "int", "Maintenance",
        "Full reconciliation interval",
        "Minutes between full reconciliation sweeps (prunes + audit).",
        choices=[30, 60, 120, 240],
    ),
    "stations_sync_every_cycles": _opt(
        6, "int", "Sync cadence",
        "Station sweep every N cycles",
        "Stations/ports are re-upserted only every Nth incremental pass (1 = every cycle).",
        choices=[1, 3, 6, 12],
    ),
    "verbose_sync_logs": _opt(
        False, "bool", "Logging",
        "Verbose sync logs",
        "Log every routine sync pass. Off keeps only warnings/errors (much less log IO).",
    ),
    "fleet_event_retention_days": _opt(
        7, "int", "Retention",
        "Event retention (days)",
        "Fleet events older than this are pruned. Shorter = smaller DB, cheaper queries.",
        choices=[3, 7, 14, 30],
    ),
    "rental_retention_days": _opt(
        90, "int", "Retention",
        "Rental retention (days)",
        "Finished rentals older than this are pruned. ACTIVE rentals are never touched.",
        choices=[30, 60, 90],
    ),
    "rental_track_retention_days": _opt(
        14, "int", "Retention",
        "Track retention (days)",
        "GPS track points older than this are pruned.",
        choices=[7, 14, 30],
    ),
}


def defaults():
    return {k: v["default"] for k, v in SCHEMA.items()}


_current = defaults()


def get_options():
    return _current


def _coerce(spec, value):
    kind = spec["type"]
    if kind == "bool":
        if isinstance(value, str):
            return value.strip().lower() in {"1", "true", "yes", "on"}
        return bool(value)
    try:
        num = int(value)
    except (TypeError, ValueError):
        raise ValueError("expected a number")
    choices = spec.get("choices")
    if choices is not None and num not in choices:
        raise ValueError(f"must be one of {choices}")
    if spec.get("min") is not None and num < spec["min"]:
        raise ValueError(f"must be >= {spec['min']}")
    if spec.get("max") is not None and num > spec["max"]:
        raise ValueError(f"must be <= {spec['max']}")
    return num


async def load(db=None):
    """Load persisted overrides into the process cache. Safe to call at startup."""
    global _current
    if db is None:
        async with AsyncSessionLocal() as session:
            return await load(session)
    row = await db.get(SyncState, STATE_KEY)
    stored = {}
    if row and row.value:
        try:
            parsed = json.loads(row.value)
            if isinstance(parsed, dict):
                stored = parsed
        except Exception:
            logger.warning("runtime_options: stored value is not valid JSON; using defaults")
    merged = defaults()
    for key, value in stored.items():
        if key in SCHEMA:
            try:
                merged[key] = _coerce(SCHEMA[key], value)
            except ValueError:
                pass
    _current = merged
    return merged


async def update(db, patch: dict):
    """Validate + persist a partial update. Raises ValueError on a bad key/value."""
    global _current
    if not isinstance(patch, dict) or not patch:
        raise ValueError("empty patch")
    clean = {}
    for key, value in patch.items():
        if key not in SCHEMA:
            raise ValueError(f"unknown option: {key}")
        clean[key] = _coerce(SCHEMA[key], value)
    merged = dict(_current)
    merged.update(clean)
    await _persist(db, merged)
    _current = merged
    return merged


async def reset(db, keys=None):
    global _current
    merged = dict(_current)
    if keys:
        for key in keys:
            if key in SCHEMA:
                merged[key] = SCHEMA[key]["default"]
    else:
        merged = defaults()
    await _persist(db, merged)
    _current = merged
    return merged


async def _persist(db, values):
    row = await db.get(SyncState, STATE_KEY)
    if not row:
        row = SyncState(key=STATE_KEY)
        db.add(row)
    row.value = json.dumps(values)
    await db.commit()


def describe():
    return {"schema": SCHEMA, "values": dict(_current), "defaults": defaults()}
