from pydantic_settings import BaseSettings
from typing import Optional

class Settings(BaseSettings):
    ENVIRONMENT: str = "production"
    DATABASE_URL: str = "sqlite+aiosqlite:///./joco_fleet.db"
    HUMAN_AUDIT_TTL_HOURS: int = 4

    # Security & Auth Tokens
    REQUIRE_AUTH_IN_DEV: bool = False
    JWT_SECRET_KEY: Optional[str] = None
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_HOURS: int = 12
    MASTER_API_KEY: Optional[str] = None
    FIELD_RELAY_API_KEY: Optional[str] = None

    # External APIs & Syncer
    LLM_PROVIDER: str = "GEMINI"
    GEMINI_API_KEY: Optional[str] = None
    OPENAI_API_KEY: Optional[str] = None
    LLM_TIMEOUT_SECONDS: float = 2.5

    LEGACY_API_BASE: str = "https://api.jocofleet.com/api"
    LEGACY_AUTH_TOKEN: Optional[str] = None
    LEGACY_REFRESH_TOKEN: Optional[str] = None 
    LEGACY_SYNC_ENABLED: bool = False
    LEGACY_SYNC_INTERVAL_SECONDS: int = 30
    FULL_SYNC_INTERVAL_MINUTES: int = 60
    ACTIVE_RENTAL_SYNC_MAX_BIKES: int = 10
    VEHICLE_DETAIL_SYNC_PER_CYCLE: int = 12
    EVENT_STREAM_MAX_LOOKBACK_HOURS: int = 6
    EVENT_STREAM_PAGE_SIZE: int = 500
    EVENT_STREAM_MAX_PAGES: int = 40
    FLEET_EVENT_RETENTION_DAYS: int = 14
    RENTAL_RETENTION_DAYS: int = 90

    # Rentals ingestion
    RENTAL_BACKFILL_DAYS: int = 30
    RENTAL_TRACK_RETENTION_DAYS: int = 30
    RENTAL_SYNC_PAGE_SIZE: int = 100

    # Field-team Slack route posting (optional; copy-to-clipboard works without it)
    SLACK_BOT_TOKEN: Optional[str] = None
    SLACK_ROUTES_CHANNEL: Optional[str] = None

    class Config:
        env_file = ".env"
        extra = "allow"

settings = Settings()