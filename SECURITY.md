# Security

## 1. The read-only legacy invariant

The legacy Jocofleet cloud (`https://api.jocofleet.com`) is a **read-only data
source**. JOCO OS must only ever issue `GET` requests to it.

- Never send `PUT` / `POST` / `PATCH` / `DELETE` that change remote state.
- `app/services/writeback_adapter.py` is **permanently disabled dead code** —
  never import, call, or expose it.
- Never add reverse-sync, write-back, or retry-to-legacy jobs.
- If a task appears to need a legacy write, **stop and ask**.

Local state changes (pins, locks, overrides, tickets) are written to the local
SQLite database only.

## 2. Secrets

- Secrets have **no defaults in code**. `JWT_SECRET_KEY`, `MASTER_API_KEY`, and
  `FIELD_RELAY_API_KEY` must come from the environment or `.env`.
- `.env` is **gitignored**; `.env.example` documents the required keys with blank
  values.
- The database (`*.db`), logs, and `venv/` are gitignored.
- Never print secret values in logs, errors, or responses.

## 3. Authentication & authorization

- Supported: `X-API-Key` (master / field-relay) and JWT bearer tokens.
- **Current gap:** `REQUIRE_AUTH_IN_DEV=false` returns a dev admin when no
  credentials are supplied. This is acceptable for a private internal tool but
  **must be changed before any multi-user or public deployment.**
- `require_role(...)` exists but is not yet applied to routes. Enforcing RBAC is
  the top P1 item in `ROADMAP.md`.

## 4. Network / CORS

- CORS is currently `allow_origins=["*"]` with credentials. **Tighten this** to
  the known frontend origin(s) before exposing the API beyond localhost.

## 5. Sensitive data

- The local DB contains fleet telemetry and, in `customers` / `rentals` /
  `vehicle_damages`, limited customer PII (name, email). Treat the DB as
  sensitive: never commit it, never expose it unauthenticated.

## 6. Reporting

Report suspected issues to the repository owner. Do not open a public issue for
anything that could expose fleet or customer data.
