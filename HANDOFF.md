# JOCO OS — Session Handoff

> Purpose: let a fresh agent/session resume with **zero context drift**.
> Repo: `/Users/risheet/joco-backend`
> Last updated: 2026-09-12
> Status: rental-freshness changes implemented, **not yet tested by the user**.

---

## 0. Read this first

This file captures the whole working session:
1. The legacy read-only invariant (never break it).
2. The provider rate-limit incident and its root cause.
3. A full codebase review (good / bad / enterprise gaps).
4. The rental "not real-time" diagnosis.
5. Exactly what was changed in code (and what still needs testing).
6. Prioritized tech-debt backlog and next work.

A new agent should read this, then continue from section 6 (verify) or section 8 (next work).

---

## 1. Non-negotiable ground rules

### 1.1 The legacy DB is READ-ONLY
`https://api.jocofleet.com` (legacy cloud / legacy DB) is a **read-only data source**.

- **Only** `GET` requests. Never `PUT` / `POST` / `PATCH` / `DELETE` that change remote state.
- `app/services/writeback_adapter.py` (`ReverseWriteBackAdapter`) is **permanently dead code**. Never import, call, or expose it.
- Never add reverse-sync / push-status / write-back jobs targeting legacy.
- Never "fix" a sync mismatch by writing to legacy. Corrections live in **local SQLite** only.
- Data flow is strictly one-way: **legacy → local**.
- If a task appears to need a legacy write: **STOP and ask the user.**

### 1.2 Local state is supreme
- All mutations (mechanic pins, admin locks, supervisor overrides, maintenance tickets, status changes) go to the **local SQLite DB** (`joco_fleet.db`).
- Local overrides must never be overwritten by legacy sync.

### 1.3 Backend conventions
- FastAPI + async SQLAlchemy. Never introduce a sync DB session.
- `DATABASE_URL` points at `sqlite+aiosqlite:///./joco_fleet.db`.
- The PostGIS `docker-compose.yml` is currently **unused**.

---

## 2. What JOCO OS is

An operational control tower / dispatch cockpit over legacy telemetry:

- Pulls fleet data from legacy (read-only) into local SQLite.
- Adds a **local ground-truth layer** (mechanic pins, admin locks, contradictions, causal invalidation).
- Serves a BFF API to a React/MapLibre frontend.
- Adds dispatch optimization, spatial classification, offline CRDT reconciliation, parity audit.

Core services:
- `app/services/legacy_syncer.py` — legacy → local sync (the heart of the system).
- `app/services/reconciler.py` — the **only** place rentability is decided (`compute_is_available`).
- `app/services/optimizer.py` — CVRP dispatch manifest.
- `app/services/spatial_engine.py` — misplaced/proximity classification.
- `app/services/crdt_sync.py` — offline batch reconciliation.
- `app/services/parser.py` — Slack field-report parser (regex based, no LLM).
- `app/services/writeback_adapter.py` — **DEAD CODE, do not use.**

---

## 3. Runtime / environment

- Python venv: `venv/` (Python 3.9). Use `venv/bin/python`.
- Backend entry: `app.main:app` (FastAPI).
- Frontend: `frontend/` (Vite + React 19 + MapLibre). `npm run dev`, `npm run lint` (oxlint).
- DB: local `joco_fleet.db` (~527 MB, WAL mode). **Committed to repo — should be gitignored.**
- Env file `.env` contains: `DATABASE_URL`, `HUMAN_AUDIT_TTL_HOURS`, `LEGACY_SYNC_ENABLED`,
  `LEGACY_SYNC_INTERVAL_SECONDS`, `LEGACY_API_USERNAME`, `LEGACY_API_PASSWORD`.
  Do not print secret values.

### Commands
```bash
# backend (from repo root)
venv/bin/uvicorn app.main:app --reload

# backend import sanity
venv/bin/python -c "from app.main import app; print('IMPORT_OK')"

# frontend
cd frontend && npm run dev
cd frontend && npm run lint
```

---

## 4. Findings from this session

### 4.1 Provider rate-limit incident (NOT a JOCO OS bug)

Symptom the user saw:
```
Your account org-66e4...<ak-...> request reached organization max RPM: 3,
please try again after 1 seconds
```

Root cause:
- opencode was running provider `moonshotai`, model `kimi-k2.7-code-highspeed`.
- The Moonshot/Kimi **organization** has a hard cap of **3 requests/minute, concurrency 1**.
- opencode makes multiple calls per turn (build model + title/summarizer + retries), so it can never stay under 3 RPM.
- Logs: `~/.local/share/opencode/log/opencode.log` shows ~10 retries in 60s, each 429.
- Session then fell back to `deepseek/deepseek-v4-flash` (working).

Moonshot tier table (from `platform.kimi.ai/docs/pricing/limits`):

| Tier | Cumulative recharge | Concurrency | RPM |
|------|--------------------|-------------|-----|
| Tier0 | $1 | 1 | 3 |
| Tier1 | $10 | 15 | 100 |
| Tier2 | $20 | 40 | 100 |

Key trap: at $5 cumulative recharge you get a **$5 voucher**, but
**"Vouchers do not count towards the cumulative recharge total."**
User's account: Total Recharge **$5**, Voucher **$5**, Available Balance **$10** → still **Tier0**.
To reach Tier1 they need **$10 cumulative paid** (i.e. another $5 cash).

