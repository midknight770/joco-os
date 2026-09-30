# JOCO OS — Enterprise Fleet Core

An operational control tower for a shared e-bike fleet. JOCO OS mirrors the
legacy **Jocofleet** cloud (read-only) into a local SQLite database, layers a
hardened operational model on top of it, and serves a real-time cockpit to
supervisors and field associates.

> **The legacy cloud is a read-only data source.** JOCO OS never writes to it.
> Every state change (mechanic pins, admin locks, supervisor overrides,
> maintenance) lives in the local database only.

---

## What it does

- **Live fleet map** — every bike, docked or free-floating, on a MapLibre globe.
- **Station operations** — dock occupancy, per-port bike attribution, rentable
  reconciliation, and **city/branch scoping** (NYC vs DC, Chicago, LA, Philly).
- **Rentable integrity** — a single definition of rentability, plus a
  reconciliation of "rentable per telemetry" vs "confirmed at an occupied dock".
- **Collects** — bikes support flags as stolen/lost (legacy `COLLECT`), with
  location, keyless map snapshot, and one-tap Google Maps / Street View.
- **Low-battery overview** — bikes under 20%, split into *confirmed low* and
  *no reading / offline*, with per-station hotspots.
- **Drift audit** — continuous, field-level comparison of JOCO OS against the
  legacy source of truth (measured match rate, not an assertion).
- **Dispatch optimizer** — capacitated pickup/dropoff route manifests.
- **Offline CRDT reconciliation** — field batches applied with last-write-wins.
- **Parity ledger** — accounts for every intentional divergence.

---

## Architecture at a glance

```
legacy Jocofleet cloud (READ-ONLY)
        │  GET /stations, /dashboard/vehicles, /dashboard/rentals,
        │      /vehicles/{id}, /vehicles/logs/paged
        ▼
  sync layer (incremental watermark + hourly full reconciliation)
        ▼
  local SQLite  ──►  operational layer (reconciler, spatial, optimizer, audit)
        ▼
  FastAPI BFF  ──►  React / MapLibre cockpit (SSE live updates)
```

See **[ARCHITECTURE.md](ARCHITECTURE.md)** for the full design, **[docs/API.md](docs/API.md)**
for endpoints, and **[docs/OPERATIONS.md](docs/OPERATIONS.md)** for running, sync
tuning, retention, and maintenance.

---

## Tech stack

| Layer | Tech |
|-------|------|
| Backend | FastAPI, async SQLAlchemy 2.x, Pydantic v2 |
| Store | SQLite (WAL + incremental auto-vacuum) |
| Frontend | React 19, Vite, MapLibre GL, oxlint |
| External map data | Esri World Street Map (keyless), OpenStreetMap/OpenFreeMap |

---

## Quickstart

### Backend

```bash
python -m venv venv
venv/bin/pip install -r requirements.txt

cp .env.example .env        # fill in legacy credentials + secrets
venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir app
```

Health check: `GET http://localhost:8000/healthz`

### Frontend

```bash
cd frontend
npm install
npm run dev
```

---

## Environment variables

Secrets have **no in-code defaults** — they must be provided via `.env` or the
environment.

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | SQLite URL, e.g. `sqlite+aiosqlite:///./joco_fleet.db` |
| `LEGACY_API_BASE` | Legacy API base (default `https://api.jocofleet.com/api`) |
| `LEGACY_API_USERNAME` / `LEGACY_API_PASSWORD` | Legacy read-only credentials |
| `LEGACY_SYNC_ENABLED` | Master on/off for the background syncer |
| `LEGACY_SYNC_INTERVAL_SECONDS` | Incremental sync cadence |
| `FULL_SYNC_INTERVAL_MINUTES` | Full reconciliation cadence |
| `EVENT_STREAM_*` | Global event-stream page size / max pages / lookback |
| `FLEET_EVENT_RETENTION_DAYS` | Retention window for `fleet_events` |
| `RENTAL_RETENTION_DAYS` | Retention window for finished rentals |
| `JWT_SECRET_KEY`, `MASTER_API_KEY`, `FIELD_RELAY_API_KEY` | Auth (required when auth is enforced) |

---

## Project layout

```
app/
  main.py                 # FastAPI app + BFF endpoints
  config.py               # settings
  models.py               # SQLAlchemy models
  database.py             # async engine, lightweight migrations
  security.py             # JWT / API-key auth
  routers/                # parity audit, station logs
  services/
    legacy_syncer.py      # legacy -> local sync + global event stream
    reconciler.py         # rentability + station BFF, causal invalidation
    audit.py              # drift audit engine
    optimizer.py          # dispatch CVRP
    spatial_engine.py     # geofence classification
    crdt_sync.py          # offline batch reconciliation
    parser.py             # field report parser
    writeback_adapter.py  # DISABLED dead code (never use)
frontend/                 # React + MapLibre cockpit
tests/                    # pytest unit + integration (safe testpaths)
scripts/                  # operator tooling (joco.py CLI, diagnostics, vacuum)
HANDOFF.md                # session handoff / engineering log
AGENTS.md                 # agent rules (legacy read-only, etc.)
```

---

## Guardrails

- **Legacy is read-only.** Only `GET`. `app/services/writeback_adapter.py` is
  permanently disabled — do not import or call it.
- Local overrides (pins, locks, supervisor edits) must never be overwritten by
  legacy sync.
- Data flow is one-way: legacy → local.
