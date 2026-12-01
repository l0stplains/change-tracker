from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CHAR, REAL, Boolean, CheckConstraint, ForeignKey, Index, Integer, String, Text,
    UniqueConstraint, Uuid, false, func, text, true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base, JSONDocument, UTCDateTime


class Identified:
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)


class Created(Identified):
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), server_default=func.now())


class Updated(Created):
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), server_default=func.now(), onupdate=func.now())


class User(Created, Base):
    __tablename__ = "users"
    email: Mapped[str] = mapped_column(String(320), unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    notification_settings: Mapped[dict] = mapped_column(
        JSONDocument, server_default='{"email_enabled":false,"webhook_url":null}'
    )


class ContextProfile(Updated, Base):
    __tablename__ = "context_profiles"
    __table_args__ = (UniqueConstraint("user_id", "name"),)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    summary: Mapped[str] = mapped_column(Text, server_default="")
    extracted_text: Mapped[str | None] = mapped_column(Text)
    cv_filename: Mapped[str | None] = mapped_column(String(255))
    cv_sha256: Mapped[str | None] = mapped_column(CHAR(64))


class Monitor(Updated, Base):
    __tablename__ = "monitors"
    __table_args__ = (
        CheckConstraint("interval_minutes IN (15,60,360,1440)"),
        CheckConstraint("fetch_mode IN ('auto','http','browser')"),
        Index("monitors_due_idx", "next_check_at", postgresql_where=text("is_active"), sqlite_where=text("is_active")),
        Index("monitors_lock_idx", "locked_at", postgresql_where=text("lock_token IS NOT NULL"),
              sqlite_where=text("lock_token IS NOT NULL")),
    )
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    context_profile_id: Mapped[UUID | None] = mapped_column(ForeignKey("context_profiles.id", ondelete="SET NULL"))
    url: Mapped[str] = mapped_column(Text)
    display_name: Mapped[str] = mapped_column(String(160))
    preference_prompt: Mapped[str] = mapped_column(Text)
    interval_minutes: Mapped[int] = mapped_column(Integer)
    fetch_mode: Mapped[str] = mapped_column(String(10), server_default="auto")
    css_selector: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=true())
    next_check_at: Mapped[datetime] = mapped_column(UTCDateTime(), server_default=func.now())
    last_checked_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    lock_token: Mapped[UUID | None] = mapped_column(Uuid)
    locked_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    consecutive_failures: Mapped[int] = mapped_column(Integer, server_default=text("0"))

    context_profile: Mapped[ContextProfile | None] = relationship()

    @property
    def context_profile_name(self) -> str | None:
        return self.context_profile.name if self.context_profile else None


class Snapshot(Identified, Base):
    __tablename__ = "snapshots"
    monitor_id: Mapped[UUID] = mapped_column(ForeignKey("monitors.id", ondelete="CASCADE"))
    version: Mapped[int] = mapped_column(Integer)
    content: Mapped[str] = mapped_column(Text)
    content_sha256: Mapped[str] = mapped_column(CHAR(64))
    fetched_at: Mapped[datetime] = mapped_column(UTCDateTime(), server_default=func.now())
    __table_args__ = (
        UniqueConstraint("monitor_id", "version"),
        Index("snapshots_monitor_time_idx", monitor_id, fetched_at.desc()),
    )


class ChangeEvent(Created, Base):
    __tablename__ = "change_events"
    __table_args__ = (
        CheckConstraint("verdict IN ('priority','low_relevance','info')"),
        CheckConstraint("relevance_score BETWEEN 0 AND 1"),
        CheckConstraint("llm_status IN ('pending','succeeded','failed')"),
        Index("changes_monitor_time_idx", "monitor_id", text("created_at DESC")),
        Index("changes_unread_idx", text("created_at DESC"), postgresql_where=text("NOT is_read"),
              sqlite_where=text("NOT is_read")),
    )
    monitor_id: Mapped[UUID] = mapped_column(ForeignKey("monitors.id", ondelete="CASCADE"))
    old_snapshot_id: Mapped[UUID | None] = mapped_column(ForeignKey("snapshots.id", ondelete="SET NULL"))
    new_snapshot_id: Mapped[UUID] = mapped_column(ForeignKey("snapshots.id", ondelete="CASCADE"))
    verdict: Mapped[str | None] = mapped_column(String(20))
    relevance_score: Mapped[float | None] = mapped_column(REAL)
    headline: Mapped[str | None] = mapped_column(String(240))
    summary: Mapped[str | None] = mapped_column(Text)
    reasoning: Mapped[str | None] = mapped_column(Text)
    supporting_quotes: Mapped[list[dict]] = mapped_column(JSONDocument, server_default=text("'[]'"))
    diff_unified: Mapped[str] = mapped_column(Text)
    llm_status: Mapped[str] = mapped_column(String(10))
    llm_error: Mapped[str | None] = mapped_column(Text)
    is_read: Mapped[bool] = mapped_column(Boolean, server_default=false())

    monitor: Mapped[Monitor] = relationship()
    old_snapshot: Mapped[Snapshot | None] = relationship(foreign_keys=[old_snapshot_id])
    new_snapshot: Mapped[Snapshot] = relationship(foreign_keys=[new_snapshot_id])

    @property
    def monitor_name(self) -> str:
        return self.monitor.display_name

    @property
    def monitor_url(self) -> str:
        return self.monitor.url


class CheckRun(Created, Base):
    __tablename__ = "check_runs"
    __table_args__ = (
        CheckConstraint("status IN ('queued','running','unchanged','baseline','changed','failed')"),
        CheckConstraint("triggered_by IN ('schedule','manual','retry')"),
        Index("runs_monitor_time_idx", "monitor_id", text("created_at DESC")),
        Index("runs_active_idx", "status", "created_at", postgresql_where=text("status IN ('queued','running')"),
              sqlite_where=text("status IN ('queued','running')")),
    )
    monitor_id: Mapped[UUID] = mapped_column(ForeignKey("monitors.id", ondelete="CASCADE"))
    status: Mapped[str] = mapped_column(String(20))
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    error_code: Mapped[str | None] = mapped_column(String(80))
    error_message: Mapped[str | None] = mapped_column(Text)
    http_status: Mapped[int | None] = mapped_column(Integer)
    snapshot_id: Mapped[UUID | None] = mapped_column(ForeignKey("snapshots.id", ondelete="SET NULL"))
    change_event_id: Mapped[UUID | None] = mapped_column(ForeignKey("change_events.id", ondelete="SET NULL"))
    triggered_by: Mapped[str] = mapped_column(String(12))


class Notification(Created, Base):
    __tablename__ = "notifications"
    __table_args__ = (
        CheckConstraint("channel IN ('in_app','email','webhook')"),
        CheckConstraint("status IN ('pending','sent','failed')"),
        UniqueConstraint("change_event_id", "channel"),
        Index("notifications_user_time_idx", "user_id", text("created_at DESC")),
        Index("notifications_unread_idx", "user_id", postgresql_where=text("NOT is_read"),
              sqlite_where=text("NOT is_read")),
    )
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    change_event_id: Mapped[UUID] = mapped_column(ForeignKey("change_events.id", ondelete="CASCADE"))
    channel: Mapped[str] = mapped_column(String(12))
    status: Mapped[str] = mapped_column(String(12))
    is_read: Mapped[bool] = mapped_column(Boolean, server_default=false())
    error: Mapped[str | None] = mapped_column(Text)
    sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