Other provider notes from logs:
- `deepseek/deepseek-v4-pro` → "Insufficient Balance".
- `google/gemini-3.8-flash` → "Requests ending with a model turn are not supported."
- `deepseek/deepseek-v4-flash` → working (current).

Also: `opencode.json` default model is `google/gemini-3.6-flash`, which is **broken**.
Consider changing the default to a working model.

### 4.2 Codebase review — what works

1. **Data-flow model is correct**: legacy read-only, local DB supreme, human/mechanic overrides pinned.
2. **Single source of truth for rentability**: `reconciler.compute_is_available`.
3. **Causal invalidation**: `reconcile_bike` breaks a mechanic pin when a trip ends after a repair and legacy says the bike is broken again.
4. **Async SQLAlchemy** everywhere.
5. **Idempotency**: Slack ingress dedups on `client_msg_id`; offline CRDT dedups on `event_id`.
6. **Service separation** is sensible.
7. **Frontend is functional and live** via SSE `/api/v1/stream`.
8. **Parity audit** (`/api/v1/fleet/parity-audit`) is a clever accountability ledger.

### 4.3 Codebase review — what is broken / risky

1. **SQLite as production DB.** Single writer, no backups/replication; 527 MB DB committed.
2. **No real migrations.** Four schema sources drift:
   - `app/models.py` (real)
   - `init_db.py` (stale, different)
   - `app/database.py::_apply_lightweight_migrations` (manual ALTER)
   - `migrate_and_sync.py` (manual PRAGMA migration)
3. **Security is fake.**
   - Hardcoded default secrets in `app/config.py` (`JWT_SECRET_KEY`, `MASTER_API_KEY`, `FIELD_RELAY_API_KEY`).
   - `security.get_current_user` returns `dev_admin`/admin when `REQUIRE_AUTH_IN_DEV` is False (default).
   - CORS `allow_origins=["*"]` with `allow_credentials=True`.
   - `/api/v1/auth/token` lets caller choose `role`.
   - `require_role` exists but is never used.
   - No rate limiting / request-size limits.
4. **God files.** `app/main.py` ~875 lines; `frontend/src/App.jsx` ~1500+ lines of inline styles.
5. **Duplicated sync logic** in 5 places: `legacy_syncer.py`, `migrate_and_sync.py`,
   `refresh_and_sync.py`, `sync_now.py`, `main.py::get_vehicle_detail`.
6. **No real tests.** `tests/chaos_test.py` and `tests/stress_test.py` are destructive black-box load scripts against localhost, not unit tests.
7. **Magic strings/numbers** everywhere (state codes, 20% battery, depot geofences, station IDs, capacity map).
8. **No observability.** Emoji logs only; no structured logs/metrics/tracing/alerting.
9. **Frontend issues**: hardcoded `http://localhost:8000`, no auth headers, `mapbox-gl` installed but `maplibre-gl` used, fabricates NYC coords for bikes with no GPS, Tailwind installed but inline styles dominate.
10. **Dead code / hygiene**: `writeback_adapter.py` (intentionally dead), unused `LLM_*` config, committed `joco_fleet.db`, `.DS_Store`, `repomix-output.xml`, broken `opencode.json` model.

### 4.4 Rental freshness diagnosis (why JOCO OS felt less "real-time")

Legacy dashboard showed Sep 11 rentals for bike DITERD; JOCO OS only showed Sep 10.

Causes:
1. `AssetTelemetryDrawer.jsx` fetched `/vehicles/{id}/rentals` **without `refresh=true`**, so it served stale local rows.
2. Background `sync_rentals_delta` ran only every other cycle and was capped at **`max_pages=3`** (~300 rows) — easy to miss recent rentals.
3. `sync_vehicle_rentals` (per-bike backfill) was **never called automatically** by the autonomous loop.
4. Even when synced, UI fell back to `Station #21388` when address fields were null.
5. SSE refetch also omitted `refresh=true`, so it kept re-reading stale local data.

---

## 5. Changes implemented this session

> **All changes are read-only from legacy → local SQLite → frontend. No writeback.**
> These are implemented and pass import/lint checks but **have NOT been runtime-tested yet.**

### 5.1 `app/services/legacy_syncer.py`

- **`run_autonomous_loop`**
  - `sync_rentals_delta` now runs **every cycle** (was every 2nd).
  - Added `sync_active_rentals` call every cycle.
  - Passes `broadcast_callback` into rental sync methods.
- **New `sync_active_rentals(db, max_bikes=30, broadcast_callback=None)`**
  - Finds up to 30 bikes with `is_in_rental=True` (newest `updated_at` first).
  - Calls `sync_vehicle_rentals(..., max_pages=5, page_size=50, resume=True)` for each.
  - Broadcasts one aggregated `RENTALS_SYNCED` event.
- **`sync_rentals_delta(db, broadcast_callback=None)`**
  - `max_pages` raised **3 → 30**.
  - Broadcasts `RENTALS_SYNCED` when rows were synced.
- **`sync_rentals_backfill(..., broadcast_callback=None)`**
  - Broadcasts `RENTALS_SYNCED`.
- **`sync_vehicle_rentals(..., max_pages=10 (was 2), broadcast_callback=None)`**
  - Deeper default history; broadcasts `RENTALS_SYNCED` with `bike_id`.
- **`_upsert_one_rental`**
  - If `start_station_address` / `end_station_address` missing, enrich from local `Station` table.

### 5.2 `app/main.py`

