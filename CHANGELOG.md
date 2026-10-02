# Changelog

All notable changes to JOCO OS are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Demo mode** — an anonymized snapshot (`demo/joco_demo.db.gz`) with synthesized
  recent history (completed rentals, fleet events, GPS tracks) plus
  `./joco.sh demo`, so the full cockpit — economics, activity stream,
  replay/trails — runs with **no legacy credentials**. `scripts/export_demo.py`
  regenerates it; `scripts/seed_demo.py` extracts it.
- **Offline catalog fallback** — Ops Intel economics caches the pass catalog and
  falls back to it when legacy is unreachable (this is what lets demo mode price
  subscriptions).
- **Developer Options panel** — live, persisted controls for the background
  loops (cache-warmer interval + client-gating, sync cadence, event-stream page
  cap, pass-price refinement, retention, verbose logging) with an admin API
  (`GET/PATCH /admin/options`, `POST /admin/options/reset`).
- **On-demand maintenance** — `POST /admin/maintenance/{prune,reclaim,vacuum}`
  and matching drawer buttons; retention is now runtime-tunable.
- **Virtualized rental list** — the Rentals view renders only the visible window
  (react-virtual) and can request the full active set.
- **Financial analytics** — Ops Intel Economics now reports outstanding debt with
  customer coverage, and subscription vs overage revenue (subscription priced
  from the pass catalog, refined to exact post-tax money by a bounded background
  job).
- **Live Rentals drawer** and the `Reconcile` action that pulls the authoritative
  active-rental total from legacy.
- `scripts/verify_financials.py` — reproducible legacy-vs-mirror accuracy check.

### Changed
- Station rentable counts attribute bikes by their dock claim
  (`bikes.port_id → station_ports.id`) rather than requiring an `OCCUPIED` port,
  matching legacy and fixing station undercounts.
- Routine sync logging moved behind a `verbose sync logs` option (default off).

### Fixed
- Active rentals: reconcile now **adds** trips legacy reports active but the
  mirror never captured, instead of only closing stale ones.
- Log-inside-loop bug that emitted ~100 lines per sync pass.

## [0.1.0] - 2026-09-30

### Added
- Initial operational control tower: read-only legacy Jocofleet mirror, local
  SQLite store, hardened operational model, and a React + MapLibre cockpit.
- Live fleet map, station operations with city/branch scoping, rentable
  integrity, collects, low-battery overview, drift audit, dispatch optimizer,
  offline CRDT reconciliation, and a parity ledger.
- FastAPI BFF with SSE live updates; async SQLAlchemy 2.x; WAL SQLite with
  incremental auto-vacuum.
- CI (ruff, import sanity, pytest, dependency audit, security scan; frontend
  lint + build) and Dependabot.
