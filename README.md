<div align="center">

# JOCO OS

### The operational control tower for shared e-bike fleets

**Live fleet telemetry · station operations · drift-audited legacy mirror**

[![Status](https://img.shields.io/badge/status-active-2ea043?style=flat-square)](ROADMAP.md)
[![Python](https://img.shields.io/badge/python-3.9-3776AB?style=flat-square&logo=python&logoColor=white)](requirements.txt)
[![FastAPI](https://img.shields.io/badge/FastAPI-async-009688?style=flat-square&logo=fastapi&logoColor=white)](app/main.py)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](frontend)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)](app/database.py)
[![MapLibre](https://img.shields.io/badge/MapLibre-GL-295DAA?style=flat-square)](frontend/src/components/LiveFleetMap.jsx)
[![License](https://img.shields.io/badge/license-Proprietary-red?style=flat-square)](LICENSE)

<img src="docs/assets/joco-os-tour.gif" alt="JOCO OS product tour — live fleet map, station operations, Ops Intel analytics, and developer options" width="860">

</div>

---

**JOCO OS** is an operational control tower for a shared e-bike fleet. It mirrors
the legacy **Jocofleet** cloud — **read-only** — into a local database, layers a
hardened operational model on top, and serves a real-time cockpit to supervisors
and field associates.

> **The legacy cloud is a source of truth, never a target.** JOCO OS only ever
> issues `GET` requests to it. Every state change — mechanic pins, admin locks,
> supervisor overrides, maintenance — lives in the local database.

---

## Highlights

| | |
|---|---|
| 🛰️ **Live fleet map** | Every bike, docked or free-floating, on a MapLibre globe with SSE-driven updates. |
| 🚉 **Station operations** | Dock occupancy, per-port bike attribution, rentable reconciliation, and city/branch scoping (NYC · DC · Chicago · LA · Philly). |
| 🧮 **Rentable integrity** | One definition of rentability, plus a reconciliation of *rentable-per-telemetry* vs *confirmed-at-dock*. |
| 💸 **Fleet economics** | Outstanding customer debt with coverage, and subscription vs overage revenue, priced from the pass catalog and refined to exact post-tax money. |
| 🧭 **Drift audit** | Continuous, field-level comparison against the legacy source of truth — a measured match rate, not an assertion. |
| 🛠️ **Dispatch optimizer** | Capacitated pickup/dropoff route manifests for field teams. |
| 📴 **Offline CRDT reconciliation** | Field batches applied with last-write-wins when connectivity returns. |
| ⚙️ **Developer options** | Live, persisted controls for sync cadence, cache warming, retention, and maintenance — right in the cockpit. |

## Screenshots

| Live fleet map | Station operations |
|---|---|
| ![Live map](docs/assets/live-map.png) | ![Stations](docs/assets/stations.png) |

| Ops Intel — economics | Developer options |
|---|---|
| ![Ops Intel](docs/assets/ops-intel.png) | ![Developer options](docs/assets/dev-options.png) |

---

## Architecture

```
legacy Jocofleet cloud  (READ-ONLY)
        │  GET /stations · /dashboard/vehicles · /dashboard/rentals
        │      /vehicles/{id} · /vehicles/logs/paged
        ▼
  sync layer  (incremental watermark + hourly full reconciliation)
        ▼
  local SQLite  ──►  operational layer  (reconciler · spatial · optimizer · audit)
        ▼
  FastAPI BFF  ──►  React + MapLibre cockpit  (SSE live updates)
```

See **[ARCHITECTURE.md](ARCHITECTURE.md)** for the full design,
**[docs/API.md](docs/API.md)** for endpoints, **[docs/OPERATIONS.md](docs/OPERATIONS.md)**
for running, sync tuning, retention and maintenance, and **[DECISIONS.md](DECISIONS.md)**
for the reasoning behind each design choice.

## Tech stack

| Layer | Tech |
|-------|------|
| Backend | FastAPI · async SQLAlchemy 2.x · Pydantic v2 · Python 3.9 |
| Store | SQLite (WAL + incremental auto-vacuum) |
| Frontend | React 19 · Vite · MapLibre GL · Lucide · oxlint |
| Live updates | Server-Sent Events (SSE) |
| Map data | Esri World Street Map (keyless) · OpenStreetMap / OpenFreeMap |
| Quality | pytest · ruff · GitHub Actions CI · Dependabot |

---

## Quickstart

**Prerequisites:** Python 3.9+, Node 20+.

### Backend

```bash
python -m venv venv
venv/bin/pip install -r requirements.txt

cp .env.example .env          # add legacy read-only credentials + secrets
./joco.sh start               # uvicorn + watchdog (or run uvicorn directly)
```

Health check: `curl localhost:8000/healthz`

<details>
<summary>Run uvicorn directly instead</summary>

```bash
venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir app
```
</details>

### Frontend

```bash
cd frontend
npm install
npm run dev                   # http://localhost:5173
```

### Verify

```bash
venv/bin/python -c "from app.main import app; print('IMPORT_OK')"
venv/bin/pytest -q
cd frontend && npm run lint && npm run build
```

---

## Demo mode

Prefer to look around without legacy credentials? A small, anonymized snapshot
ships in `demo/` — the live bikes, stations, ports, customers, open rentals and
insights (with **customer names and emails replaced by fakes**), plus a
**synthesized recent history** so fleet economics, the activity stream, and
replay/trails all look alive. ~4.5 MB gzipped.

```bash
./joco.sh demo      # seeds demo/joco_demo.db and starts the backend with sync OFF
```

That serves the full cockpit on `http://localhost:8000` with **no credentials and
no network calls to legacy**.

Regenerate the snapshot from a live mirror any time:

```bash
venv/bin/python scripts/export_demo.py            # -> demo/joco_demo.db.gz
venv/bin/python scripts/seed_demo.py --force      # extract it standalone
```

---

## Configuration

Secrets have **no in-code defaults** — they must be provided via `.env` or the
environment. See [`.env.example`](.env.example) for the full list. Runtime knobs
(cadence, retention, cache warming) can also be changed live from the cockpit's
**Developer Options** panel.

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | SQLite URL, e.g. `sqlite+aiosqlite:///./joco_fleet.db` |
| `LEGACY_API_BASE` | Legacy API base (default `https://api.jocofleet.com/api`) |
| `LEGACY_API_USERNAME` / `LEGACY_API_PASSWORD` | Legacy **read-only** credentials |
| `LEGACY_SYNC_ENABLED` | Master on/off for the background syncer |
| `LEGACY_SYNC_INTERVAL_SECONDS` | Incremental sync cadence |
| `FULL_SYNC_INTERVAL_MINUTES` | Full reconciliation cadence |
| `EVENT_STREAM_*` | Event-stream page size / max pages / lookback |
| `FLEET_EVENT_RETENTION_DAYS`, `RENTAL_RETENTION_DAYS` | Retention windows |
| `JWT_SECRET_KEY`, `MASTER_API_KEY`, `FIELD_RELAY_API_KEY` | Auth (required when enforced) |

---

## Project layout

```
app/
  main.py                 # FastAPI app + BFF endpoints
  config.py               # settings
  models.py               # SQLAlchemy models
  database.py             # async engine, lightweight migrations
  security.py             # JWT / API-key auth
  routers/                # ops, rentals, stations, vehicles, fleet, audit, admin
  services/
    legacy_syncer.py      # legacy -> local sync + global event stream
    runtime_options.py    # live-tunable background-loop knobs
    reconciler.py         # rentability + station BFF
    audit.py              # drift audit engine
    optimizer.py          # dispatch CVRP
    spatial_engine.py     # geofence classification
    crdt_sync.py          # offline batch reconciliation
    parser.py             # field report parser
    writeback_adapter.py  # DISABLED dead code (never use)
frontend/                 # React + MapLibre cockpit
docs/                     # API · codebase · operations (+ internal notes)
demo/                     # anonymized demo snapshot (.db.gz)
tests/                    # pytest unit + integration
scripts/                  # operator tooling (CLI, demo export/seed, verify, vacuum)
AGENTS.md                 # agent rules (legacy read-only, etc.)
```

---

## Status & roadmap

JOCO OS is under active development. See **[ROADMAP.md](ROADMAP.md)** for what's
next and **[CHANGELOG.md](CHANGELOG.md)** for what's shipped.

## Guardrails

- **The legacy cloud is read-only.** Only `GET`.
  `app/services/writeback_adapter.py` is permanently disabled — never import or
  call it.
- **Local state is supreme.** Pins, locks, and supervisor edits are authoritative
  and are never overwritten by a legacy sync.
- Data flows one way: **legacy → local → API → UI**.

## Contributing

Contributions are welcome — see **[CONTRIBUTING.md](CONTRIBUTING.md)** and the
**[Code of Conduct](CODE_OF_CONDUCT.md)**. Please follow the pull-request
checklist and never include secrets or customer PII.


## Disclaimer & Research Notice

This project is an independent research prototype developed using deterministic, multi-model AI orchestration (Fireworks AI and Sarvam AI) to explore unifying multi-app fleet operations into a single PWA. 

- **Provided "AS-IS":** This software is provided for research and demonstration purposes only, without warranty of any kind, express or implied.
- **Audit Responsibility:** Anyone forking, reviewing, or executing this code is solely responsible for auditing the implementation, network calls, and security posture prior to use.
- **Vulnerability Reporting:** Responsible security disclosures are welcomed privately via [SECURITY.md](SECURITY.md).
## License

Proprietary — © 2026 JOCO. All rights reserved. See **[LICENSE](LICENSE)**.

<div align="center"><sub>JOCO OS — built for the people who keep the fleet moving.</sub></div>
