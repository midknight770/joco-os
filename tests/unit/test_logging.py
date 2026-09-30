"""Unit tests for structured logging and request correlation."""
import json
import logging

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.observability import (
    JsonFormatter,
    RequestIdFilter,
    RequestLogMiddleware,
    TextFormatter,
    request_id_var,
)


def make_record(msg="hi", level=logging.INFO, **extra):
    record = logging.LogRecord("joco.test", level, __file__, 10, msg, None, None)
    for key, value in extra.items():
        setattr(record, key, value)
    return record


def test_json_formatter_includes_request_id_and_extras():
    token = request_id_var.set("abc123")
    try:
        record = make_record("request", method="GET", path="/x", status_code=200, duration_ms=1.5)
        RequestIdFilter().filter(record)
        out = json.loads(JsonFormatter().format(record))
    finally:
        request_id_var.reset(token)

    assert out["msg"] == "request"
    assert out["level"] == "INFO"
    assert out["request_id"] == "abc123"
    assert out["method"] == "GET"
    assert out["path"] == "/x"
    assert out["status_code"] == 200
    assert out["duration_ms"] == 1.5


def test_json_formatter_omits_empty_request_id():
    record = make_record("plain")
    RequestIdFilter().filter(record)
    out = json.loads(JsonFormatter().format(record))
    assert "request_id" not in out


def test_request_id_filter_reads_contextvar():
    token = request_id_var.set("ctx1")
    record = make_record("x")
    try:
        RequestIdFilter().filter(record)
    finally:
        request_id_var.reset(token)
    assert record.request_id == "ctx1"


def test_text_formatter_renders_extras():
    record = make_record("hello", status_code=201)
    RequestIdFilter().filter(record)
    line = TextFormatter().format(record)
    assert "hello" in line
    assert "status_code=201" in line


def test_middleware_echoes_request_id():
    app = FastAPI()
    app.add_middleware(RequestLogMiddleware)

    @app.get("/ping")
    def ping():
        return {"ok": True}

    client = TestClient(app)

    generated = client.get("/ping")
    assert generated.status_code == 200
    assert generated.headers.get("X-Request-ID")

    echoed = client.get("/ping", headers={"X-Request-ID": "fixed123"})
    assert echoed.headers["X-Request-ID"] == "fixed123"