- `GET /api/v1/vehicles/{bike_id}/rentals`
  - `refresh` default **False → True** (on-demand read-through cache).
  - Initial refresh `max_pages` **1 → 10**.
  - Recursive backfill `max_pages` **2 → 5**.
  - Passes `broadcast_callback=broadcast_event`.

### 5.3 `frontend/src/components/AssetTelemetryDrawer.jsx`

- Rentals tab initial load: `?refresh=true`.
- SSE refetch: `?refresh=false` (avoid redundant legacy calls).
- Load-more pagination: `?refresh=false`.
- Rental cards now show **customer email** and **pass name / pass type** (in addition to existing date, ID, status, late fee, addresses, duration, distance, overage).

### 5.4 Verification run

- `venv/bin/python -m py_compile app/services/legacy_syncer.py app/main.py` → OK
- `venv/bin/python -c "from app.main import app"` → `IMPORT_OK`
- `cd frontend && npm run lint` → 0 errors, 19 pre-existing warnings (none introduced).

---

## 6. How to verify (user's test plan)

1. Restart backend (`venv/bin/uvicorn app.main:app --reload`) and frontend (`cd frontend && npm run dev`).
2. Open a bike with recent rentals (e.g. **DITERD**, id 1536) → **Rentals** tab.
3. Network tab should show:
   `GET /api/v1/vehicles/1536/rentals?limit=50&offset=0&refresh=true` → 200.
4. Compare with legacy dashboard: same Sep 11 (and newer) rentals should now appear.
5. Addresses should render (e.g. `34-16 41st St, Astoria, NY 11101`) instead of `Station #21388`.
6. Cards should show customer email and pass name/type.
7. Backend logs should show:
   - `✅ Rental sync: N rows (done=...)`
   - `✅ Active rental sync: N rows for M bikes`
   - `✅ Vehicle 1536 rentals: N rows (done=...)`
8. Scroll rentals → load-more uses `refresh=false`.
9. Start a live rental (if possible), wait ~30s, reopen the bike → new rental should appear.
10. Watch for legacy 429s / token refresh loops.

Expected result: rentals feel live, dense, and match legacy. First open may be slower (fresh backfill).

### Tuning knobs if legacy rate-limits appear
- `legacy_syncer.sync_rentals_delta` → lower `max_pages` (currently 30).
- `legacy_syncer.sync_active_rentals` → lower `max_bikes` (currently 30) or `max_pages` (currently 5).
- `main.get_vehicle_rentals` → lower `max_pages` (10 / 5).

---

## 7. Prioritized backlog (tech debt → enterprise)

### Priority 1 — safety & data
1. Move SQLite → PostgreSQL (use existing `docker-compose.yml` / PostGIS) with `asyncpg`.
2. Alembic migrations; delete/absorb `init_db.py`, `_apply_lightweight_migrations`, `migrate_and_sync.py`.
3. Remove dev auth bypass; enforce auth on every route; use `require_role`.
4. Secrets only from env; no defaults in `config.py`; fail fast if missing.
5. `.gitignore`: `joco_fleet.db*`, `.env`, `.DS_Store`, `repomix-output.xml`, `venv/`, `node_modules/`.
6. One canonical syncer; make standalone scripts thin wrappers.

### Priority 2 — engineering quality
7. Split `main.py` into routers; split `App.jsx` into components; use Tailwind instead of inline styles.
8. Centralize enums/config (bike states, dock status, thresholds, vehicle capacity).
9. Real tests: pytest + async fixtures; unit-test reconciler/parser/optimizer/spatial; Testcontainers for integration.
10. Pagination + rate limiting on list endpoints (`/api/v1/vehicles` currently returns whole fleet).
11. Structured logging + metrics + health checks that hit DB and legacy.

### Priority 3 — operations
12. Background jobs via Celery/ARQ/RQ instead of `while True` in startup; dead-letter failed syncs.
13. CI/CD: ruff + black + mypy/pyright + tests on PR.
14. Frontend: env-driven API base, auth headers, React Query/SWR, error boundaries.
15. Backup/DR for the database.

### Rental real-time follow-ups (still open)
- True push model requires legacy webhooks (not available AFAIK). Current approach is aggressive pull.
- Consider per-bike cursor reset semantics: `refresh=true` uses `resume=False` (fresh newest pages) but does not reset the saved resume cursor used by active sync. Verify this behaves well under load.
- Consider enriching rental customer data (phone) if legacy exposes it.

---

## 8. File map (most relevant)

| Path | Role |
|------|------|
| `AGENTS.md` | project agent rules (read-only legacy etc.) |
| `.opencode/skills/legacy-db-readonly/SKILL.md` | legacy read-only skill |
| `app/main.py` | FastAPI routes (god file) |
| `app/models.py` | SQLAlchemy models (real schema) |
| `app/database.py` | async engine, session, lightweight migrations |
| `app/config.py` | settings (hardcoded secret defaults — fix) |
| `app/security.py` | JWT/API-key auth (dev bypass — fix) |
| `app/services/legacy_syncer.py` | legacy → local sync (**modified**) |
| `app/services/reconciler.py` | rentability single source of truth |
| `app/services/optimizer.py` | dispatch CVRP |
| `app/services/spatial_engine.py` | geofence classification |
| `app/services/crdt_sync.py` | offline batch reconciliation |
| `app/services/writeback_adapter.py` | **DEAD CODE — never use** |
| `frontend/src/App.jsx` | main UI (god file) |
| `frontend/src/components/AssetTelemetryDrawer.jsx` | bike drawer (**modified**) |
| `frontend/src/components/LiveFleetMap.jsx` | MapLibre map |
| `tests/chaos_test.py`, `tests/stress_test.py` | destructive load scripts (not unit tests) |
| `opencode.json` | opencode config (model currently broken) |
| `HANDOFF.md` | this file |

