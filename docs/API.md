# API Reference

Base URL: `http://localhost:8000/api/v1`

All endpoints are **read-only against legacy**. Mutations below change the
**local** database only.

## Probes & auth

| Method | Path | Notes |
|--------|------|-------|
| GET | `/healthz` | Liveness |
| POST | `/auth/token` | Issues a JWT (requires `JWT_SECRET_KEY` in env) |
| GET | `/stream` | SSE stream of fleet events |

## Fleet (BFF)

| Method | Path | Notes |
|--------|------|-------|
| GET | `/vehicles` | Full fleet; `coordinates` follow the location rule |
| GET | `/vehicles/{id}/detail` | Live legacy detail (also refreshes local telemetry) |
| GET | `/vehicles/{id}/activity` | Event timeline for a bike |
| GET | `/vehicles/{id}/rentals` | Per-bike rental history (read-through, `refresh=true` default) |
| GET | `/vehicles/{id}/damages` | Damage reports |
| POST | `/bikes/dock` | **Local** dock a bike |
| POST | `/bikes/{name}/status` | **Local** service-state override |
| GET | `/fleet/misplaced` | Spatial classification of off-dock bikes |

## Stations & branches

| Method | Path | Notes |
|--------|------|-------|
| GET | `/stations` | `branch_id` (default 1) or `all_branches=true` |
| GET | `/stations/{id}` | Single station BFF payload |
| GET | `/stations/{id}/logs` | Deduplicated station timeline |
| GET | `/branches` | Per-branch dock telemetry |

## Rentable / integrity

| Method | Path | Notes |
|--------|------|-------|
| GET | `/fleet/rentable-summary` | Rentable vs confirmed-at-occupied-dock + reasons |
| GET | `/fleet/parity-audit` | Ledger of intentional divergence |
| GET | `/fleet/collect-events` | When/who flagged each `COLLECT` bike |
| GET | `/fleet/low-battery-events` | Latest `VEHICLE_LOW_BATTERY` per bike |

## Rentals & maintenance

| Method | Path | Notes |
|--------|------|-------|
| GET | `/rentals/active` | Active rentals |
| GET | `/rentals` | Filterable, paginated rentals |
| GET | `/rentals/{id}` | Rental + polyline |
| POST | `/maintenance/tickets` | **Local** maintenance ticket + pin |
| GET | `/maintenance/recent` | Recent tickets |

## Dispatch & ingress

| Method | Path | Notes |
|--------|------|-------|
| POST | `/dispatch/optimize-route` | CVRP manifest |
| POST | `/ingress/slack` | Field report (idempotent on `client_msg_id`) |
| POST | `/ingress/legacy-stream` | Pushed legacy vehicle batch |
| POST | `/sync/offline-batch` | Offline CRDT batch reconciliation |

## Drift audit

| Method | Path | Notes |
|--------|------|-------|
| GET | `/audit/summary` | Latest run: match %, drift, stale, findings |
| GET | `/audit/findings` | Findings (`?classification=DRIFT`) |
| POST | `/audit/run?scope=ALL&bike_limit=90` | Trigger a batch audit |
| GET | `/audit/bike/{id}` | On-demand per-bike verification |

## Admin (operational helpers)

| Method | Path |
|--------|------|
| POST | `/admin/sync-damages` |
| POST | `/admin/sync-rentals-delta` |
| POST | `/admin/sync-rentals-backfill` |
| POST | `/admin/sync-history/{bike_id}` |
| POST | `/admin/sync-all-histories` |
| POST | `/admin/force-vehicle-sync` |
| POST | `/admin/recalculate-availability` |
