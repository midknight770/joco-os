# Decisions (ADRs)

Short records of deliberate choices, so future agents don't silently undo them.
When you change one of these, add a new entry rather than editing history.

---

## D1 — Legacy cloud is read-only; local state is supreme
**Context:** The legacy Jocofleet cloud is production. Writing to it risks
corrupting live fleet state.
**Decision:** Only `GET`s. All corrections live locally (`joco_fleet.db`).
`writeback_adapter.py` stays dead.
**Consequence:** Mismatches are reconciled locally, never pushed upstream.

## D2 — SQLite as the store
**Context:** A local cockpit with a modest fleet (a few thousand bikes).
**Decision:** SQLite with WAL + incremental auto-vacuum.
**Consequence:** Single-writer; fine for a cockpit, wrong for a high-rate
firehose. Postgres is the planned destination (see `ROADMAP.md`).

## D3 — Location source of truth
**Context:** Legacy's `stationId`, `portId`, and `position` disagree for many
bikes; the bulk feed carries no position.
**Decision:** `docked → the dock's coordinates; undocked → the bike's GPS`.
**Consequence:** Docked bikes never use telemetry position. Undocked GPS comes
from the event stream and trails live; the audit classifies that as **STALE**.

## D4 — Global event stream over per-bike sweeps
**Context:** A per-bike history sweep was ~2,055 calls per pass.
**Decision:** Page `/vehicles/logs/paged` fleet-wide (no `bikeId`) with a
persisted watermark; upsert with `INSERT OR IGNORE`.
**Consequence:** Cheaper and more complete; requires the unique index
`ux_fleet_events_entity_ts_type`.

## D5 — Curated event payloads
**Context:** Each event stored the full legacy event again under `"raw"`, ~63% of
payload bytes.
**Decision:** Store only curated fields (`raw` dropped; `userId`, `ts`, `bikeId`,
`userDisplayName` added).
**Consequence:** ~60% smaller writes. Existing rows keep `raw` until they age out.

## D6 — Retention windows
**Context:** `fleet_events` and `rentals` grew unbounded.
**Decision:** Prune `fleet_events` at `FLEET_EVENT_RETENTION_DAYS` (14) and
finished `rentals` at `RENTAL_RETENTION_DAYS` (90); never prune `ACTIVE`.
**Consequence:** Older history lives only in legacy (acceptable — read on demand).

## D7 — Branch (city) scoping
**Context:** Vehicles are NYC (branch 1) but `/stations` returns all branches and
ignores `branchId`.
**Decision:** Store `branch_id`/`branch_name`; BFF defaults to branch 1 with an
`all_branches` escape hatch.
**Consequence:** The main dashboard is NYC-consistent; other cities are opt-in.

## D8 — Bike↔station attribution by port
**Context:** Legacy ports never carry a bike id; `bikes.station_id` is unreliable.
**Decision:** Attribute by `bikes.port_id → station_ports.id`, and only when the
port is `OCCUPIED`.
**Consequence:** Per-station rentable counts never exceed physical occupancy.

## D9 — Drift audit classification
**Context:** "Drift" must not flag intentional divergence or our own lag.
**Decision:** Classify as MATCH / INTENTIONAL (local override) / STALE (we haven't
caught up) / DRIFT (caught up and still disagreeing).
**Consequence:** `DRIFT` is the actionable signal; the KPI shows a measured match %.

## D10 — One rentability definition
**Context:** Rentability was computed in several places.
**Decision:** `reconciler.compute_is_available` is the only definition; every
mutating endpoint calls it.
**Consequence:** No drift between the KPI and the station cards.

## D11 — No secret defaults in code
**Context:** `config.py`/`security.py` shipped placeholder keys.
**Decision:** Auth keys have no code defaults; they must come from env, and auth
fails loudly if unset.
**Consequence:** `.env` is required for auth; it is gitignored.

## D12 — Keyless imagery
**Context:** Google Street View Static/Embed needs a key (and billing), and
per-card map calls are expensive.
**Decision:** Use keyless **Esri World Street Map** snapshots; offer a Google
Street View **deep link** (free) instead of embedded Street View.
**Consequence:** Zero map API cost; slightly less polished styling.

## D13 — Postgres deferred
**Context:** SQLite is the wrong long-term store for the event firehose.
**Decision:** Keep SQLite for now; treat Postgres + partitioning as a planned
migration (engineering effort, not license cost).
**Consequence:** Retention + auto-vacuum buy time until the migration.
