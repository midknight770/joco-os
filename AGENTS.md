# AGENTS.md — JOCO OS agent guide

> Canonical instructions for any coding agent working in this repo.
> **Read this first, then `docs/internal/HANDOFF.md` for current session state.**
> Companion docs: [`ARCHITECTURE.md`](ARCHITECTURE.md) ·
> [`docs/CODEBASE.md`](docs/CODEBASE.md) · [`docs/API.md`](docs/API.md) ·
> [`docs/OPERATIONS.md`](docs/OPERATIONS.md) · [`DECISIONS.md`](DECISIONS.md) ·
> [`ROADMAP.md`](ROADMAP.md) · [`SECURITY.md`](SECURITY.md)

## 0. What this project is

JOCO OS is an operational control tower for a shared e-bike fleet. It **mirrors
the legacy Jocofleet cloud (read-only)** into a local SQLite database, layers a
hardened operational model on top, and serves a React + MapLibre cockpit.

- Backend: FastAPI + async SQLAlchemy 2.x, Python 3.9 (`venv/`).
- Store: local SQLite `joco_fleet.db` (WAL, incremental auto-vacuum).
- Frontend: React 19 + Vite + MapLibre (`frontend/`).

## 1. Non-negotiable rules

1. **The legacy cloud is READ-ONLY.** Only `GET`. Never `PUT`/`POST`/`PATCH`/
   `DELETE` it. See [`SECURITY.md`](SECURITY.md) and the `legacy-db-readonly` skill.
2. **`app/services/writeback_adapter.py` is permanently dead code.** Never import,
   call, or expose it.
3. **Do not add reverse-sync / write-back / retry-to-legacy logic.**
4. **Local state is supreme.** Mechanic pins, admin locks, and supervisor
   overrides are authoritative; legacy sync must never overwrite them.
5. **No secrets in code.** Credentials come from `.env` (gitignored). Never commit
   `.env`, the database, or logs.
6. **Async SQLAlchemy only.** Do not introduce a sync DB session.
7. **No code comments** unless the user explicitly asks.

## 2. Run & verify

```bash
# backend
venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir app
# health
curl -s localhost:8000/healthz

# frontend
cd frontend && npm run dev
cd frontend && npm run lint      # oxlint, must be 0 errors
cd frontend && npm run build     # must succeed
```

Backend sanity before claiming done:

```bash
venv/bin/python -m py_compile app/main.py app/services/*.py
venv/bin/python -c "from app.main import app; print('IMPORT_OK')"
```

There are no unit tests. `tests/` holds destructive black-box harnesses — read
`docs/OPERATIONS.md` before running them.

## 3. Where things live

See [`docs/CODEBASE.md`](docs/CODEBASE.md) for a full map. Quick orientation:

| Area | File |
|------|------|
| App + all BFF endpoints | `app/main.py` |
| Settings / env | `app/config.py` |
| Models | `app/models.py` |
| Legacy → local sync | `app/services/legacy_syncer.py` |
| Rentability + station BFF | `app/services/reconciler.py` |
| Drift audit | `app/services/audit.py` |
| Dispatch optimizer | `app/services/optimizer.py` |
| Cockpit shell / KPI / drawers | `frontend/src/App.jsx` |
| Drawers | `frontend/src/components/*Drawer.jsx` |
| Shared map/geo helpers | `frontend/src/utils/geo.js` |

## 4. Data-flow rules you must respect

- One-way: `legacy → local → API → UI`.
- **Location source of truth:** `docked → dock coordinates; undocked → bike GPS`
  (implemented in `get_vehicles`). Undocked GPS is event-derived and trails live;
  the audit calls that **STALE**, not drift.
- **Rentability** is defined only in `reconciler.compute_is_available`.
- **Station attribution** is by `bikes.port_id → station_ports.id`, never the
  legacy `stationId` guess.
- **Branch scoping:** vehicles are NYC (branch 1); stations span cities and are
  filtered by `branch_id` (default 1).

## 5. Recipes

**Add a BFF endpoint** — add to `app/main.py` near related routes; return plain
dicts; use `Depends(get_db)`; keep it read-only relative to legacy.

**Add a sync job** — implement a `classmethod` on `LegacyFleetSyncer` using
`request_with_auth_retry` (GET only); wire it into `incremental_sync` or
`full_sync`; respect `LEGACY_SYNC_ENABLED`.

**Change a KPI** — compute from data already fetched where possible; avoid
duplicating the collect/low-battery/rentable definitions. If you need event
attribution, use `fleet_events`, not the vehicle payload.

**Add a drawer** — new `frontend/src/components/XDrawer.jsx` modelled on
`CollectsDrawer.jsx`; reuse `frontend/src/utils/geo.js`; render it in `App.jsx`
behind a boolean state.

**Change what a field means** — update `DECISIONS.md` (record the choice) and the
drift audit's field spec in `app/services/audit.py`.

## 6. Gotchas

- The legacy **bulk** endpoint (`/dashboard/vehicles`) lacks `position` and
  `iotBatteryPct`; only `/vehicles/{id}` and the event stream carry position.
- SQLite is **single-writer**; avoid running multiple syncers. Kill orphans:
  `lsof -t -iTCP:8000 | xargs -r kill -9`.
- `uvicorn --reload` sometimes misses changes — restart manually.
- The DB is gitignored and large; never commit it.
- `LEGACY_SYNC_ENABLED=false` disables the syncer entirely (useful for UI work).
