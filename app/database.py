# app/database.py
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from sqlalchemy.orm import declarative_base
from sqlalchemy import inspect, text
import os

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./joco_fleet.db")

_engine_kwargs = {"echo": False}
if DATABASE_URL.startswith("sqlite"):
    _engine_kwargs["connect_args"] = {"timeout": 30}

engine = create_async_engine(DATABASE_URL, **_engine_kwargs)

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
            ("start_station_address", "VARCHAR"),
            ("end_station_address", "VARCHAR"),
        ],
        "stations": [
            ("branch_id", "INTEGER"),
            ("branch_name", "VARCHAR"),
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