---

## 9. Do-not-break checklist for the next agent

- [ ] No mutating HTTP verb to `api.jocofleet.com`.
- [ ] Never import/call `writeback_adapter.py`.
- [ ] No reverse-sync / push-status / retry-queue targeting legacy.
- [ ] Local overrides (pins, admin locks, supervisor overrides) never overwritten by legacy.
- [ ] Keep async SQLAlchemy (no sync session).
- [ ] `compute_is_available` remains the only rentability definition.
- [ ] Ask before doing anything that appears to require a legacy write.

---

## 10. Session update — 2026-09-14: station pagination + server hang

### 10.1 Bug: only 30 of 75 stations were synced

Symptom: KPI showed `Hardware Docks 484/747` while `Rentable Units 807` — impossible
(rentable bikes must be docked). Looked like a frontend bug; it was a backend sync bug.

Root cause:
- Legacy `GET /stations` is **paginated**: `total=75`, `count=30`, `pageNumber`, `nextPage`.
- The page parameter is **`index`** (0-based). `page` / `pageNumber` / `size` are ignored.
- `sync_stations` only fetched page 0 → **30 stations**, missing 45.
- Result: 368 docked bikes referenced `station_id`s not present locally, so occupied
  docks were massively undercounted.

Fix (`app/services/legacy_syncer.py::sync_stations`):
- Loop pages using `params={"index": index}`, advance via `body["nextPage"]`, stop when `None`.
- Verified: `✅ Synced 75 stations (1692 ports) over 3 page(s)`.

After fix: `stations=75, total_docks=1692, occupied=1190 (~70%)`, and 0 docked bikes
with a missing station. The frontend number was faithful to the data; the data was incomplete.

### 10.2 Server hang: `fleet_events` had 390k rows and ZERO indexes

Symptom: server listening but `/healthz` timed out; `sample <pid>` showed the aiosqlite
thread stuck in `sqlite3_step` doing a long B-tree/page scan.

Root cause:
- `fleet_events` had **390,227 rows and no indexes**.
- `sync_all_rental_histories` loops over **all 2,055 bikes** and, for each event,
  runs a dedup query on `fleet_events` by `entity_id` + `source_timestamp` + `event_type`.
- Without indexes that is hundreds of thousands of full-table scans per cycle → hang.

Fixes:
- Created indexes on `fleet_events`: `entity_id`, `event_type`, `source_timestamp`,
  `created_at`, and composite `(entity_id, source_timestamp, event_type)`.
- Declared them in `app/models.py::FleetEvent` (with `Index` import) for fresh DBs.
- `app/database.py`: added SQLite `connect_args={"timeout": 30}` (busy timeout) to stop
  `database is locked` errors when the server and scripts write concurrently.

### 10.3 Files changed in this update

- `app/services/legacy_syncer.py` — paginated `sync_stations`.
- `app/models.py` — `FleetEvent` indexes + composite index.
- `app/database.py` — SQLite busy timeout.
- `uvicorn.log` — server stdout/stderr now redirected here (created at restart).

### 10.4 Open follow-up (important)

`sync_all_rental_histories` runs every 5 cycles (~150s) across **all 2,055 bikes**,
sequentially hitting legacy `/vehicles/logs/paged` for each. Even with indexes this is
~2,055 API calls per run and will never finish before the next run (backlog). It only
populates the Activity tab (`fleet_events`), not the `rentals` table (which is handled by
`sync_rentals_delta` + `sync_active_rentals`). Recommend scoping it to recently-active
bikes and/or lowering frequency. Not yet changed.

### 10.5 Restart note

`uvicorn --reload` did **not** pick up edits to `app/services/legacy_syncer.py` during
this session (worker PID unchanged). If changes don't take effect, restart the server
manually. The server is currently run as:
`nohup venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir app > uvicorn.log 2>&1 &`

---

## 11. Session update — 2026-09-14: rentable KPI accuracy + frontend KPI fixes

### 11.1 Frontend KPI bugs fixed (`frontend/src/App.jsx`)
- **Dead Batteries** was reading `parityAudit.ledger.corrected_dead_batteries_sub20`
  (a narrow parity concept that is legitimately `0`) via `??`, so the `0` won and the
  KPI always showed 0 Units. Now counts directly: `vehicles.filter(v => (v.battery_pct||0) < 20)`
  → ~400+, not 0.
- **Mechanic Pins** had the same `??` bug; now counts `is_locally_pinned` directly.
- **Functional chip** was showing `totalRentable`; now shows a real `functionalCount`.
- Added a "Rentable Units" sub-line from the new summary endpoint.

### 11.2 Rentable → dock attribution (backend, display-only)
Root problem: legacy `/stations` returns `bikeId: null` for **every** port (verified
directly against the legacy API), and legacy vehicles carry a `portId` that often
disagrees with their own `stationId`. So there is no port→bike link; only bike→port.

Fixes in `app/main.py`:
- New `_build_bike_index(stations, all_bikes)`: attributes a bike to a station **only**
  via `bikes.port_id → station_ports.id`, and only when that port is `OCCUPIED`. This
  replaces the old pool-popping guess and guarantees `rentable ≤ occupied`.
