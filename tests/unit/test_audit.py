"""Unit tests for the drift-audit classification helpers."""
from datetime import datetime

from app.services.audit import _classify, _parse_dt, _norm


def test_parse_dt_handles_iso_with_z():
    assert _parse_dt("2026-01-01T00:00:00Z") == datetime(2026, 1, 1, 0, 0, 0)


def test_parse_dt_handles_naive_iso():
    assert _parse_dt("2026-01-02T03:04:05") == datetime(2026, 1, 2, 3, 4, 5)


def test_parse_dt_returns_none_for_garbage_or_empty():
    assert _parse_dt(None) is None
    assert _parse_dt("") is None
    assert _parse_dt("not-a-date") is None


def test_classify_missing_timestamps_is_stale():
    ts = datetime(2026, 1, 1)
    assert _classify(None, ts) == "STALE"
    assert _classify(ts, None) == "STALE"
    assert _classify(None, None) == "STALE"


def test_classify_behind_legacy_is_stale():
    assert _classify(datetime(2026, 1, 1), datetime(2026, 1, 2)) == "STALE"


def test_classify_caught_up_and_disagreeing_is_drift():
    assert _classify(datetime(2026, 1, 2), datetime(2026, 1, 2)) == "DRIFT"
    assert _classify(datetime(2026, 1, 3), datetime(2026, 1, 2)) == "DRIFT"


def test_norm_stringifies_or_preserves_none():
    assert _norm(None) is None
    assert _norm(5) == "5"
    assert _norm("x") == "x"
