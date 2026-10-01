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

## D14 — "Admin Dock" mirrors legacy's misplaced set
**Context:** Our old Misplaced view was a spatial heuristic (~1,100 bikes far
from any station). Legacy's misplaced list is ~8 bikes: those the legacy cloud
marks `dockStatus: ADMIN_DOCKED` with `stationId: null` (i.e. support ended the
ride off-dock).
**Decision:** Store legacy's top-level `dockStatus` verbatim in
`bikes.legacy_dock_status`. The BFF "Admin Dock" list (and pill count) mirrors
legacy: `legacy_dock_status == ADMIN_DOCKED AND station_id IS NULL`. Spatial
`nearest station / distance` is kept only as enrichment on each card.
**Consequence:** The count/cards match legacy exactly. Local `dock_status`
(ground truth) is untouched; this is a separate legacy-shadow field.

## D15 — Support "Flag Queue" derived from legacy service states
**Context:** Support flags a bike for retrieval by setting its legacy service
state (e.g. `Functional → Collect` or `Functional → Service On Site`). They also
admin-dock bikes. These arrive in the already-synced event stream, so JOCO OS can
mirror the queue without reading any WhatsApp channel or writing to legacy.
**Decision:** `GET /api/v1/fleet/flag-queue` exposes open flags only:
- **Attributed** (`Collect`, `Service On Site`): latest
  `SERVICE_STATE_UPDATED` event gives flagger + time. Ranked by a 60% age / 40%
  battery urgency blend; `is_fresh` = flagged within `FLAG_FRESH_HOURS` (1).
- **Admin Docks** (`legacy_dock_status == ADMIN_DOCKED`, all 67): legacy gives no
  reliable flagger or flag time here, so they are returned in a separate section,
  ranked by battery, labelled unattributed.
`Inspect` is a distinct concept and is excluded.
**Consequence:** Supervisors get one live retrieval queue (currently ~165:
32 Collect + 92 Service On Site + 67 Admin Dock) instead of manually parsing a
WhatsApp channel. Note: the queue counts **all** `ADMIN_DOCKED` (67), whereas the
legacy-mirroring "Admin Dock" tab (D14) counts `ADMIN_DOCKED AND station_id IS
NULL` (9); reconcile if the narrower set is preferred.

## D16 — Trip Watch: the 6-hour recovery report is generated locally
**Context:** Support maintains a "NEW YORK - 6 HOUR REPORT" (WhatsApp): active
rentals over 6h bucketed NEED TO RECOVER vs NO ACTION REQUIRED, with bike code,
customer email, and trip age. Every field was verified derivable from the local
mirror (rentals + customers + bikes); the only human-only inputs are call
outcomes ("went to voicemail") and physical diagnoses.
**Decision:** Generate the report locally every 6 hours at fixed boundaries
(06:00/12:00/18:00/00:00 local) into `trip_reports`/`trip_report_rows`, plus
on-demand regeneration. An ongoing trip = bike `is_in_rental=True` paired with
its most recent ACTIVE rental older than 6h (one row per bike — avoids stale
duplicate ACTIVE rows in the mirror). NEED TO RECOVER = state `INSPECT` or
`COLLECT`. Call outcomes are **local-only annotations**; the legacy API is never
written. `INSPECT` is a third attributed flag (distinct from Collect and
Service On Site) in the flag queue and map.
**Consequence:** The WhatsApp report is replaced by a live local one with
identical formatting ("Copy as WhatsApp"), and nothing is hidden: the local
report is comprehensive (~300 long trips) where the WhatsApp one is a
human-triaged subset (~30). The rentals sync-lag fix backfills event-referenced
rentals missing locally (max 3 bikes/cycle, 1h cooldown, 3 attempts per rental).

