# Trip Watch + INSPECT flag + rentals sync-lag fix

## 1. Flag model — add INSPECT (backend + frontend) ✅
- [x] `app/main.py`: `FLAG_TARGET_STATES` + `FLAG_LABELS` add INSPECT; `get_flag_queue` service_flags loop + summary count
- [x] `frontend/src/App.jsx`: flaggedVehicles filter adds INSPECT
- [x] `frontend/src/components/LiveFleetMap.jsx`: FLAG_COLORS + LEGEND add Inspect (#38BDF8)
- [x] `frontend/src/components/FlagQueueDrawer.jsx`: FLAG_META add Inspect
- [x] `DECISIONS.md`: D16 entry

## 2. Trip Watch (local-only 6h report) ✅
- [x] `app/models.py`: TripReport + TripReportRow tables
- [x] `app/services/trip_watch.py`: generation + WhatsApp text formatter
- [x] `app/main.py`: scheduler (06:00/12:00/18:00/00:00 local + bootstrap), GET/POST/PATCH endpoints
- [x] `frontend/src/components/TripWatchDrawer.jsx`: new drawer w/ annotations + copy-as-WhatsApp
- [x] `frontend/src/App.jsx`: fetch + KPI tile + drawer wiring

## 3. Rentals sync-lag fix ✅
- [x] `app/services/legacy_syncer.py`: detect missing rentalIds from event payloads → targeted backfill (max 3 bikes/cycle, 1h cooldown, give-up after 3 attempts)

## 4. Verify ✅
- [x] py_compile + app import
- [x] endpoint smoke tests (trip-watch generate/get/annotate, flag-queue shows Inspect)
- [x] npm run lint (0 errors) + npm run build
