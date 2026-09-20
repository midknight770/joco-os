# JOCO OS — Frontend

React 19 + Vite + MapLibre cockpit for the JOCO OS fleet control tower. It talks
to the FastAPI backend at `http://localhost:8000/api/v1` and receives live
updates over SSE (`/stream`).

## Run

```bash
npm install
npm run dev
```

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev` | Vite dev server |
| `npm run lint` | oxlint (must be 0 errors) |
| `npm run build` | Production build |
| `npm run preview` | Preview the build |

## Structure

- `src/App.jsx` — cockpit shell: KPI strip, tabs, data fetching, drawer state.
- `src/components/LiveFleetMap.jsx` — MapLibre globe with station markers.
- `src/components/*Drawer.jsx` — asset telemetry, collects, low-battery,
  unconfirmed-rentable, audit, discrepancies.
- `src/utils/geo.js` — shared map snapshot + Google Maps/Street View links.

## Notes

- All data is read-only from the API; the backend mirrors the legacy cloud.
- Keep components dark, data-dense, and consistent with existing drawers
  (model new ones on `CollectsDrawer.jsx`).
