from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session
from soupsieve import SelectorSyntaxError

from app.core.database import serialize_sqlite_write, utc_now
from app.models import ChangeEvent, CheckRun, Monitor, Snapshot
from app.services.cleaner import clean_content, clean_non_html, content_hash
from app.services.differ import unified_text_diff
from app.services.fetcher import HTML_CONTENT_TYPES, FetchError, fetch_page
from app.services.llm import AnalysisError, AnalysisInput, analyze_change
from app.services.notifier import deliver_pending_notification, queue_priority_notifications


def finish_run(
    monitor: Monitor, run: CheckRun, status: str, *, now: datetime | None = None,
    error_code: str | None = None, error_message: str | None = None,
) -> None:
    finished_at = now or utc_now()
    run.status, run.finished_at = status, finished_at
    run.error_code, run.error_message = error_code, error_message
    monitor.last_checked_at = finished_at
    monitor.next_check_at = finished_at + timedelta(minutes=monitor.interval_minutes)
    monitor.consecutive_failures = monitor.consecutive_failures + 1 if status == "failed" else 0
    monitor.lock_token, monitor.locked_at = None, None


def lock_running_run(db: Session, monitor_id: UUID, run_id: UUID, lock_token: UUID):
    serialize_sqlite_write(db)
    monitor = db.scalar(
        select(Monitor).where(Monitor.id == monitor_id, Monitor.lock_token == lock_token)
        .with_for_update().execution_options(populate_existing=True)
    )
    if monitor is None:
        return None
    run = db.get(CheckRun, run_id, populate_existing=True)
    if run is None or run.monitor_id != monitor_id or run.status != "running":
        return None
    return monitor, run


def fail_pending_analysis(db: Session, run: CheckRun, message: str) -> None:
    if run.change_event_id is None:
        return
    change = db.get(ChangeEvent, run.change_event_id, populate_existing=True)
    if change is not None and change.llm_status == "pending":
        change.llm_status, change.llm_error = "failed", message


def fail_run(
    db: Session, monitor_id: UUID, run_id: UUID, lock_token: UUID, code: str, message: str,
    http_status: int | None = None,
) -> None:
    with db.begin():
        current = lock_running_run(db, monitor_id, run_id, lock_token)
        if current is not None:
            monitor, run = current
            if http_status is not None:
                run.http_status = http_status
            fail_pending_analysis(db, run, message)
            finish_run(monitor, run, "failed", error_code=code, error_message=message)


def run_monitor_check(
    db: Session, monitor_id: UUID, run_id: UUID, *, lock_token: UUID | None = None,
) -> None:
    with db.begin():
        target = db.execute(
            select(Monitor.url, Monitor.fetch_mode, Monitor.css_selector, Monitor.lock_token)
            .join(CheckRun, CheckRun.monitor_id == Monitor.id)
            .where(Monitor.id == monitor_id, CheckRun.id == run_id, CheckRun.status == "running",
                   CheckRun.triggered_by != "retry", Monitor.lock_token.is_not(None))
        ).one_or_none()
    if target is None or (lock_token is not None and lock_token != target.lock_token):
        return
    lock_token = target.lock_token
    try:
        result = fetch_page(target.url, target.fetch_mode)
        if result.content_type in HTML_CONTENT_TYPES:
            content = clean_content(result.html, target.css_selector)
        else:
            content = clean_non_html(result.html, result.content_type)
    except FetchError as exc:
        fail_run(db, monitor_id, run_id, lock_token, exc.code, str(exc), exc.status)
        return
    except SelectorSyntaxError:
        fail_run(db, monitor_id, run_id, lock_token, "invalid_css_selector",
                 "The monitor's CSS selector is invalid.", result.http_status)
        return

    sha256 = content_hash(content)
    with db.begin():
        previous = db.execute(
            select(Snapshot.id, Snapshot.version, Snapshot.content_sha256, Snapshot.content)
            .where(Snapshot.monitor_id == monitor_id).order_by(Snapshot.version.desc()).limit(1)
        ).one_or_none()
    diff = ""
    if previous is not None and previous.content_sha256 != sha256:
        diff = unified_text_diff(previous.content, content)

    with db.begin():
        current = lock_running_run(db, monitor_id, run_id, lock_token)
        if current is None:
            return
        monitor, run = current
        if run.change_event_id is not None:
            return
        run.http_status = result.http_status
        if previous is not None and previous.content_sha256 == sha256:
            run.snapshot_id = previous.id
            finish_run(monitor, run, "unchanged")
            return

        snapshot = Snapshot(monitor_id=monitor_id, version=previous.version + 1 if previous else 1,
                            content=content, content_sha256=sha256)
        db.add(snapshot)
        db.flush()
        run.snapshot_id = snapshot.id
        if previous is None:
            finish_run(monitor, run, "baseline")
            return

        change = ChangeEvent(
            monitor_id=monitor_id, old_snapshot_id=previous.id, new_snapshot_id=snapshot.id,
            diff_unified=diff, llm_status="pending",
        )
        db.add(change)
        db.flush()
        change_id = run.change_event_id = change.id

    analyze_run(db, monitor_id, run_id, lock_token, change_id)


