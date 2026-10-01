# Pull request

## What does this change?

<!-- One or two sentences. Link the issue: "Closes #123". -->

## Type

- [ ] Bug fix
- [ ] New feature
- [ ] Performance / reliability
- [ ] Refactor
- [ ] Docs / tooling

## Checklist

- [ ] The legacy Jocofleet cloud remains **read-only** (GET only; no write-back).
- [ ] Local state (pins, locks, supervisor overrides) is never overwritten by sync.
- [ ] `ruff check app tests` passes.
- [ ] `python -c "from app.main import app; print('IMPORT_OK')"` succeeds.
- [ ] `pytest` passes.
- [ ] `cd frontend && npm run lint && npm run build` passes (if the UI changed).
- [ ] No secrets, `.env`, or customer PII are included in this PR.
- [ ] `DECISIONS.md` updated if a field's meaning or a core rule changed.

## Screenshots / notes

<!-- For UI changes, drop a before/after. Redact any customer PII. -->
