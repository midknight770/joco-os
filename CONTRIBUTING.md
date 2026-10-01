# Contributing

## Setup

```bash
# backend
python -m venv venv
venv/bin/pip install -r requirements.txt
cp .env.example .env      # fill in legacy credentials + secrets

# frontend
cd frontend && npm install
```

## Before you open a PR

- `venv/bin/python -m py_compile app/main.py app/services/*.py`
- `venv/bin/python -c "from app.main import app; print('IMPORT_OK')"`
- `cd frontend && npm run lint && npm run build`
- Update docs affected by your change (see below).

## Ground rules

1. **Legacy is read-only.** Only `GET`. See [`SECURITY.md`](SECURITY.md).
2. **Local state is supreme** — never let a sync overwrite a local override.
3. **Async SQLAlchemy only.**
4. **No code comments** unless explicitly requested.
5. **No secrets in code** — env only.

## Where a change goes

- New endpoint → `app/main.py` (keep read-only vs legacy).
- Sync behaviour → `app/services/legacy_syncer.py`.
- Rentability → `app/services/reconciler.py`.
- Audit rules → `app/services/audit.py`.
- UI / KPI / drawer → `frontend/src/App.jsx` + `frontend/src/components/`.

## Documentation duties

| If you change… | Update… |
|----------------|---------|
| A field's meaning or a rule | `DECISIONS.md` |
| Sync cadence / env vars | `docs/OPERATIONS.md`, `.env.example` |
| An endpoint | `docs/API.md` |
| File layout | `docs/CODEBASE.md` |
| Session/state | `docs/internal/HANDOFF.md` |

## Commit style

Concise imperative subject; explain the "why" in the body. Do not commit the
database, `.env`, logs, or `node_modules`.