def run_retry_analysis(
    db: Session, change_event_id: UUID | None, run_id: UUID, *, lock_token: UUID | None = None,
) -> None:
    with db.begin():
        target = db.execute(
            select(Monitor.id, Monitor.lock_token).join(CheckRun, CheckRun.monitor_id == Monitor.id)
            .where(CheckRun.id == run_id, CheckRun.status == "running", CheckRun.triggered_by == "retry",
                   CheckRun.change_event_id == change_event_id, Monitor.lock_token.is_not(None))
        ).one_or_none()
    if target is None or (lock_token is not None and lock_token != target.lock_token):
        return
    if change_event_id is None:
        fail_run(db, target.id, run_id, target.lock_token, "change_not_found", "The change event no longer exists.")
        return
    analyze_run(db, target.id, run_id, target.lock_token, change_event_id)


def analyze_run(db: Session, monitor_id: UUID, run_id: UUID, lock_token: UUID, change_id: UUID) -> None:
    with db.begin():
        change = db.get(ChangeEvent, change_id, populate_existing=True)
        data = None
        if change is not None and change.monitor_id == monitor_id and change.llm_status == "pending":
            monitor = change.monitor
            profile = monitor.context_profile
            context = ""
            if profile is not None and profile.user_id == monitor.user_id:
                context = "\n\n".join(filter(None, (profile.summary, profile.extracted_text)))
            data = AnalysisInput(monitor.preference_prompt, context, change.diff_unified, change.new_snapshot.content)

    if data is None:
        fail_run(db, monitor_id, run_id, lock_token, "analysis_unavailable", "The change is unavailable for analysis.")
        return

    analysis = None
    error = None
    try:
        analysis = analyze_change(data)
    except AnalysisError as exc:
        error = str(exc)

    priority = analysis is not None and analysis.verdict == "priority"
    with db.begin():
        current = lock_running_run(db, monitor_id, run_id, lock_token)
        if current is None:
            return
        monitor, run = current
        change = db.get(ChangeEvent, change_id, populate_existing=True)
        if analysis is None:
            change.llm_status, change.llm_error = "failed", error
        else:
            for field, value in analysis.model_dump().items():
                setattr(change, field, value)
            change.llm_status, change.llm_error = "succeeded", None
            if priority:
                queue_priority_notifications(db, change)
        if error and run.triggered_by == "retry":
            finish_run(monitor, run, "failed", error_code="llm_failed", error_message=error)
        else:
            finish_run(monitor, run, "changed")

    if priority:
        while deliver_pending_notification(db, change_id):
            pass