- `_build_station_payload` now matches each port's bike by `port_id` and no longer
  overrides `effective_rentable_count`.
- `build_station_bff_response` (`app/services/reconciler.py`) dropped the
  `effective = occupied_ports` fallback that inflated stations with no linked bikes.

Verified: `INV1 rentable<=occupied` and `INV2 occupied<=total` violations = **0**.

### 11.3 `port_id` normalization
- Added `normalize_port_id()` in `app/services/legacy_syncer.py` (strip whitespace/control
  chars, uppercase, `None` if empty). Used when ingesting `vehicleLatestState.portId`
  and in `get_vehicle_detail`.
- One-time backfill normalized 2 corrupted values (a lowercase id and a control-char id).
  `port_not_in_inventory` dropped to 0.

### 11.4 New endpoint: `GET /api/v1/fleet/rentable-summary`
Returns:
```json
{
  "rentable": 756,
  "confirmed_at_occupied_dock": 627,
  "not_confirmed": 129,
  "breakdown": {
    "linked_to_vacant_port": 112,
    "no_port_id": 17,
    "port_not_in_inventory": 0
  }
}
```
Definition: a rentable bike is **confirmed** iff `bikes.port_id` points at a
`station_ports` row whose `state = 'OCCUPIED'`. "Not confirmed" is a data-integrity
signal, **not** a claim that the bike is broken — the vast majority are "bike says
DOCKED, dock says VACANT" feed disagreements that originate in legacy.

### 11.5 Files changed this update
- `frontend/src/App.jsx` — KPI fixes + summary sub-line.
- `app/main.py` — `_build_bike_index`, station payload/endpoints, rentable-summary endpoint.
- `app/services/reconciler.py` — `build_station_bff_response` fallback removed.
- `app/services/legacy_syncer.py` — `normalize_port_id` + use it.

### 11.6 Open item
The ~129 "not confirmed" bikes are a legacy data-quality signal. We can surface them in
the parity/audit UI or a dedicated list, but we cannot fix the underlying legacy data
(read-only).

---

## 12. Session update — 2026-09-14: branch/city scoping

### 12.1 Discovery: the station feed is nationwide, the vehicle feed is NYC-only
- Vehicle sync uses `branchId=1` (New York) → 2,055 bikes.
- Station sync fetched **all branches**. Legacy `/stations` **ignores the `branchId` param**
  but each station carries a full `branch` object (`id`, `name`, `city`, `state`).
- Branch breakdown: NYC 64 stations/1331 docks/897 occupied; Washington DC 4/112/80;
  Chicago 3/105/76; Los Angeles 2/71/57; Philadelphia 2/73/44.
- This scope mismatch was the main reason "occupied docks with no bike" was ~486:
  ~255 of those docks are in cities with no synced vehicles.

### 12.2 Backend changes
- `Station` model: added `branch_id` (indexed) and `branch_name`.
- `app/database.py`: lightweight migration adds both columns.
- `legacy_syncer.process_legacy_stations_batch`: stores `branchId` + `branch.name`.
- `GET /api/v1/stations`: new `branch_id` (default `1`) and `all_branches` (default false)
  params. Default now returns **NYC only**.
- New `GET /api/v1/branches`: per-branch `stations`, `total_docks`, `occupied_docks`,
  `vacant_docks`.
- `_build_station_payload`: includes `branch_id` / `branch_name`.

### 12.3 Frontend changes (`frontend/src/App.jsx`)
- City filter dropdown on the **Stations** tab (default New York City, plus each branch
  and "All cities"). Changing it refetches `/stations` via `branchFilterRef`.
- Station cards show a city badge when "All cities" is selected.
- Header line shows `{stations} stations · {occupied}/{total} docks occupied` for the
  selected scope, so supervisors can inspect other cities' telemetry.

### 12.4 Impact
- Default dashboard dock KPI is now NYC-scoped: ~897 / ~1331 (was 1154 / 1692 mixing 5 cities).
- "Occupied docks with no bike claiming one" dropped from ~486 → **~231** (NYC-only).
  Remaining ~231 is the genuine NYC bike-vs-dock telemetry disagreement.

### 12.5 Files changed this update
- `app/models.py`, `app/database.py`, `app/services/legacy_syncer.py`, `app/main.py`
- `frontend/src/App.jsx`

---

## 13. Session update — 2026-09-14: sync cadence + kill switch

### 13.1 Config (`app/config.py`)
- `LEGACY_SYNC_ENABLED` (default False) is now **actually honored**.
- `LEGACY_SYNC_INTERVAL_SECONDS` (default 30) is now used (previously the loop hard-coded 30s).
- New `FULL_SYNC_INTERVAL_MINUTES` (default 60).
- New `ACTIVE_RENTAL_SYNC_MAX_BIKES` (default 10, was 30).

### 13.2 Sync architecture (`app/services/legacy_syncer.py`)
Replaced the old counter-based loop with two explicit phases:
- **`incremental_sync`** (every `LEGACY_SYNC_INTERVAL_SECONDS`): stations (3 calls),
  most-recently-updated vehicles (page 1, 1 call), rental delta (1 call), active-trip
  rentals (capped at `ACTIVE_RENTAL_SYNC_MAX_BIKES`).
- **`full_sync`** (every `FULL_SYNC_INTERVAL_MINUTES`, and once at startup): all vehicles
  (cursor sweep), all rental histories, rental-track pruning.
