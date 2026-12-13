from functools import lru_cache
from json import loads
from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: Literal["development", "production", "test"] = "production"
    database_url: str = ""
    jwt_secret: str = Field(default="", repr=False)
    llm_base_url: str = ""
    llm_api_key: str = Field(default="", repr=False)
    llm_model: str = ""
    llm_fallback_model: str | None = None
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=list)
    jwt_expire_seconds: int = Field(default=3600, gt=0)
    auth_rate_limit_per_ip: int = Field(default=30, gt=0)
    auth_rate_limit_per_email: int = Field(default=8, gt=0)
    auth_rate_limit_window_seconds: int = Field(default=60, gt=0)
    playwright_sandbox: bool = False
    playwright_executable_path: str | None = None
    fetch_connect_timeout: float = Field(default=5, gt=0)
    fetch_read_timeout: float = Field(default=20, gt=0)
    fetch_max_bytes: int = Field(default=5242880, gt=0)
    worker_poll_seconds: float = Field(default=5, gt=0)
    worker_stale_lock_seconds: int = Field(default=600, gt=0)
    playwright_concurrency: int = Field(default=1, gt=0)
    demo_enabled: bool = False
    demo_internal_base_url: str = "http://api:8000"
    email_provider: Literal["none", "resend", "smtp"] = "none"
    resend_api_key: str | None = Field(default=None, repr=False)
    resend_from: str = "Website Change Tracker <onboarding@resend.dev>"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = Field(default=None, repr=False)
    smtp_from: str | None = None
    webhook_signing_secret: str | None = Field(default=None, repr=False)
    log_level: str = "INFO"

    @field_validator("llm_fallback_model", "playwright_executable_path")
    @classmethod
    def optional_setting(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_origins(cls, value):
        if isinstance(value, str):
            if value.lstrip().startswith("["):
                return loads(value)
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @model_validator(mode="after")
    def configure_environment(self) -> "Settings":
        if self.app_env in {"development", "test"}:
            self.database_url = self.database_url or "sqlite:///./tracker.db"
            self.jwt_secret = self.jwt_secret or "development-only-insecure-jwt-secret"
            self.llm_base_url = self.llm_base_url or "http://localhost:11434/v1"
            self.llm_api_key = self.llm_api_key or "development"
            self.llm_model = self.llm_model or "llama3.2"
        missing = [
            field.upper()
            for field in ("database_url", "jwt_secret", "llm_base_url", "llm_api_key", "llm_model")
            if not getattr(self, field)
        ]
        if self.email_provider == "resend" and not self.resend_api_key:
            missing.append("RESEND_API_KEY")
        if self.email_provider == "smtp":
            missing.extend(field.upper() for field in ("smtp_host", "smtp_from") if not getattr(self, field))
        if missing:
            raise ValueError("Missing settings: " + ", ".join(missing))
        if len(self.jwt_secret.encode()) < 32:
            raise ValueError("JWT_SECRET must be at least 32 bytes")
        if self.app_env == "production":
            if self.database_url.split(":", 1)[0].split("+", 1)[0] not in {"postgresql", "postgres"}:
                raise ValueError("DATABASE_URL must use PostgreSQL in production")
            if self.jwt_secret == "development-only-insecure-jwt-secret":
                raise ValueError("JWT_SECRET must be changed for production")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
