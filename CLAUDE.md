# CLAUDE.md

This repo's canonical agent guide is [`AGENTS.md`](AGENTS.md) — read it first,
then [`docs/internal/HANDOFF.md`](docs/internal/HANDOFF.md) for current state.

## Non-negotiables (repeat)

1. **The legacy Jocofleet cloud is READ-ONLY.** Only `GET`. Never mutate it.
   `app/services/writeback_adapter.py` is permanently dead — never use it.
2. **Local state is supreme** — syncs must not overwrite mechanic pins, admin
   locks, or supervisor overrides.
3. **Async SQLAlchemy only.**
4. **No secrets in code** — env only (`.env` is gitignored).
5. **No code comments** unless explicitly requested.

## Verify before done

```bash
venv/bin/python -m py_compile app/main.py app/services/*.py
venv/bin/python -c "from app.main import app; print('IMPORT_OK')"
cd frontend && npm run lint && npm run build
```

Full docs: [`ARCHITECTURE.md`](ARCHITECTURE.md) · [`docs/CODEBASE.md`](docs/CODEBASE.md)
· [`docs/API.md`](docs/API.md) · [`docs/OPERATIONS.md`](docs/OPERATIONS.md)
· [`DECISIONS.md`](DECISIONS.md) · [`ROADMAP.md`](ROADMAP.md) · [`SECURITY.md`](SECURITY.md)