- `run_autonomous_loop` returns immediately with a warning when `LEGACY_SYNC_ENABLED` is
  False. Removed the old `sync_vehicles` counter method.

### 13.3 Measured impact
- Incremental cycle: **~20 legacy calls** (was ~62), mostly station(3) + delta(1) + active rentals.
- Full sweep: now **once/hour** (~2,100 calls) instead of every ~2.5 min (~2,055 each).
- Rough total: **~6,000 calls/hour (~144k/day)** vs the previous ~12,000/hour (~280k/day).
- Remaining hot spot: active-rental polling. Raising `LEGACY_SYNC_INTERVAL_SECONDS` to 30,
  or lowering `ACTIVE_RENTAL_SYNC_MAX_BIKES`, cuts it further.

### 13.4 Verified
- `LEGACY_SYNC_ENABLED=false` → loop returns in 0.00s with the disabled warning.
- Startup log: `🚀 ... Incremental every 10s, full reconciliation every 1:00:00.`

### 13.5 Env
- `.env` already has `LEGACY_SYNC_ENABLED=true` and `LEGACY_SYNC_INTERVAL_SECONDS=10`.
  Set `LEGACY_SYNC_INTERVAL_SECONDS=30` to reduce active-rental load.

---

## 14. Session update — 2026-09-15: Collects workflow (stolen/lost retrieval)

### 14.1 Feature
Supervisors previously cross-referenced a WhatsApp channel against legacy to find
stolen/lost bikes (legacy state `COLLECT`). JOCO OS now surfaces this directly.

### 14.2 Backend (read-only)
- New `GET /api/v1/fleet/collect-events` returns, per COLLECT bike, the latest
  `SERVICE_STATE_UPDATED` event whose message matches `to Collect` — i.e. **when and by
  whom** support flagged it. This is the one piece the frontend cannot derive, because the
  event timestamps live in `fleet_events`.
- Parses `##Name##(user:ID) updated service state of ##BIKE##(bike:ID) from X to Collect`.
- Returns `{"events": {"<bike_id>": {"reported_at","reported_by","reported_by_id"}}}`.
- Deliberately does **not** return the bike list — that stays client-side to avoid
  duplicating `collectVehicles`.

### 14.3 Frontend
- New `frontend/src/components/CollectsDrawer.jsx`:
  - Per bike: name/ID, who/when flagged, **address** (station address if docked, else the
    reported address), GPS, a keyless **Esri World Imagery snapshot** centered on the GPS
    (with a center marker), **Copy address**, **Open in Google Maps**, **Telemetry**.
  - **Daytime toggle** (06:00–18:00 local browser time) filtering on `reported_at`.
- `App.jsx`: new clickable **Collects** KPI card (count = `collectVehicles.length`) opens
  the drawer; KPI grid changed to 6 columns; fetches `/fleet/collect-events` in `fetchData`.

### 14.4 Verified
- `collects=43`, `collect-events=33`, snapshot URL → `200 image/jpeg`.
- Address precedence and attribution confirmed on live data (e.g. `YEEMNP #2543` docked →
  station address; `8KXAGS #1167` free → reported address).
- Frontend lint 0 errors; `npm run build` succeeds.

### 14.5 Notes / caveats
- Esri snapshot is keyless, fetched browser-direct from `server.arcgisonline.com`
  (no backend proxy, no key). Provider terms apply.
- `gods-eye-view` was evaluated and **not** used: it is a standalone Cesium app, needs
  ion/Google keys for 3D, and its README forbids operational use. Esri imagery was chosen.
- `vehicle.address` can disagree with GPS (legacy last-dock field); the Maps link always
  uses GPS coordinates for reliability.
- Still read-only against legacy.

### 14.6 Imagery (free, keyless) — revised
- Drawer image is a keyless **Esri World Street Map** snapshot centered on the bike GPS
  (`server.arcgisonline.com/.../World_Street_Map/MapServer/export`), with a center marker.
  Map-like (closest keyless thing to Google Maps), ~33 KB JPEG.
- **`🚶 Street View` action button** per bike: Google Maps deep link
  (`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=lat,lng`) — free, no key,
  current, opens in a new tab.
- **Removed:** the KartaView embedded-photo toggle (user: "looks ugly"). Coverage was only
  6/15 and imagery dated 2018–2019. `fetchKartaView` / `KARTAVIEW_ATTRIBUTION` deleted from
  `geo.js`.
- Google Street View Static/Embed API: the only embedded+current option, but needs a key
  (Static also needs billing); not used.

---

## 15. Session update — 2026-09-15: Low-battery overview (supervisor)

### 15.1 Feature
Mirror of the Collects workflow for bikes under 20% battery: an **overview** plus
**locations** for the supervisor. The Dead Batteries KPI card is now clickable and opens
`LowBatteryDrawer`.

### 15.2 The key data trap: `0%` is mostly "no reading / offline"
Of the ~384 low-battery bikes:
- **confirmed low (1–19%): ~76**
- **battery = 0: ~308**, of which most are offline (`iot_battery_pct` is populated on ~1 bike).
So `0` means "not reporting", not "dead". The drawer therefore **splits** the two:
- "Confirmed low (1–19%)" → full cards with imagery, sorted lowest-battery first.
- "No reading / offline — 0%" → collapsed compact rows (no images, to avoid 300+ tile loads).

