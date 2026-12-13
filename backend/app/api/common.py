from base64 import b64decode, urlsafe_b64encode
from binascii import Error as Base64Error
from datetime import datetime
from typing import Annotated, TypeVar
from uuid import UUID

from fastapi import Depends, Query
from sqlalchemy import String, and_, or_, select, type_coerce, update
from sqlalchemy.orm import Session

from app.core.database import utc_now
from app.core.errors import APIError
from app.models import ChangeEvent, CheckRun, Monitor

T = TypeVar("T")


def owned(db: Session, model: type[T], resource_id: UUID, user_id: UUID) -> T:
    resource = db.scalar(select(model).where(model.id == resource_id, model.user_id == user_id))
    if resource is None:
        raise APIError(404, "not_found", "Resource not found.")
    return resource


class Pagination:
    def __init__(self, limit: Annotated[int, Query(ge=1, le=100)] = 25,
                 cursor: Annotated[str | None, Query(max_length=256)] = None):
        self.limit = limit
        self.cursor = cursor

    def fetch(self, db: Session, statement, timestamp, identifier):
        # SQLite stores server-generated timestamps without fractional seconds.
        sqlite = db.get_bind().dialect.name == "sqlite"
        key = type_coerce(timestamp, String) if sqlite else timestamp
        if self.cursor is not None:
            try:
                decoded = b64decode(self.cursor, altchars=b"-_", validate=True).decode()
                raw_time, raw_id = decoded.split("|")
                when = datetime.fromisoformat(raw_time)
                if sqlite and when.isoformat(sep=" ", timespec="microseconds" if "." in raw_time else "seconds") != raw_time:
                    raise ValueError("Invalid timestamp")
                if not sqlite and when.utcoffset() is None:
                    raise ValueError("Missing timezone")
                item_id = UUID(raw_id)
            except (ValueError, Base64Error) as exc:
                raise APIError(422, "invalid_cursor", "The pagination cursor is invalid.") from exc
            boundary = raw_time if sqlite else when
            statement = statement.where(or_(key < boundary, and_(key == boundary, identifier < item_id)))
        rows = db.execute(
            statement.add_columns(key.label("cursor_time"), identifier.label("cursor_id")).order_by(timestamp.desc(), identifier.desc()).limit(self.limit + 1)
        ).all()
        next_cursor = None
        if len(rows) > self.limit:
            rows = rows[:self.limit]
            when, item_id = rows[-1][-2:]
            next_cursor = urlsafe_b64encode(f"{when}|{item_id}".encode()).decode()
        return [row[:-2] for row in rows], next_cursor


PageParams = Annotated[Pagination, Depends()]


def lock_monitor(db: Session, monitor_id: UUID, user_id: UUID) -> Monitor:
    criteria = (Monitor.id == monitor_id, Monitor.user_id == user_id)
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(Monitor).where(*criteria).values(updated_at=Monitor.updated_at))
    monitor = db.scalar(select(Monitor).where(*criteria).with_for_update())
    if monitor is None:
        raise APIError(404, "not_found", "Resource not found.")
    return monitor


def enqueue_run(db: Session, monitor: Monitor, *, change: ChangeEvent | None = None) -> CheckRun:
    # All producers serialize queue admission on the parent monitor row.
    active = db.execute(select(CheckRun.id, CheckRun.triggered_by).where(
        CheckRun.monitor_id == monitor.id, CheckRun.status.in_(("queued", "running")),
    ).order_by(CheckRun.created_at, CheckRun.id).limit(1)).one_or_none()
    if active is not None:
        raise APIError(
            409, "active_run_exists", "The monitor already has a queued or running check.",
            details={"active_run_id": str(active.id), "triggered_by": active.triggered_by},
        )
    if change is not None and change.id is None:
        db.add(change)
        db.flush()
    run = CheckRun(monitor_id=monitor.id, status="queued", change_event_id=change.id if change else None,
                   created_at=utc_now(), triggered_by="retry" if change is not None else "manual")
    db.add(run)
    return run