## D17 — Map mirrors the legacy filter module; positions refresh on demand
**Context:** The legacy dashboard map plots exactly the bikes matching a
service-state filter (e.g. "Showing 41" for Collect) with live positions,
because it *is* the source. JOCO OS's map blended four flag types (126 dots)
and its undocked positions could trail up to 24h — the bulk legacy endpoint
carries no position, so positions only update via the event stream.
**Decision:** The Live Map gets legacy-style per-state filter checkboxes
(Collect, Inspect, Service On Site, Admin Dock) with counts and a
"Showing N" label — defaulting to Collect + Inspect. A "Refresh positions"
button issues bounded per-bike detail GETs (`/vehicles/{id}`, read-only) for
undocked flagged bikes, stalest first — capped at 40 per call with a 60s
cooldown. Docked bikes are skipped: their dot is the dock's coordinates and
cannot drift. The detail GET also refreshes state and battery for those bikes.
**Consequence:** Dots correspond one-to-one with the bikes a supervisor
expects for the active filter, at legacy-level freshness, without hammering
legacy (≤40 GETs per manual refresh; the hourly full sync remains the
background safety net).

## D18 — Same-origin API + map view modes, station toggle, search
**Context:** The frontend hardcoded `http://localhost:8000/api/v1` in three
files, so any browser other than the developer's own machine loaded a data-less
shell (`localhost` = the viewer's device). Also, the map mixed ~40 station
dock-count chips with bike dots and had no whole-fleet view, making it feel
less precise than the legacy map (whose zoomed-out view is cluster aggregates).
**Decision:** The frontend calls **same-origin relative `/api/v1`** everywhere
(dev: Vite `/api` proxy; prod: FastAPI serving the built frontend). The map has
a **Flagged/Fleet view toggle** (Fleet = all ~2,055 bikes in slate, clustered —
mirroring the legacy bubble view), **station chips default OFF** with a toggle,
**bike-ID search** that flies to the bike (auto-switching to Fleet view for
non-flagged bikes), and **auto position-refresh on map open** (the bounded
D17 refresh; backend cooldown prevents hammering). FIT ALL now fits the bounds
of the shown bikes.
**Consequence:** The app is deployable behind any host/proxy with zero code
changes, and the map reads like legacy's while keeping per-bike precision and
freshness tooling.

## D19 — "Admin Dock" tab mirrors legacy's full admin-docked set
**Context:** Legacy has two separate views: the **"Dock Status: Admin docked"**
filter (all admin-docked bikes, currently 55) and the **"Misplaced bikes"**
list (the stationless subset, ~8). Our Admin Dock tab implemented only the
latter (`ADMIN_DOCKED AND station_id IS NULL`, D14), so it showed 8 while
legacy's filter showed 55.
**Decision:** `GET /api/v1/fleet/misplaced` returns **all** bikes with
`legacy_dock_status == ADMIN_DOCKED`, carrying `misplaced: true` for the
stationless subset. The tab defaults to "All admin docked" (matching legacy's
count exactly) with a "No station" toggle + badge for the misplaced subset;
cards show service state, lock state (immobilizer), and odometer like legacy's
columns.
**Consequence:** Counts match legacy 55 = 55, and the stationless misplaced
set remains visible as a flagged subset rather than replacing the tab.

## D20 — Users directory replaces the Repairs tab
**Context:** Legacy's Users page (57,952 customers) shows ID, Name, Email,
Phone, Home Branch, verification badges and status. Our Customer table only
held first/last/email from rental upserts, and the cockpit's Repairs tab was
unused (0 tickets).
**Decision:** Removed the Repairs tab from the UI (backend maintenance
endpoints remain). Customers are now synced from `/dashboard/customers`:
a newest-updated delta each incremental cycle plus a cursor backfill
(10 pages/hour) in full_sync. The Customer model gained phone, account_status,
suspension_reason, email/phone/identity verification, identity verification
status, home branch, partner, outstanding debt, registered/first-rental/
last-login timestamps. `GET /api/v1/users` serves search (name/email/phone/id),
status filter, pagination, and — beyond legacy — per-user rental counts and
last-rental time.
**Consequence:** Supervisors get a searchable user directory with richer
context (rental history, debt, suspensions) than legacy's flat table. Legacy
remains read-only; note `suspensionReason` arrives as a dict and is coerced.

## D21 — Derived insight layer (the race-strategy pivot)
**Context:** JOCO OS was ~70% "better display of legacy" and ~30% novel. To
provide decision value legacy structurally cannot (no second source of truth,
no prediction, no accountability trail), we added a derived layer that computes
on top of the mirror.
**Decision:** New service `app/services/insights.py` rebuilds three snapshot
tables on a schedule (bike insights/SLA every 90s, station forecasts every
~6 min; on-demand via `POST /api/v1/insights/refresh`), so the read path is a
cheap SELECT:
- **Pillar 1 — Bike State Estimator** (`bike_insights`): believed state
  (FLAGGED_*/IN_TRANSIT/RENTABLE/DOCKED_UNRENTABLE/LOST_SUSPECT/ABANDONED_SUSPECT/
  IDLE_UNDOCKED/OFFLINE) with confidence, evidence chain and prior-state change
  tracking. LOST requires corroborating evidence (offline >24h AND zero battery
  or stale GPS), not just a quiet IoT module.
- **Pillar 2 — SLA & accountability** (`flag_sla`): per open flag, `opened_at`
  from the service-state event, age vs SLA (Collect 24h / Service On Site 48h /
  Inspect 72h / Admin Dock 96h), breach/critical (2×) and human action counts.
- **Pillar 3 — Station forecasting** (`station_forecasts`): hour-of-week demand
  curve from 28d of rentals + current stock → 12h projected rentable,
  stockout/overcapacity timestamps (only for stations with >=5 historical flows,
  and only as *transitions*; already-low is reported separately), with a
  confidence from history volume.
- **Pillar 4 — Anomaly/health**: per-bike health score + anomaly codes
  (dock disputes, IoT offline, battery zero, unlock failures, contradictions)
  and a fleet stream-health check (24h event volume vs 7d baseline).
- **Pillar 5 — Replay**: `/api/v1/replay` timeline (with GPS) for any bike or
  station over a 1h–14d window.
**Consequence:** Supervisors get believed-state-with-confidence, SLA breach
tracking, stockout predictions hours ahead, anomaly triage and event replay —
none of which legacy can express. Everything still derives from the read-only
mirror; snapshots (not per-request computes) keep it cheap (full recompute
approx 1.3s). UI: the 🧠 Ops Intel tab with five sub-views.

## D22 — Dispatch routes rendered in the field team's Slack format
**Context:** Supervisors hand-type routes into `#fieldteam-routes` in a compact
human format (`Route: @Name` / vehicle line / `• W14 SOS (1)` / `• E27 SOS (2)` /
`• TEEWXB` / `• E30 check`). Our CVRP manifest was machine-shaped
(STEP/ACTION/TARGET/VAN LOAD), so sending a route meant manual translation.
**Decision:** `app/services/route_text.py` renders any manifest into that exact
format: station short labels derived from the legacy station name
(`Icon Pkg: W 29 St, 11th Ave & 10th Ave` → `W29&11`, matching what supervisors
already type), `SOS (n)` for deploys, bare bike code for collections, `<code> check`
for inspect-on-site, and a vehicle line with `(empty)` / `(n on board)`. The
optimizer response now carries `slack_route`; the Route modal shows it in an
editable mono pane with **Copy for Slack**, plus an optional **Send to channel**
via `POST /api/v1/dispatch/slack-route` (needs `SLACK_BOT_TOKEN` +
`SLACK_ROUTES_CHANNEL`; returns a clear hint otherwise).
**Consequence:** Route dispatch becomes copy-one-thing-and-paste, or one click
when a Slack bot is configured. Slack is written to; the legacy fleet API is
never touched.

## D23 — Customers/users backfill pages by `updatedAt`, not `id`
**Context:** `GET /dashboard/customers` defaults to an id-desc keyset whose
`cursor` dead-ends at the first id gap: it returns an empty page with
`hasMore=false` even though older customers exist (verified: `cursor=90000`
→ 0 rows while `cursor=20000`/`5000` → 200 rows). The old id-cursor backfill
therefore stopped early and reported DONE, so the Users section only ever held
a fraction of the directory. Its cursor write was also not committed.
**Decision:** Sweep the directory ordered by `sort=updatedAt,desc`, where
`nextCursor` is the last row id and pagination is gap-free. `_set_state` for the
cursor/`DONE` commits with each page (state key `customers_backfill_cursor_v2`;
the old id cursor is abandoned). The sweep runs bounded pages both inside
`incremental_sync` (`CUSTOMERS_BACKFILL_PAGES_PER_CYCLE`) and `full_sync`
(`CUSTOMERS_BACKFILL_PAGES`), and can be forced via
`POST /api/v1/admin/sync-customers-backfill?pages=N[&restart=true]`.
**Consequence:** The Users directory converges to the full legacy set without
manual intervention; re-walking is idempotent (upsert). Legacy stays read-only.

## D24 — Bike trail lives inside the Activity tab, sharing a cursor with the log
**Context:** Legacy exposes a per-bike Logs map (trail + scrubber), but as a
separate report whose rows are disconnected from the map. Pillar 5
(`/api/v1/replay`) already returned a timeline with positions, but only as a
table. Supervisors investigate a bike in the asset drawer's Activity tab, and
the LIVE RADAR live map must stay untouched.
**Decision:** Promote replay into a visual trail *inside* the Activity tab so
the map and the event log share one cursor — clicking a log row or a chapter
scrubs the map, and playing the trail moves the marker. New endpoint
`GET /api/v1/vehicles/{bike_id}/trail?hours=|from_ts&to_ts` derives everything
from `fleet_events`: haversine speeds rejecting >50 km/h as GPS noise, line
segments broken at gaps (>30 min or implausible jumps), parked chapters (>=4 min
within 60 m) plus major lifecycle events, decimated to ~700 points, and a
summary (distance, top/avg speed, moving/stopped, stops, gaps).
**Consequence:** One screen answers "where was this bike and what was it doing"
without leaving the drawer. Docked bikes honestly show a single point; GPS gaps
are drawn dotted rather than as a lying straight line; battery is current-only
(the mirror has no historical per-point battery). The live map is unchanged.

## D25 — Trail renders from rental geometry, not sparse event pings
**Context:** D24's trail read only `fleet_events.pos`. A quiet bike had ~20 GPS
fixes over 7 days, so the map was mostly dotted lines and the summary was junk
(7.67 km / 41 m). Meanwhile the dense geometry was already mirrored in
`rental_tracks.polyline` (141k rows) and unused.
**Decision:** `app/services/trail.py` is the single trail engine. It decodes the
Google-encoded rental polylines and interpolates timestamps across each rental
by cumulative distance, merges them with event GPS for inter-rental moves,
dedupes, then Douglas–Peucker-simplifies (2 m) per contiguous segment. GPS spikes
above 40 km/h *within one rental* are dropped as outliers instead of breaking the
line; the line only breaks on real discontinuities (>30 min or >5 km). Steps
below 2 km/h don't count toward distance/moving time. When a window has no GPS,
the response still carries the last known position (latest track end → latest
positioned event → bike record) plus a `suggested_hours` window, so the map is
never a dead end. Duplicate events (twin `eventId`s ~5 ms apart, same
type+message) are collapsed to one row in `/vehicles/{id}/activity` and chapters.
**Consequence:** A quiet bike's 7-week view goes from 20 to ~2,800 points:
seamless solid trails, station-labelled dock/park chapters, no duplicate log
rows. Distance is faithful to geometry; moving time / avg speed are model-derived
because the polyline carries no per-point timestamps. Battery stays current-only.

## D26 — Retrieve/verify queue + honest "failed" vs "empty" states
**Context:** The Collects drawer under-reported (27 of 40 COLLECT bikes): it
built attribution only from `fleet_events` (14-day retention), and the day/night
filter (`isDaytime(undefined)`/`isNighttime(undefined)` both false) hid every
unattributed bike. The shift windows also left 18:00–19:00 and 05:00–06:00
unclassified. Separately, every drawer tab rendered its empty message on a
*failed* fetch, so a stopped backend looked like "no rentals / no activity".
**Decision:**
- `/api/v1/fleet/collect-events` attributes **COLLECT + INSPECT** (LOST is
  derived locally and usually has no event) and returns `flag_type`.
- The drawer's universe is the live set — **COLLECT + LOST + INSPECT** — and is
  never filtered by event presence. Unattributed rows render a `time unknown`
  badge and stay visible under both shift filters, so nothing silently vanishes.
- Shift windows are **complementary**: Day 06:00–19:00, Night 19:00–06:00 local.
  The header closes the arithmetic: `shown · total · day · night · undated`.
- Asset-drawer tabs (Rentals/Activity/Damages) and the bike trail distinguish a
  failed fetch (**"Fetch failed" + Retry**) from a genuinely empty result.
**Consequence:** Queue counts are the DB truth, no bike disappears, and a down
backend says so instead of pretending the data doesn't exist. Still open:
persisting `flagged_at`/`flagged_by` locally so attribution survives the 14-day
event retention (28 of 76 rows are undated today).

## D27 — Ops analytics router + honest active-rental count + telemetry capture
**Context:** `GET /rentals/feed` computed `active_count` from the 50-row page,
so the cockpit showed "Live rentals 50" while the DB held ~2,800 ACTIVE rows.
The bulk dashboard feed omits `iotBatteryPct` (0 of 2,055 bikes populated), and
there was no utilisation/reliability view for supervisors.
**Decision:** New `app/routers/ops.py` (first slice of breaking up `main.py`):
- `/ops/battery-eta` — ride-time-remaining from `estimated_range_km` + live
  speed (parked bikes fall back to 15 km/h and are labelled `moving: false`).
- `/ops/bike-trends/{id}` — week-over-week command failures and `fail_rate`.
- `/ops/economics` — utilisation (rental minutes ÷ available time), distance and
  idle-bike counts. The mirror has no price fields, so value is utilisation, not
  revenue; negative legacy distances are clamped with `abs`.
- `/metrics` — Prometheus text (fleet composition, active rentals, event lag).
`/rentals/feed` now returns the true `active_count` (COUNT query) plus the page
count. `LegacyFleetSyncer.sync_vehicle_details_sweep` refreshes `/vehicles/{id}`
for a bounded rotating slice (active + flagged first) to populate
`iot_battery_pct`/live position — network fetch outside the write lock, apply
inside it. `tests/unit` adds pytest coverage for the pure helpers.
**Consequence:** Supervisors see real counts, per-bike reliability trends,
utilisation rankings and battery ETA, and the `iotBatteryPct` gap is closing
instead of being permanently empty.

## D28 — Distance validated at the sync layer; insights endpoints split into a router
**Context:** legacy `distanceMeters` is unreliable — 908 rentals negative and
7,065 reporting >50 km inside a single rental (8.2M km), roughly doubling the
distance/utilisation aggregates. `main.py` had also grown past 2,400 lines with
the insights block inline.
**Decision:** `sane_distance_meters()` rejects negative distances and any whose
implied average speed exceeds 40 km/h (or >30 km with no duration) — storing
NULL rather than a lie. It runs in `_upsert_one_rental`, and the same rule was
applied once to existing rows. Separately, the insights/replay endpoints moved
to `app/routers/insights.py`, joining `routers/ops.py`; `main.py` keeps the
syncer loops and the remaining BFF routes.
**Consequence:** distance and utilisation aggregates are trustworthy again (avg
rental 20.2 km, negatives 0), NULL now reads as "unknown" instead of fake data,
and `main.py` is 254 lines smaller. `/ops/economics` also filters to sane
per-rental distances as defence in depth.

## D29 — Admin, rentals and vehicles routers extracted; shared API state module
**Context:** `main.py` still held every BFF route; `routers/insights.py` and
`routers/ops.py` were the first slices. Routers cannot import `app.main` (it
imports them), so shared globals (response cache, SSE subscribers, full-sync
state, serializers) needed a home.
**Decision:** Added `app/services/api_shared.py` holding `RESPONSE_CACHE` +
`cache_get/cache_set/cache_clear`, `subscribers` + `broadcast_event`,
`FULL_SYNC_STATE` + `run_full_sync`, and `serialize_rental/serialize_damage`;
`main.py` imports them under its existing private aliases so no call sites
changed. Then extracted:
- `routers/admin.py` — 10 admin sync / full-sync / recompute endpoints
- `routers/rentals.py` — live feed, paged list, detail, per-bike history
- `routers/vehicles.py` — fleet list, detail, activity, damages, trail
  (`main` re-imports `get_vehicles` for the cache warmer)
**Consequence:** `main.py` keeps shrinking, shared mutable state is one module
instead of scattered globals, and every moved route was smoke-tested (HTTP 200).
Still in `main.py`: stations, fleet/flag/audit, users, dispatch, ingress and the
syncer loops — the next extraction candidates.

## D30 — Stations, fleet and audit routers extracted
**Context:** `main.py` still held the station, fleet-triage and audit routes, and
the station payload builders (`_build_bike_index`, `_build_station_payload`) were
shared by both station and fleet code, so they couldn't simply move into one
router.
**Decision:** Moved the builders to `app/services/station_payloads.py`
(`build_bike_index`, `build_station_payload`; `main` keeps private aliases), then
extracted routers: `stations.py` (stations, station detail, docks summary,
branches), `fleet.py` (misplaced, rentable summary, collect events, flag queue +
refresh-positions, trip watch ×3, low-battery events) and `audit.py` (summary,
findings, run, per-bike). `main` re-imports `get_all_stations_bff`,
`get_misplaced_bikes`, `get_rentable_summary`, `get_collect_events`,
`get_flag_queue`, `get_low_battery_events` and `get_audit_summary` for its cache
warmer. Missing imports surfaced by smoke-testing were added (`re`, `StationPort`,
`StationGeofence`, `SpatialIntelligenceEngine`, `get_trip_report_history`).
**Consequence:** 20/20 moved and adjacent routes return HTTP 200; routers now
cover admin, audit, fleet, insights, ops, parity, rentals, station_logs,
stations and vehicles. `main.py` retains users, dispatch, ingress, maintenance,
the write endpoints, the SSE stream and the background loops.

## D31 — Trail marker freshness, window overlap, and UTC display
**Context:** Three separate defects made the bike trail look "not updating":
(a) the drawer's *last known position* preferred the latest rental-track end
(bike 3238: Sep 29 00:18) over the bike row's newer position; (b) the rental
query filtered only `started_at` into the window, so in-progress or multi-day
rentals were dropped entirely; (c) `BikeTrail` and the drawer's Activity rows
rendered naive-UTC timestamps with `new Date()` — no `Z` — so UTC was shown as
if it were local (4h off here).
**Decision:**
- `build_bike_trail` now takes `last_position` as the **freshest** of: last
  window point, latest rental-track end (30d), latest positioned event (30d),
  and the bike row (`last_online` → `updated_at`). The "jump to last activity"
  suggestion keys off **trail sources only**, so it still appears when the
  position is fresh but the window holds no trail.
- Rentals are selected by **window overlap** (`started_at <= until` AND
  (`ended_at IS NULL` OR `ended_at >= since - 2h`)), and track points are clipped
  to `[since, until]`.
- Frontend timestamps go through `parseUtc` (appends `Z` for naive stamps) in
  `BikeTrail` and the drawer's Activity rows, matching the rest of the app.
**Consequence:** Markers stop looking frozen, a ride that starts before a window
still contributes its in-window portion, and times display in local time. Verified
on bike 3238: marker moved from Sep 29 00:18 → Sep 29 08:45 (local), and the 24h
empty state now reads correctly with a working "Show last activity (7d)".

## D32 — DB-backed integration tests + telemetry sweep tuning
**Context:** Only pure-function unit tests existed; nothing exercised the real
schema/queries, so the page-capped `active_count`, the stale trail marker and
insane distances were all found by hand. Separately, the detail sweep (D27)
rotated a single lane, so while a large `iotBatteryPct` backlog existed,
active/flagged positions stopped refreshing entirely.
**Decision:**
- Added `pytest.ini` with `testpaths = tests/unit tests/integration`, so the
  destructive `tests/*_test.py` harnesses are never collected by `pytest`.
- Integration fixtures create a fresh temp SQLite schema per test and clear the
  router caches around each test. 13 integration tests cover the trail
  (geometry, window overlap, freshest-position), ops (distance filtering, idle
  bikes, battery ETA), the rentals feed (`active_count` = true total) and the
  detail sweep (backlog rotation, retired skip).
- The sweep now runs **two lanes every cycle**: half the budget backfills bikes
  with no `iotBatteryPct` (own cursor), the rest rotates active/flagged bikes for
  fresh positions. Retired/defleeted bikes are skipped; when there is no priority
  set the backlog takes the whole budget (rotation would just re-hit filled bikes).
- `/metrics` exposes `joco_iot_battery_coverage_ratio` and
  `joco_iot_battery_missing`.
**Consequence:** `pytest` now catches regressions in these paths (24 tests), and
telemetry coverage climbs while active/flagged positions stay fresh — observed
two cursors advancing simultaneously with coverage rising in the live DB.

## D33 — Replay resolves bike codes; undocked cadence; mirror staleness SLO
**Context:** (a) Ops Intel Replay returned 0 events for a bike code: it filtered
`fleet_events.entity_id == "36FUQP"` while the column stores the numeric bike id
(90 events under id 2991). (b) Undocked, non-flagged bikes were absent from the
detail-sweep priority pool, so their positions went stale. (c) The roadmap asked
for a "≤N s behind legacy" SLO that did not exist.
**Decision:**
- `GET /replay` resolves a non-numeric `entity_id` to a bike by name
  (case-insensitive) and returns `resolved` / `resolved_from`; an unknown code
  returns `resolved:false` rather than a silent empty list. The UI placeholder is
  "Bike code (36FUQP) or ID" and it shows "No bike found" when unresolved.
- The detail sweep prioritises **undocked** bikes (`dock_status` null or not
  DOCKED/DOCKED_UNASSIGNED), ordered **stalest-first** by `last_online`, so the
  worst positions refresh first. Retired/defleeted bikes are excluded from both
  lanes (a bug the new tests caught — the rotation lane was refreshing a RETIRED
  bike).
- `/audit/summary` gains a `slo` block: target 900s, `coverage_pct` (share of the
  fleet synced within target), `avg_lag_seconds`, `max_lag_seconds`,
  `event_stream_lag_seconds`, `meeting_target`. `/metrics` adds
  `joco_undocked_stale_positions`.
**Consequence:** Replay works with the codes operators actually see; undocked
positions refresh worst-first; and the mirror reports a concrete staleness number
(observed live: **99.8% coverage, event-stream lag ~42s, avg detail lag ~18min**).

## D34 — Station rentable count attributes by port claim, not dock state
**Context:** A station drawer showed "Rentable Units 5 / 14" where legacy showed
"Available Vehicles 11 / 14". The dock states matched legacy exactly (7 occupied,
7 vacant), so it was not staleness. `build_bike_index` attributed a bike to a
station only when its port reported `state == "OCCUPIED"`; legacy counts every
bike whose dock claim (`bikes.port_id → station_ports.id`) points at the station.
The dock `state` feed lags the bike feed, so bikes that had just docked (or whose
dock state had not caught up) were dropped — undercounting the station.
**Decision:** Attribute a bike to the station that owns its port regardless of the
port's reported state (dedup by port; dock telemetry `station_ports.vehicle_id`
still wins when present). This follows the existing rule in AGENTS ("station
attribution is by `bikes.port_id → station_ports.id`, never the legacy stationId
guess") — the OCCUPIED-only restriction was an extra heuristic that conflicted
with it. Effective rentable may now exceed occupied docks for a station, matching
legacy, and `reconciliation.delta_hardware_vs_business` can go negative.
**Consequence:** Station 397 went 5 → 9 (legacy 11); system-wide effective
rentable 324 → 376 against 1004 occupied docks. Verified with `?refresh=true` that
the gap was semantic, not stale dock state.