### 15.3 Backend (read-only)
- New `GET /api/v1/fleet/low-battery-events`: for each currently-low bike, the latest
  `VEHICLE_LOW_BATTERY` event → `went_low_at` + `battery_at_event` (parsed from
  `... battery low (14%)`). System event, so no human actor.
- Returns `{"events": {"<bike_id>": {"went_low_at","battery_at_event"}}}` only.

### 15.4 Frontend
- New `frontend/src/components/LowBatteryDrawer.jsx`:
  - Overview tiles: confirmed / no-reading / docked / free.
  - **Hotspots by station** chips (e.g. `#21400 · 29`) for planning a battery run.
  - Per confirmed bike: battery pill, "went low at X% · <time>", location
    (station address if docked, else reported/GPS), keyless street-map snapshot,
    Copy / Maps / Street / Telemetry.
- `App.jsx`: clickable **Dead Batteries** card; new `lowBattVehicles` memo; fetches
  `/fleet/low-battery-events`.
- **Refactor:** shared geo helpers extracted to `frontend/src/utils/geo.js`
  (`parseUtc`, `formatWhen`, `esriSnapshot`, `gmapsLink`, `googleStreetView`,
  `KARTAVIEW_ATTRIBUTION`, `fetchKartaView`). `CollectsDrawer` now imports them instead of
  defining its own copies, so both drawers share one source.

### 15.5 Verified (live)
- `low total=384, confirmed=76, unknown=308, docked=48, free=336`.
- Hotspots: `#21400 (29)`, `#1618 (12)`, `#67 (11)`, `#364/#1486/#397 (10)`.
- 56 of 76 confirmed have a low-battery event; Esri snapshot `200 image/jpeg`.
- Frontend lint 0 errors; `npm run build` succeeds.

### 15.6 Files changed
- `app/main.py` (low-battery-events endpoint)
- `frontend/src/components/LowBatteryDrawer.jsx` (new)
- `frontend/src/utils/geo.js` (new, shared)
- `frontend/src/components/CollectsDrawer.jsx` (uses shared helpers)
- `frontend/src/App.jsx` (clickable card, fetch, render)

---

## 16. Session update — 2026-09-15: position source-of-truth + global event stream

### 16.1 Finding: we were reading positions from a lossy endpoint
- `/dashboard/vehicles` (the bulk endpoint our syncer uses) carries **no position**
  (verified across 100 vehicles) — no `/positions`, `/map`, `/live` route exists either.
- **`/vehicles/{id}` detail** reliably returns `vehicleLatestState.position` (10/10 undocked).
- **`/vehicles/logs/paged` works with no `bikeId`** → a global, paginated event feed (~200
  events per 1.5 min), and **~15% of events carry `pos`** (already ingested, 395k rows).
- Root cause of location drift: undocked GPS was never refreshed (frozen leftovers); docked
  bikes fell back to station coords only implicitly.

### 16.2 Location rule (implemented)
`docked → the dock's coordinates; undocked → the bike's own GPS.`
- `get_vehicles` (`app/main.py`) now applies this explicitly (uses station coords for
  docked bikes, `last_lat/lng` otherwise).
- One-time backfill: **1470 bikes** set from their latest event `pos`.
- `sync_rental_history` and the new global stream now refresh `last_lat/lng` from the
  newest event carrying a position.
- Verified: **638/638** docked bikes exactly at station coords; **1211/1211** undocked have
  GPS; bike `1440` now equals legacy's live detail position exactly.

### 16.3 Global event stream (replaces the per-bike sweep)
- New `LegacyFleetSyncer.sync_event_stream`: pages `/vehicles/logs/paged` fleet-wide with
  `index`/`take`, upserts via `INSERT OR IGNORE`, refreshes bike GPS from event `pos`, and
  persists `event_stream_watermark` in `sync_state` so each run is incremental.
- New `UNIQUE INDEX ux_fleet_events_entity_ts_type (entity_id, source_timestamp, event_type)`
  (declared in `models.py`) makes dedup safe and cheap. Verified 0 duplicate groups.
- `incremental_sync` now includes the stream; `full_sync` no longer calls
  `sync_all_rental_histories`. Config: `EVENT_STREAM_MAX_LOOKBACK_HOURS=6`,
  `EVENT_STREAM_PAGE_SIZE=500`, `EVENT_STREAM_MAX_PAGES=40`.
- Measured: `/vehicles/logs/paged` = **6 calls/min** (was **2,055 calls per sweep**, ~24×/hour).

### 16.4 Caveat / follow-up
We now ingest the **full firehose** (~190k events/day) and each payload still embeds the
duplicated `"raw": ev` blob, so the DB grows fast. Retention on `fleet_events` and dropping
`raw` (see §14 discussion) are now the priority follow-ups. `fleet_events` is ~594k rows.

### 16.5 Files changed
- `app/main.py` (location rule in `get_vehicles`)
- `app/services/legacy_syncer.py` (`sync_event_stream`, position refresh, wiring)
- `app/config.py` (`EVENT_STREAM_*`)
- `app/models.py` (unique index)

---

## 17. Session update — 2026-09-15: event payload curation + retention

### 17.1 Dropped the duplicated `raw` blob
- Both event writers (`sync_event_stream`, `sync_rental_history`) no longer embed
  `"raw": ev`. Verified **nothing in the codebase reads `payload.raw`**.
- To avoid losing attribution detail, the curated payload now also carries
  `bikeId`, `userId`, `userDisplayName`, `ts` (previously only parseable from `raw`).
