from uuid import UUID

from fastapi import APIRouter
from sqlalchemy import select, update
from sqlalchemy.orm import Session, joinedload

from app.api.common import PageParams, enqueue_run, lock_monitor, owned
from app.core.database import DB
from app.core.errors import APIError, commit
from app.core.security import CurrentUser
from app.models import ChangeEvent, Monitor
from app.schemas import AnalysisRetry, ChangeDetail, ChangeSummary, Empty, MarkAllRead, Page, ReadPatch, ReadResult, UpdatedCount, Verdict

router = APIRouter(prefix="/changes", tags=["changes"])


def change_query(user_id: UUID):
    return select(ChangeEvent).join(ChangeEvent.monitor).where(Monitor.user_id == user_id)


def owned_change(db: Session, change_id: UUID, user_id: UUID) -> ChangeEvent:
    change = db.scalar(change_query(user_id).where(ChangeEvent.id == change_id))
    if change is None:
        raise APIError(404, "not_found", "Resource not found.")
    return change


@router.get("")
def list_changes(db: DB, user: CurrentUser, page: PageParams, verdict: Verdict | None = None,
                 monitor_id: UUID | None = None, unread_only: bool = False) -> Page[ChangeSummary]:
    query = change_query(user.id).options(joinedload(ChangeEvent.monitor))
    if verdict is not None:
        query = query.where(ChangeEvent.verdict == verdict)
    if monitor_id is not None:
        owned(db, Monitor, monitor_id, user.id)
        query = query.where(ChangeEvent.monitor_id == monitor_id)
    if unread_only:
        query = query.where(ChangeEvent.is_read.is_(False))
    rows, cursor = page.fetch(db, query, ChangeEvent.created_at, ChangeEvent.id)
    return Page(items=[ChangeSummary.model_validate(change) for (change,) in rows], next_cursor=cursor)


@router.post("/mark-all-read")
def mark_all_read(payload: MarkAllRead, db: DB, user: CurrentUser) -> UpdatedCount:
    monitors = select(Monitor.id).where(Monitor.user_id == user.id)
    if payload.monitor_id is not None:
        owned(db, Monitor, payload.monitor_id, user.id)
        monitors = monitors.where(Monitor.id == payload.monitor_id)
    result = db.execute(update(ChangeEvent).where(
        ChangeEvent.monitor_id.in_(monitors), ChangeEvent.is_read.is_(False),
    ).values(is_read=True))
    commit(db)
    return UpdatedCount(updated_count=result.rowcount)


@router.get("/{change_id}")
def get_change(change_id: UUID, db: DB, user: CurrentUser) -> ChangeDetail:
    return ChangeDetail.model_validate(owned_change(db, change_id, user.id))


@router.patch("/{change_id}/read")
def mark_read(change_id: UUID, payload: ReadPatch, db: DB, user: CurrentUser) -> ReadResult:
    change = owned_change(db, change_id, user.id)
    change.is_read = payload.is_read
    commit(db)
    return ReadResult(id=change.id, is_read=change.is_read)


@router.post("/{change_id}/retry-analysis", status_code=202)
def retry_analysis(change_id: UUID, db: DB, user: CurrentUser, payload: Empty | None = None) -> AnalysisRetry:
    monitor_id = db.scalar(change_query(user.id).with_only_columns(ChangeEvent.monitor_id).where(ChangeEvent.id == change_id))
    if monitor_id is None:
        raise APIError(404, "not_found", "Resource not found.")
    monitor = lock_monitor(db, monitor_id, user.id)
    change = owned_change(db, change_id, user.id)
    if change.llm_status != "failed":
        raise APIError(409, "analysis_not_failed", "Only failed analyses can be retried.")
    run = enqueue_run(db, monitor, change_event_id=change.id)
    change.llm_status = "pending"
    change.llm_error = None
    commit(db)
    return AnalysisRetry(run_id=run.id, change_event_id=change.id)
