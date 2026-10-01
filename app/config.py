from pydantic_settings import BaseSettings
from typing import Optional

class Settings(BaseSettings):
    ENVIRONMENT: str = "production"
    DATABASE_URL: str = "sqlite+aiosqlite:///./joco_fleet.db"
    HUMAN_AUDIT_TTL_HOURS: int = 4

    # Logging / observability
    LOG_LEVEL: str = "INFO"
    LOG_JSON: bool = True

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
    SYNC_FETCH_CONCURRENCY: int = 6
    FLEET_EVENT_RETENTION_DAYS: int = 14
    RENTAL_RETENTION_DAYS: int = 90

    # Drift-audit fleet-pass pacing: cover the whole fleet within this target
    AUDIT_FLEET_PASS_TARGET_HOURS: int = 6
    AUDIT_BIKES_PER_RUN_MAX: int = 300

    # Rentals ingestion
    RENTAL_BACKFILL_DAYS: int = 30
    RENTAL_TRACK_RETENTION_DAYS: int = 30
    RENTAL_SYNC_PAGE_SIZE: int = 100

    # Manual rental-history repair sweep (admin endpoint) — bounded on purpose
    RENTAL_HISTORY_SYNC_ACTIVE_DAYS: int = 3
    RENTAL_HISTORY_SYNC_MAX_BIKES: int = 200

    # Auto-reconcile active rentals when the mirror drifts from legacy by more than this.
    RENTAL_RECONCILE_DRIFT_THRESHOLD: int = 25

    # Background refinement of exact (post-tax) pass-purchase pricing. The catalog
    # estimate is the primary subscription figure; this sweep upgrades it to exact
    # money over time. Bounded per cycle so it never competes with live sync.
    PASS_PRICE_SYNC_PER_CYCLE: int = 10

    # Field-team Slack route posting (optional; copy-to-clipboard works without it)
    SLACK_BOT_TOKEN: Optional[str] = None
    SLACK_ROUTES_CHANNEL: Optional[str] = None

    class Config:
        env_file = ".env"
        extra = "allow"

settings = Settings()