- Curated payload keys: `eventId, eventClass, customerId, rentalId, stationId, portId,
  bikeId, userId, userDisplayName, pos, message, licensePlate, ts`.
- Measured: new events **347–547 B** (was ~1042 B) → ~**63% smaller**.
- The Activity endpoint still parses fine (only reads `message`/ids/`pos`).

### 17.2 Retention on `fleet_events`
- New `prune_fleet_events(db)`: deletes rows older than `FLEET_EVENT_RETENTION_DAYS`
  (default **14**) in **batches of 5000** so it never holds a long write lock, and runs in
  `full_sync`. Freed pages are reused by new (leaner) rows, so the file stops growing.
- Verified the delete SQL works (5-row test, rolled back).

### 17.3 Notes
- **Existing rows keep `raw`** until they age past the retention window; then they're
  deleted and their pages reused. So the file won't balloon, but it also won't shrink
  without a one-time `VACUUM` (deferred per user preference).
- DB was ~1.3 GB at this point (594k events, pre-curation rows still carrying `raw`).
- Config: `FLEET_EVENT_RETENTION_DAYS` (raise/lower as desired).

---

## 18. Session update — 2026-09-15: rentals retention + space reclaim

### 18.1 Rentals retention
- New `prune_rentals(db)` deletes **finished** rentals older than `RENTAL_RETENTION_DAYS`
  (default **90**), in batches of 5000. **ACTIVE is never touched.** Older history stays in
  the legacy DB.
- Ran it: **348,709** rentals pruned (616,783 → ~270k). A follow-up pass pruned 326 stragglers.

### 18.2 One-time VACUUM + incremental auto-vacuum
- New `maintenance_vacuum.py` (run with the server stopped): sets
  `PRAGMA auto_vacuum=INCREMENTAL` then `VACUUM`.
- Executed: **1364 MB → 1125 MB** in 6s. `auto_vacuum` is now INCREMENTAL.
- New `reclaim_space()` runs `PRAGMA incremental_vacuum` in `full_sync` (via an
  AUTOCOMMIT connection), so future deletes self-reclaim. No errors.

### 18.3 Verified
- Health OK; endpoints fine (stations 64, vehicles 2055, rentals paginated).
- No `incremental_vacuum skipped` warnings.
- DB ~1126 MB after restart.

### 18.4 Remaining size driver
- Old `fleet_events` rows still carry `raw` (~389 MB). They age out at
  `FLEET_EVENT_RETENTION_DAYS` (14) — currently events span ~9 days, so reclaiming starts in
  ~5 days, then `incremental_vacuum` shrinks the file automatically. Lower the retention
  (or strip `raw` from existing rows) if you want it lighter sooner.

### 18.5 Postgres
- Open source = **no license cost**; local/Docker free, managed cloud paid. The real cost is
  **engineering effort** (asyncpg, Alembic, sync rewrite, tests, deploy), so it is a planned
  migration, not an immediate change.

---

## 19. Session update — 2026-09-15: drift audit (JOCO OS vs legacy)

### 19.1 Concept
Continuously compare JOCO OS to legacy per field. A difference is only **DRIFT** when we
have caught up (our last sync ≥ legacy's `updatedAt`) and still disagree. If we simply
haven't caught up it is **STALE**; deliberate overrides are **INTENTIONAL**; matches are
**MATCH**.

### 19.2 Backend
- Models `AuditRun` + `AuditFinding` (created automatically by `create_all`).
- `app/services/audit.py` (`AuditEngine`):
  - `audit_bike`: live `/vehicles/{id}` vs local for name, service state (respecting local
    pins), dock status, station, port, battery (±5), online, and **location by the rule**
    (docked → dock coords; undocked → bike GPS, classified STALE since event-time GPS
    trails live).
  - `audit_stations`: all legacy `/stations` pages vs local port states.
  - `audit_rentals`: recent `/dashboard/rentals` window vs local (presence + status).
  - `run`: rolling bike cursor (`audit_bike_cursor`), persists a run + findings, then clears
    the previous findings so the drawer is a **current snapshot**.
- Endpoints: `GET /api/v1/audit/summary`, `GET /api/v1/audit/findings`,
  `POST /api/v1/audit/run`, `GET /api/v1/audit/bike/{id}` (on-demand verify).
- Background: `full_sync` runs `AuditEngine.run(scope="ALL", bike_limit=90)` + prunes
  findings older than 7d. ~90 detail calls/hour → whole fleet audited ~daily.

### 19.3 Frontend
- **Data Integrity KPI** now shows the *measured* match % (was a heuristic) and is clickable.
- New `AuditDrawer.jsx`: match/drift/stale/checked tiles, drift findings grouped by entity
  (with Inspect → bike), and a "Run audit now" button.
- `AssetTelemetryDrawer`: **`✓ Verify`** button → live per-bike diff vs legacy.

### 19.4 First measured result
- Run #5: **2597 fields, 2556 match (98.42%), 31 stale, 10 drift**.
- Drift = 9 port-state disagreements + 1 missing recent rental. Stale = undocked GPS
  (event-time). Bike `1440` verifies clean (8/8).
- Frontend lint 0 errors; build succeeds.

### 19.5 Caveats
- Undocked location is reported STALE by design (our GPS source is the event stream).
- Coverage is rolling; a full-fleet pass takes ~a day at the current budget.
- Detail-endpoint fields the bulk feed lacks (position, iotBatteryPct) are exactly what the
  audit surfaces as the remaining structural gaps.
