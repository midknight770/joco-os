# app/database.py
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from sqlalchemy.orm import declarative_base
from sqlalchemy import inspect, text, event
import asyncio
import os


class ReentrantAsyncLock:
    """Process-wide write lock for SQLite (single-writer). Re-entrant per task,
    so nested write sections in the same coroutine cannot deadlock.

    The underlying ``asyncio.Lock`` is created lazily and rebound whenever the
    running event loop changes: an ``asyncio.Lock`` built at import time (before
    any loop exists) captures the wrong loop on Python 3.9 and raises
    "Future attached to a different loop" the first time it has waiters."""

    def __init__(self):
        self._lock = None
        self._loop = None
        self._owner = None
        self._depth = 0

    def _lock_for_loop(self):
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._lock = asyncio.Lock()
            self._owner = None
            self._depth = 0
        return self._lock

    async def __aenter__(self):
        lock = self._lock_for_loop()
        task = asyncio.current_task()
        if self._owner is task:
            self._depth += 1
            return self
        await lock.acquire()
        self._owner = task
        self._depth = 1
        return self

    async def __aexit__(self, *exc):
        if self._owner is not asyncio.current_task():
            return False
        self._depth -= 1
        if self._depth == 0:
            self._owner = None
            self._lock.release()
        return False


DB_WRITE_LOCK = ReentrantAsyncLock()

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./joco_fleet.db")

_engine_kwargs = {"echo": False}
if DATABASE_URL.startswith("sqlite"):
    _engine_kwargs["connect_args"] = {"timeout": 60}

engine = create_async_engine(DATABASE_URL, **_engine_kwargs)

if DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine.sync_engine, "connect")
    def _sqlite_on_connect(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=60000")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.close()

# CRITICAL: expire_on_commit=False prevents lazy-load errors
AsyncSessionLocal = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False
)

Base = declarative_base()


def _apply_lightweight_migrations(conn):
    insp = inspect(conn)
    table_names = set(insp.get_table_names())

    wanted = {
        "rentals": [
            ("overage_total", "FLOAT"),
            ("pass_base_price", "FLOAT"),
            ("pass_tax_amount", "FLOAT"),
            ("pass_total_paid", "FLOAT"),
            ("pass_price_checked_at", "TIMESTAMP"),
            ("start_station_address", "VARCHAR"),
            ("end_station_address", "VARCHAR"),
        ],
        "stations": [
            ("branch_id", "INTEGER"),
            ("branch_name", "VARCHAR"),
        ],
        "bikes": [
            ("legacy_dock_status", "VARCHAR"),
            ("sync_state", "VARCHAR"),
            ("sync_state_reason", "VARCHAR"),
            ("sync_state_at", "TIMESTAMP"),
        ],
        "station_ports": [
            ("vehicle_id", "INTEGER"),
            ("vehicle_name", "VARCHAR"),
            ("battery_pct", "INTEGER"),
            ("iot_battery_pct", "INTEGER"),
            ("is_charging", "BOOLEAN"),
            ("is_docked", "BOOLEAN"),
            ("last_docked_at", "TIMESTAMP"),
            ("telemetry_updated_at", "TIMESTAMP"),
        ],
        "customers": [
            ("phone", "VARCHAR"),
            ("account_status", "VARCHAR"),
            ("suspension_reason", "VARCHAR"),
            ("suspension_code", "VARCHAR"),
            ("suspension_notes", "TEXT"),
            ("email_verified", "BOOLEAN"),
            ("phone_verified", "BOOLEAN"),
            ("identity_verified", "BOOLEAN"),
            ("identity_verification_status", "VARCHAR"),
            ("home_branch_id", "INTEGER"),
            ("partner_name", "VARCHAR"),
            ("outstanding_debt", "FLOAT"),
            ("date_of_birth", "TIMESTAMP"),
            ("signed_terms", "BOOLEAN"),
            ("received_helmet_vest", "BOOLEAN"),
            ("registration_status", "VARCHAR"),
            ("email_updates", "BOOLEAN"),
            ("text_updates", "BOOLEAN"),
            ("commands_blocked", "BOOLEAN"),
            ("registered_at", "TIMESTAMP"),
            ("first_rental_started_at", "TIMESTAMP"),
            ("last_login", "TIMESTAMP"),
        ],
    }

    for table, columns in wanted.items():
        if table not in table_names:
            continue
        existing = {c["name"] for c in insp.get_columns(table)}
        for name, ddl in columns:
            if name not in existing:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))


async def get_db():
    async with AsyncSessionLocal() as session:
        yield session


async def init_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_apply_lightweight_migrations)