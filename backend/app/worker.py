from dataclasses import dataclass
from datetime import timedelta
import logging
import signal
from threading import Event
from time import monotonic
from uuid import UUID, uuid4

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, serialize_sqlite_write, utc_now
from app.models import CheckRun, Monitor
from app.services.notifier import deliver_pending_notification
from app.services.pipeline import fail_pending_analysis, fail_run, finish_run, run_monitor_check, run_retry_analysis

logger = logging.getLogger(__name__)
ACTIVE_RUNS = ("queued", "running")


@dataclass(frozen=True)
class Claim:
    monitor_id: UUID
    run_id: UUID
    lock_token: UUID
    triggered_by: str
    change_event_id: UUID | None


def recover_stale_locks(db: Session) -> int:
    now = utc_now()
    cutoff = now - timedelta(seconds=get_settings().worker_stale_lock_seconds)
    with db.begin():
        serialize_sqlite_write(db)
        monitors = db.scalars(
            select(Monitor).where(Monitor.lock_token.is_not(None), Monitor.locked_at < cutoff)
            .with_for_update(skip_locked=True).execution_options(populate_existing=True)
        ).all()
        for monitor in monitors:
            runs = db.scalars(select(CheckRun).where(CheckRun.monitor_id == monitor.id, CheckRun.status == "running")
                              .execution_options(populate_existing=True))
            for run in runs:
                message = "The worker lock expired before the run completed."
                fail_pending_analysis(db, run, message)
                finish_run(monitor, run, "failed", now=now, error_code="stale_lock", error_message=message)
            monitor.lock_token, monitor.locked_at = None, None
    return len(monitors)


def claim_next_run(db: Session) -> Claim | None:
    now = utc_now()
    with db.begin():
        serialize_sqlite_write(db)
        active_runs = (select(CheckRun.id).where(CheckRun.monitor_id == Monitor.id, CheckRun.status.in_(ACTIVE_RUNS))
                       .correlate(Monitor))
        queued_at = (select(CheckRun.created_at).where(CheckRun.monitor_id == Monitor.id, CheckRun.status == "queued")
                     .order_by(CheckRun.created_at).limit(1).correlate(Monitor).scalar_subquery())
        running = active_runs.where(CheckRun.status == "running").exists()
        monitor = db.scalar(
            select(Monitor).where(
                Monitor.lock_token.is_(None),
                or_(and_(queued_at.is_not(None), ~running),
                    and_(Monitor.is_active.is_(True), Monitor.next_check_at <= now, ~active_runs.exists())),
            ).order_by(queued_at.asc().nulls_last(), Monitor.next_check_at, Monitor.id)
            .limit(1).with_for_update(skip_locked=True).execution_options(populate_existing=True)
        )
        if monitor is None:
            return None

        active = db.scalars(select(CheckRun).where(CheckRun.monitor_id == monitor.id, CheckRun.status.in_(ACTIVE_RUNS))
                            .order_by(CheckRun.created_at, CheckRun.id).execution_options(populate_existing=True)).all()
        # A producer can commit while PostgreSQL is selecting and locking the monitor.
        if any(run.status == "running" for run in active):
            return None
        if active:
            run = active[0]
        else:
            if not monitor.is_active or monitor.next_check_at > now:
                return None
            run = CheckRun(monitor_id=monitor.id, status="queued", triggered_by="schedule", created_at=now)
            db.add(run)

        monitor.lock_token = uuid4()
        monitor.locked_at = now
        run.status, run.started_at = "running", now
        db.flush()
        return Claim(monitor.id, run.id, monitor.lock_token, run.triggered_by, run.change_event_id)


def process_claim(db: Session, claim: Claim) -> None:
    try:
        if claim.triggered_by == "retry":
            run_retry_analysis(db, claim.change_event_id, claim.run_id, lock_token=claim.lock_token)
        else:
            run_monitor_check(db, claim.monitor_id, claim.run_id, lock_token=claim.lock_token)
    except Exception:
        db.rollback()
        logger.exception("Check run %s failed unexpectedly", claim.run_id)
        fail_run(db, claim.monitor_id, claim.run_id, claim.lock_token, "internal_error",
                 "The worker could not complete the run.")


def main() -> None:
    settings = get_settings()
    logging.basicConfig(level=settings.log_level)
    stop = Event()

    def stop_worker(_signum, _frame):
        stop.set()

    signal.signal(signal.SIGINT, stop_worker)
    signal.signal(signal.SIGTERM, stop_worker)

    recover_after = 0.0
    while not stop.is_set():
        try:
            with SessionLocal() as db:
                if monotonic() >= recover_after:
                    recover_stale_locks(db)
                    recover_after = monotonic() + settings.worker_poll_seconds
                claim = claim_next_run(db)
                if claim is not None:
                    process_claim(db, claim)
                if not stop.is_set():
                    delivered = deliver_pending_notification(db)
                    if claim is not None or delivered:
                        continue
        except Exception:
            logger.exception("Worker polling failed")
        stop.wait(settings.worker_poll_seconds)


if __name__ == "__main__":
    main()
