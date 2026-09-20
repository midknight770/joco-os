---
name: legacy-db-readonly
description: Use when touching the legacy Jocofleet API, syncers, write-back, reverse sync, api.jocofleet.com, legacy_syncer.py, writeback_adapter.py, or any code that talks to the legacy database. Enforces that the legacy DB is strictly read-only.
---

# Legacy DB is READ-ONLY

`https://api.jocofleet.com` (the "legacy DB" / legacy cloud) is a **read-only
data source**. We read from it; we never write to it.

## Hard rules

- Only issue `GET`-style read requests to the legacy API. Never `PUT`, `POST`,
  `PATCH`, or `DELETE` that change remote state.
- `app/services/writeback_adapter.py` (`ReverseWriteBackAdapter`) is
  **permanently disabled dead code**. Never import it, call it, or expose it
  via a route. If you see it referenced, flag it.
- Never add reverse-sync, push-status, or write-back jobs targeting legacy.
- Never "fix" a sync mismatch by writing the corrected value back to legacy.
  Corrections live in **local SQLite** (`joco_fleet.db`) only.
- Data flow is strictly one-way: **legacy → local**.

## If a task seems to need a legacy write

Stop immediately and ask the user. Do not proceed, do not "simulate" a write,
do not add a dry-run that could later be enabled.

## What is allowed

Reading legacy data and persisting it locally, e.g.:
- `GET /stations`
- `GET /dashboard/vehicles`
- `GET /vehicles/logs/paged`

Local state changes (mechanic pins, admin locks, supervisor overrides,
maintenance tickets, status changes) are written to the local SQLite DB only.
