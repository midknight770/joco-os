# JOCO Backend — Agent Rules

> **Session handoff:** Read `HANDOFF.md` at the repo root before starting work —
> it captures the current architecture, known issues, and in-flight changes.

## NON-NEGOTIABLE: The Legacy DB is READ-ONLY

The legacy Jocofleet cloud (`https://api.jocofleet.com`, referred to as the
"legacy DB" / "legacy API") is a **read-only data source**. Treat it like a
mounted read-only filesystem.

- **NEVER** send a mutating HTTP request to it. No `PUT`, `POST`, `PATCH`, or
  `DELETE` for the purpose of changing remote state.
- **NEVER** call or wire up `app/services/writeback_adapter.py`
  (`ReverseWriteBackAdapter.push_status_update_to_legacy`). It must stay dead
  code. Do not import it, call it, or expose it via a route.
- **NEVER** add reverse-sync / write-back logic, retry queues, or "push status"
  jobs targeting the legacy API.
- Read operations only: `GET` endpoints such as `/stations`,
  `/dashboard/vehicles`, `/vehicles/logs/paged`.
- If a task appears to require writing back to legacy, **STOP and ask the
  user** before doing anything.

All state changes on our side go to the **local SQLite database**
(`joco_fleet.db`) only. The legacy cloud never receives our writes.

### Why this matters
Writing to the legacy cloud risks corrupting production fleet state. This is a
hard invariant — violating it is worse than any bug.

## Other project conventions

- Backend: FastAPI + async SQLAlchemy. Do not introduce a sync DB session.
- Data flow is one-way: legacy → local. Local overrides (mechanic pins,
  admin locks, supervisor overrides) must never be overwritten by legacy sync.
- `DATABASE_URL` points at local SQLite (`sqlite+aiosqlite:///./joco_fleet.db`).
  The PostGIS `docker-compose.yml` is unused.
- No comments in code unless explicitly requested.
