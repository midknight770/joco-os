# Roadmap & Known Gaps

Prioritized so an agent can pick up work. Update as items land.

## P1 — Correctness & safety

- [ ] **Enforce auth on every route.** Today `REQUIRE_AUTH_IN_DEV=false` gives a
  dev bypass. Add real RBAC (admin / supervisor / associate) via `require_role`.
- [ ] **Postgres + Alembic.** Replace SQLite with Postgres (asyncpg) and manage
  schema with migrations. Partition `fleet_events` by time. See `DECISIONS.md` D2/D13.
- [x] **Tests.** pytest wired via `pytest.ini` (safe `testpaths`, destructive
  harnesses excluded). Unit coverage for `compute_is_available`/`reconcile_bike`,
  the Slack parser, spatial classification, audit classification, and optimizer
  spatial helpers; DB-backed integration suites for the routers (trail, ops,
  rentals, detail sweep, observability) and the leg-based dispatch manifest.
  Async DB fixtures live in `tests/integration/conftest.py`.
- [ ] **Capture `iotBatteryPct` and live position.** The bulk feed omits them;
  either refresh via `/vehicles/{id}` for a bounded set, or accept them as
  detail-only and document it.

## P2 — Accuracy & performance

- [ ] **Drift-audit coverage + SLO.** Make a full-fleet pass bounded and expose a
  staleness SLO ("≤N s behind legacy"). Today coverage is rolling (~1 day).
- [ ] **Live undocked position.** Reduce the STALE gap by refreshing positions
  for active/undocked bikes on a short cadence.
- [x] **Break up `app/main.py`** into routers by domain (`app/routers/`).
- [ ] **Frontend componentization.** `App.jsx` is still large; extract the KPI
  strip and tabs, and move inline styles to a system (Tailwind is installed but
  unused). Drawers, the command palette, and the virtualized rental list are
  already extracted.

## P3 — Operations & quality

- [x] **Structured logging + metrics** (sync lag, call counts, drift rate).
- [x] **CI/CD:** ruff + black + mypy + frontend lint/build on PR (GitHub Actions).
- [x] **Centralize enums/config** for service states, dock statuses, thresholds,
  vehicle capacities (`app/constants.py`).
- [ ] **Backup/DR** for the database.

## Housekeeping

- [x] Reconcile the loose root scripts: consolidated into `scripts/` with
  `scripts/joco.py` as the canonical CLI (`sync`, `vacuum`, `audit`, `selfcheck`,
  `init-db`). The superseded sync reimplementations now live in `scripts/archive/`.
- [ ] Remove unused `LLM_*` config and any other dead settings.
- [x] `docker-compose.yml` (PostGIS) was unused — removed; the app is local-first
  on SQLite. Postgres migration tracked under P1.
- [ ] One-time `VACUUM` already done; ensure `auto_vacuum=INCREMENTAL` persists.

## Done (recent)

- [x] Location source-of-truth rule (docked → dock, undocked → GPS).
- [x] Global event stream replacing per-bike sweeps.
- [x] Curated event payloads (dropped `raw`).
- [x] Retention for `fleet_events` + rentals; incremental auto-vacuum.
- [x] Measured drift audit with KPI + drawer + on-demand Verify.
- [x] Branch/city scoping; collects & low-battery triage drawers.
