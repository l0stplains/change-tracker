from datetime import timedelta
from uuid import UUID

from fastapi import APIRouter, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased, joinedload

from app.api.common import PageParams, enqueue_run, lock_monitor, owned
from app.core.database import DB, utc_now
from app.core.errors import APIError, commit
from app.core.security import CurrentUser
from app.core.ssrf import validate_url
from app.models import ChangeEvent, CheckRun, ContextProfile, Monitor, Snapshot
from app.schemas import (
    AnalysisRetry, Empty, Monitor as MonitorView, MonitorCreate, MonitorPatch, Page, QueuedRun, Run,
    SnapshotContent, SnapshotSummary,
)

router = APIRouter(prefix="/monitors", tags=["monitors"])


def latest_snapshot_id(monitor_id):
    return select(Snapshot.id).where(Snapshot.monitor_id == monitor_id).order_by(Snapshot.version.desc()).limit(1)


def monitor_query():
    latest = aliased(CheckRun)
    latest_id = (select(CheckRun.id).where(CheckRun.monitor_id == Monitor.id)
                 .order_by(CheckRun.created_at.desc(), CheckRun.id.desc()).limit(1).correlate(Monitor))
    latest_snapshot = aliased(Snapshot)
    snapshot_id = latest_snapshot_id(Monitor.id).correlate(Monitor).scalar_subquery()
    return (select(Monitor, latest.status, latest.error_message, latest_snapshot.id, func.length(latest_snapshot.content))
            .options(joinedload(Monitor.context_profile))
            .join_from(Monitor, latest, latest.id == latest_id.scalar_subquery(), isouter=True)
            .join_from(Monitor, latest_snapshot, latest_snapshot.id == snapshot_id, isouter=True)
            .execution_options(populate_existing=True))


def monitor_view(
    monitor: Monitor, status: str | None, error: str | None, snapshot_id: UUID | None, snapshot_chars: int | None,
) -> MonitorView:
    computed = {"last_run_status": status, "last_error_message": error,
                "latest_snapshot_id": snapshot_id, "latest_snapshot_chars": snapshot_chars}
    return MonitorView.model_validate({
        **{field: getattr(monitor, field) for field in MonitorView.model_fields if field not in computed},
        **computed,
    })


def get_view(db: Session, monitor_id: UUID, user_id: UUID) -> MonitorView:
    row = db.execute(monitor_query().where(Monitor.id == monitor_id, Monitor.user_id == user_id)).one_or_none()
    if row is None:
        raise APIError(404, "not_found", "Resource not found.")
    return monitor_view(*row)


@router.get("")
def list_monitors(db: DB, user: CurrentUser, page: PageParams) -> Page[MonitorView]:
    rows, cursor = page.fetch(db, monitor_query().where(Monitor.user_id == user.id), Monitor.created_at, Monitor.id)
    return Page(items=[monitor_view(*row) for row in rows], next_cursor=cursor)


@router.post("", status_code=201)
def create_monitor(payload: MonitorCreate, db: DB, user: CurrentUser) -> MonitorView:
    validate_url(payload.url)
    if payload.context_profile_id is not None:
        owned(db, ContextProfile, payload.context_profile_id, user.id)
    monitor = Monitor(user_id=user.id, next_check_at=utc_now(), **payload.model_dump())
    db.add(monitor)
    commit(db)
    return get_view(db, monitor.id, user.id)


@router.get("/{monitor_id}")
def get_monitor(monitor_id: UUID, db: DB, user: CurrentUser) -> MonitorView:
    return get_view(db, monitor_id, user.id)


@router.patch("/{monitor_id}")
def patch_monitor(monitor_id: UUID, payload: MonitorPatch, db: DB, user: CurrentUser) -> MonitorView:
    monitor = owned(db, Monitor, monitor_id, user.id)
    updates = payload.model_dump(exclude_unset=True)
    if payload.url is not None:
        validate_url(payload.url)
    if payload.context_profile_id is not None:
        owned(db, ContextProfile, payload.context_profile_id, user.id)
    if payload.interval_minutes is not None and payload.interval_minutes != monitor.interval_minutes:
        monitor.next_check_at = utc_now() + timedelta(minutes=payload.interval_minutes)
    for key, value in updates.items():
        setattr(monitor, key, value)
    commit(db)
    return get_view(db, monitor_id, user.id)


