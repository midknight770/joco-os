"""DB-backed integration fixtures.

Each test gets a fresh temporary SQLite file with the real schema, so tests
exercise the real models/queries without touching joco_fleet.db. Caches in the
routers are cleared around every test so cached responses never leak across.
"""
import os
import sys
import tempfile

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.models  # noqa: F401  (register tables on Base.metadata)
from app.database import Base

sys.path.insert(0, os.path.dirname(__file__))


@pytest_asyncio.fixture
async def db():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    Session = async_sessionmaker(engine, expire_on_commit=False)
    async with Session() as session:
        yield session
    await engine.dispose()
    try:
        os.unlink(path)
    except OSError:
        pass


@pytest.fixture(autouse=True)
def clear_caches():
    from app.services import api_shared
    from app.routers import ops, parity

    def _clear():
        api_shared.RESPONSE_CACHE.clear()
        ops._CACHE.clear()
        parity._CACHE.clear()

    _clear()
    yield
    _clear()
