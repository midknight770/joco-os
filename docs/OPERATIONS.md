# Operations

## Running

```bash
# backend
venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir app

# frontend
cd frontend && npm run dev
```

## Sync control

The background syncer is gated by `LEGACY_SYNC_ENABLED`. When `false` it logs a
warning and does nothing.

| Env var | Default | Meaning |
|---------|---------|---------|
| `LEGACY_SYNC_ENABLED` | `false` | Master on/off |
| `LEGACY_SYNC_INTERVAL_SECONDS` | `30` | Incremental cadence |
| `FULL_SYNC_INTERVAL_MINUTES` | `60` | Full reconciliation cadence |
| `ACTIVE_RENTAL_SYNC_MAX_BIKES` | `10` | Active-trip bikes synced per cycle |
| `EVENT_STREAM_PAGE_SIZE` | `500` | Events per page |
| `EVENT_STREAM_MAX_PAGES` | `40` | Page cap per cycle |
| `EVENT_STREAM_MAX_LOOKBACK_HOURS` | `6` | Catch-up bound after downtime |

Lower `LEGACY_SYNC_INTERVAL_SECONDS` for freshness; raise it to cut legacy load.

### Call profile

An incremental cycle is roughly: stations (3) + recent vehicles (1) + rental
delta (1) + active rentals (~5–15) + event stream (~2 pages). The heavy
per-bike event sweep of ~2,055 calls has been removed in favour of the global
stream.

## Retention & disk

| Setting | Default | Applies to |
|---------|---------|-----------|
| `FLEET_EVENT_RETENTION_DAYS` | `14` | `fleet_events` |
| `RENTAL_RETENTION_DAYS` | `90` | finished rentals (`ACTIVE` never pruned) |
| `RENTAL_TRACK_RETENTION_DAYS` | `30` | `rental_tracks` |

Pruning runs during `full_sync`, batched so it never holds a long write lock.

### Reclaiming disk

SQLite never shrinks on its own. Run the one-time maintenance (server stopped):

```bash
venv/bin/python maintenance_vacuum.py   # sets auto_vacuum=INCREMENTAL + VACUUM
```

After that, `reclaim_space()` runs `PRAGMA incremental_vacuum` in `full_sync`,
so deleted space is returned automatically.

## Drift audit

- KPI **Data Integrity** shows the measured match %; click it for the findings
  drawer. `✓ Verify` in the bike drawer runs a live per-bike comparison.
- Trigger a batch: `POST /api/v1/audit/run?scope=ALL&bike_limit=90`.
- Classification: **DRIFT** = caught up and disagreeing; **STALE** = our source
  trails legacy; **INTENTIONAL** = deliberate local override.

## Troubleshooting

- **`database is locked`** — SQLite is single-writer. The engine sets a busy
  timeout; avoid running multiple syncers. Kill orphaned uvicorn workers:
  `lsof -t -iTCP:8000 | xargs -r kill -9`.
- **`--reload` didn't pick up changes** — restart the server manually.
- **No positions for undocked bikes** — expected from the bulk feed; positions
  refresh from the event stream and on-demand detail.
- **Legacy 401 / token loop** — the syncer auto-logs-in and refreshes; verify
  `LEGACY_API_USERNAME` / `LEGACY_API_PASSWORD`.

## Invariant

Never issue a mutating request to legacy. `app/services/writeback_adapter.py` is
permanently disabled. If a task appears to require a legacy write, stop and ask.