@router.delete("/{monitor_id}", status_code=204)
def delete_monitor(monitor_id: UUID, db: DB, user: CurrentUser) -> Response:
    db.delete(owned(db, Monitor, monitor_id, user.id))
    commit(db)
    return Response(status_code=204)


@router.post("/{monitor_id}/pause")
def pause_monitor(monitor_id: UUID, db: DB, user: CurrentUser) -> MonitorView:
    monitor = owned(db, Monitor, monitor_id, user.id)
    monitor.is_active = False
    commit(db)
    return get_view(db, monitor_id, user.id)


@router.post("/{monitor_id}/resume")
def resume_monitor(monitor_id: UUID, db: DB, user: CurrentUser) -> MonitorView:
    monitor = owned(db, Monitor, monitor_id, user.id)
    monitor.is_active = True
    monitor.next_check_at = utc_now()
    commit(db)
    return get_view(db, monitor_id, user.id)


@router.post("/{monitor_id}/check-now", status_code=202)
def check_now(monitor_id: UUID, db: DB, user: CurrentUser, payload: Empty | None = None) -> QueuedRun:
    monitor = lock_monitor(db, monitor_id, user.id)
    run = enqueue_run(db, monitor)
    commit(db)
    return QueuedRun(run_id=run.id)


@router.post("/{monitor_id}/scan-current", status_code=202)
def scan_current(monitor_id: UUID, db: DB, user: CurrentUser, payload: Empty | None = None) -> AnalysisRetry:
    monitor = lock_monitor(db, monitor_id, user.id)
    snapshot_id = db.scalar(latest_snapshot_id(monitor.id))
    if snapshot_id is None:
        raise APIError(409, "no_snapshot_yet", "The monitor needs a snapshot before its current page can be scanned.")
    change = ChangeEvent(
        monitor_id=monitor.id, old_snapshot_id=None, new_snapshot_id=snapshot_id,
        diff_unified="", llm_status="pending", created_at=utc_now(), is_read=False,
    )
    run = enqueue_run(db, monitor, change=change)
    commit(db)
    return AnalysisRetry(run_id=run.id, change_event_id=change.id)


@router.get("/{monitor_id}/runs")
def list_runs(monitor_id: UUID, db: DB, user: CurrentUser, page: PageParams) -> Page[Run]:
    owned(db, Monitor, monitor_id, user.id)
    rows, cursor = page.fetch(db, select(CheckRun).where(CheckRun.monitor_id == monitor_id),
                              CheckRun.created_at, CheckRun.id)
    return Page(items=[Run.model_validate(run) for (run,) in rows], next_cursor=cursor)


@router.get("/{monitor_id}/snapshots")
def list_snapshots(monitor_id: UUID, db: DB, user: CurrentUser, page: PageParams) -> Page[SnapshotSummary]:
    owned(db, Monitor, monitor_id, user.id)
    rows, cursor = page.fetch(db, select(Snapshot).where(Snapshot.monitor_id == monitor_id)
                              .with_only_columns(Snapshot.id, Snapshot.version, Snapshot.content_sha256, Snapshot.fetched_at),
                              Snapshot.fetched_at, Snapshot.id)
    return Page(items=[SnapshotSummary(id=id_, version=version, content_sha256=sha256, fetched_at=fetched_at)
                       for id_, version, sha256, fetched_at in rows], next_cursor=cursor)


@router.get("/{monitor_id}/snapshots/{snapshot_id}")
def get_snapshot(monitor_id: UUID, snapshot_id: UUID, db: DB, user: CurrentUser) -> SnapshotContent:
    snapshot = db.scalar(select(Snapshot).join(Monitor, Monitor.id == Snapshot.monitor_id).where(
        Snapshot.id == snapshot_id, Snapshot.monitor_id == monitor_id, Monitor.user_id == user.id,
    ))
    if snapshot is None:
        raise APIError(404, "not_found", "Resource not found.")
    return SnapshotContent(id=snapshot.id, monitor_id=snapshot.monitor_id, version=snapshot.version,
                           fetched_at=snapshot.fetched_at, content_text=snapshot.content,
                           content_chars=len(snapshot.content))
