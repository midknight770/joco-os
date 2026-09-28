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
