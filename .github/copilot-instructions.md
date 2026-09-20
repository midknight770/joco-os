# GitHub Copilot instructions

Canonical guide: [`AGENTS.md`](../AGENTS.md). Read it before suggesting changes.

## Must-follow

1. **The legacy Jocofleet cloud is READ-ONLY.** Only `GET` requests. Never
   `PUT`/`POST`/`PATCH`/`DELETE` legacy. `app/services/writeback_adapter.py` is
   permanently dead code — never reference it.
2. **Local state is supreme** — never let a legacy sync overwrite mechanic pins,
   admin locks, or supervisor overrides.
3. **Async SQLAlchemy only** — no sync DB sessions.
4. **No secrets in code** — read from env/`.env` (gitignored).
5. **No comments** unless explicitly requested.

## Conventions

- BFF endpoints live in `app/main.py`; sync logic in
  `app/services/legacy_syncer.py`.
- Rentability is defined only in `reconciler.compute_is_available`.
- Bike→station attribution uses `bikes.port_id → station_ports.id`.
- Location rule: docked → dock coordinates; undocked → bike GPS.
- Frontend drawers follow `CollectsDrawer.jsx`; shared map helpers in
  `frontend/src/utils/geo.js`.

See [`ARCHITECTURE.md`](../ARCHITECTURE.md), [`docs/CODEBASE.md`](../docs/CODEBASE.md),
and [`docs/API.md`](../docs/API.md).
