# Architecture

## 1. Principles

1. **The legacy cloud is read-only.** Every interaction is a `GET`. No `PUT`,
   `POST`, `PATCH`, or `DELETE` ever reaches legacy. All state changes live in
   the local database.
2. **Local state is supreme.** Mechanic pins, admin locks, and supervisor
   overrides are authoritative and are never overwritten by a legacy sync.
3. **One-way data flow.** `legacy → local → API → UI`.
4. **Decided truth per field.** Where legacy is self-inconsistent (e.g. a
   vehicle's `stationId` vs its `portId`), JOCO OS picks an explicit rule
   instead of trusting whichever value arrives last.
5. **Measure, don't assert.** Data integrity is a continuously measured number
   (the drift audit), not a claim.

## 2. Data flow

```
┌──────────────────────── legacy Jocofleet cloud (read-only) ────────────────────────┐
│ /stations   /dashboard/vehicles   /dashboard/rentals   /vehicles/{id}              │
│ /vehicles/logs/paged                                                                │
└──────────────────────────────────────┬──────────────────────────────────────────────┘
                                       │ async GETs (auth token + refresh)
                                       ▼
                         app/services/legacy_syncer.py
        ┌──────────────────────┬───────────────────────┬──────────────────────┐
        │ incremental (10s)    │ full (hourly)         │ on-demand            │
        │ stations, recent     │ all vehicles,         │ vehicle detail,      │
        │ vehicles, rentals    │ event catch-up,       │ rentals (read-       │
        │ delta, active trips, │ pruning, audit        │ through cache)       │
        │ global event stream  │                       │                      │
        └──────────────────────┴───────────────────────┴──────────────────────┘
                                       │ upsert
                                       ▼
                              local SQLite (WAL)
                                       │
                    ┌──────────────────┼───────────────────┐
                    ▼                  ▼                   ▼
             reconciler.py      spatial/optimizer    audit.py
                    │
                    ▼
              FastAPI BFF  ──►  React / MapLibre cockpit (SSE)
```

## 3. Sync strategy

JOCO OS is a near-real-time mirror built from a read-only poller (legacy offers
no webhooks).

| Phase | Cadence | What it does |
|-------|---------|--------------|
| **Incremental** | `LEGACY_SYNC_INTERVAL_SECONDS` (default 10s) | station dock states, the 100 most-recently-updated vehicles, rental delta, active-trip rentals, and the global event stream |
| **Full reconciliation** | `FULL_SYNC_INTERVAL_MINUTES` (default 60) + once at startup | full vehicle sweep, event-stream catch-up, retention pruning, rolling drift audit |
| **On-demand** | per request | `/vehicles/{id}` detail when a bike is opened; per-bike rental history read-through |

### 3.1 Global event stream
`sync_event_stream` pages `/vehicles/logs/paged` fleet-wide (no `bikeId`), using
a persisted watermark (`sync_state.event_stream_watermark`) so each run is
incremental. Events are upserted with `INSERT OR IGNORE` against a unique index
`(entity_id, source_timestamp, event_type)`. This replaced a per-bike sweep of
~2,055 calls with a handful of pages per cycle, and is more complete.

### 3.2 Positions
The bulk endpoint carries **no** position. Positions come from:
- the **event stream** (`pos` on ~15% of events), for bulk freshness, and
- the **detail endpoint** (`vehicleLatestState.position`), on demand.

## 4. Location source of truth

```
docked   → the bike is located at its dock (a locked bike cannot move)
undocked → the bike is located by its own GPS
```

Implemented in the vehicles BFF (`app/main.py::get_vehicles`). Undocked GPS is
event-derived and therefore trails the live position; the drift audit classifies
that lag as **STALE**, not drift.

## 5. Reconciliation & rentability

- `app/services/reconciler.py::compute_is_available` is the **only** definition
  of rentability (functional + battery ≥ 20% + online + not in rental + docked +
  not admin-locked).
- `reconcile_bike` records contradictions between local state and legacy, and
  performs **causal invalidation**: a mechanic pin is broken if a trip was taken
  after the repair and legacy reports the bike broken again.
- `build_station_bff_response` builds the station business snapshot, honouring
  active human audits.
- Bikes are attributed to stations via `bikes.port_id → station_ports.id`
  (the reliable link); per-station counts never exceed physical occupancy.

## 6. Branch (city) scoping

Legacy `/stations` ignores `branchId`, but each station carries a `branch`
object. Stations store `branch_id`/`branch_name`; the BFF returns **NYC** by
default and exposes `/api/v1/branches` plus an `all_branches` switch so
supervisors can inspect other cities without polluting the NYC view.

## 7. Drift audit

`app/services/audit.py` compares JOCO OS to legacy per field:

- **MATCH** — equal (exact, or within tolerance for battery / GPS).
- **INTENTIONAL** — a deliberate override (local pin).
- **STALE** — we haven't caught up (our last sync < legacy `updatedAt`).
- **DRIFT** — we caught up and still disagree (the thing worth fixing).

Scope: bikes (live `/vehicles/{id}`), stations/ports (bulk `/stations`), and
recent rentals. A rolling cursor audits ~90 bikes per full sync. Findings are
stored as a **current snapshot** (`audit_findings`) with a `7-day` window.

## 8. Retention & space

- `fleet_events` and finished `rentals` are pruned in batches; `ACTIVE` rentals
  are never touched. Older history remains available in the legacy DB.
- `scripts/maintenance_vacuum.py` (or `scripts/joco.py vacuum`) sets
  `PRAGMA auto_vacuum=INCREMENTAL` and runs a one-time `VACUUM`; `reclaim_space()`
  then runs `PRAGMA incremental_vacuum` after each full sync so freed pages are
  returned.
- Event payloads are **curated** (no duplicated `raw` blob) to cut write volume.

## 9. Frontend

- `App.jsx` — cockpit shell, KPI strip, tabs, and drawer orchestration.
- Drawers: `AssetTelemetryDrawer` (bike detail + **Verify**), `CollectsDrawer`,
  `LowBatteryDrawer`, `UnconfirmedRentableDrawer`, `AuditDrawer`,
  `DiscrepancyDrawer`, `RouteModal`.
- `LiveFleetMap` — MapLibre globe with station markers.
- Keyboardless, dark, data-dense. Values are measured, not asserted.

## 10. Known gaps / roadmap

- `iotBatteryPct` and live position are absent from the bulk feed; capturing
  them fully requires targeted detail refresh.
- SQLite is a fine cockpit store but the wrong long-term store for a ~190k
  events/day firehose plus months of rentals — **PostgreSQL with partitioning**
  is the planned destination.
- Auth is not yet enforced on every route (`REQUIRE_AUTH_IN_DEV`).
