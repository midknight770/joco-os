# Codebase Map

Where everything lives and where to make a change.

## Backend (`app/`)

| File | Responsibility |
|------|----------------|
| `main.py` | FastAPI app, CORS, startup, **all BFF endpoints**, SSE `/stream`, admin endpoints |
| `config.py` | Pydantic settings. **No secret defaults** — auth keys must come from env |
| `database.py` | Async engine (SQLite busy timeout), `get_db`, `init_db` + lightweight column migrations |
| `models.py` | All ORM models (Bike, Station, StationPort, Rental, RentalTrack, FleetEvent, Customer, VehicleDamage, MaintenanceTicket, RawFieldLog, SyncState, AuditRun, AuditFinding) |
| `schemas.py` | Pydantic request/response models |
| `security.py` | JWT + API-key auth; fails loudly when `JWT_SECRET_KEY` is unset |
| `routers/parity.py` | `/fleet/parity-audit` ledger |
| `routers/station_logs.py` | `/stations/{id}/logs` timeline |

### Services (`app/services/`)

| File | Responsibility |
|------|----------------|
| `legacy_syncer.py` | **The heart.** Token manager, `request_with_auth_retry` (GET only), stations/vehicles/rentals/events sync, `incremental_sync`, `full_sync`, `sync_event_stream`, retention (`prune_*`), `normalize_port_id` |
| `reconciler.py` | `compute_is_available` (the only rentability definition), `reconcile_bike` (contradictions + causal invalidation), `build_station_bff_response` |
| `audit.py` | Drift audit engine: per-field legacy comparison, classification (MATCH/INTENTIONAL/STALE/DRIFT), rolling runs |
| `optimizer.py` | Capacitated dispatch routing (CVRP) |
| `spatial_engine.py` | Geofence classification (misplaced / proximity) |
| `crdt_sync.py` | Offline batch reconciliation (last-write-wins) |
| `parser.py` | Field report text parser (regex; no LLM) |
| `writeback_adapter.py` | **DISABLED dead code — never import or call** |

## Frontend (`frontend/src/`)

| File | Responsibility |
|------|----------------|
| `App.jsx` | Cockpit shell: KPI strip, tabs (map/stations/fleet/misplaced/repairs), data fetching, drawer orchestration |
| `components/LiveFleetMap.jsx` | MapLibre globe + station markers |
| `components/AssetTelemetryDrawer.jsx` | Bike detail; tabs telemetry/rentals/damages/activity; **✓ Verify** vs legacy |
| `components/CollectsDrawer.jsx` | Stolen/lost (`COLLECT`) triage |
| `components/LowBatteryDrawer.jsx` | <20% battery overview + hotspots |
| `components/UnconfirmedRentableDrawer.jsx` | Rentable not tied to an occupied dock |
| `components/AuditDrawer.jsx` | Drift audit findings |
| `components/DiscrepancyDrawer.jsx` | Contradictions / safety holds |
| `components/RouteModal.jsx` | Dispatch manifest |
| `utils/geo.js` | Shared helpers: `esriSnapshot`, `gmapsLink`, `googleStreetView`, `formatWhen`, `parseUtc` |

## Operator scripts (`scripts/`)

| File | Responsibility |
|------|----------------|
| `joco.py` | Canonical CLI: `sync full\|incremental`, `vacuum`, `audit`, `selfcheck`, `init-db` |
| `maintenance_vacuum.py` | One-time `VACUUM` + `auto_vacuum=INCREMENTAL` (run server-stopped) |
| `audit_db.py` | Read-only SQLite fleet/station audit report |
| `diagnostic.py`, `test_network_layer.py` | Environment / network diagnostics |
| `archive/` | Superseded one-off sync scripts (`sync_now`, `fix_and_sync`, `migrate_and_sync`, `refresh_and_sync`, `init_db`) kept for reference; use `joco.py sync` instead |

## Where to change X

- **An endpoint / response shape** → `app/main.py`.
- **How data is synced** → `app/services/legacy_syncer.py`.
- **What "rentable" means** → `reconciler.compute_is_available`.
- **What "docked vs undocked location" means** → `get_vehicles` in `app/main.py`.
- **Drift rules / audited fields** → `app/services/audit.py`.
- **A KPI card or drawer** → `frontend/src/App.jsx` + `frontend/src/components/`.
- **Map snapshot / links** → `frontend/src/utils/geo.js`.

## Database tables (high level)

- **Identity / config:** `bikes`, `stations`, `station_ports`, `customers`.
- **History:** `rentals`, `rental_tracks`, `fleet_events`, `vehicle_damages`.
- **Local ops:** `maintenance_tickets`, `raw_field_logs`.
- **System:** `sync_state` (watermarks/cursors), `audit_runs`, `audit_findings`.
