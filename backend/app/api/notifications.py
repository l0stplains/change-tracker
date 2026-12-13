from uuid import UUID

from fastapi import APIRouter, BackgroundTasks
from sqlalchemy import func, select, update

from app.api.common import PageParams, owned
from app.core.database import DB
from app.core.errors import APIError, commit
from app.core.security import CurrentUser
from app.core.ssrf import validate_url
from app.models import Notification, User
from app.schemas import (
    Notification as NotificationView, NotificationSettings, NotificationSettingsPatch, Page,
    QueuedNotification, ReadPatch, ReadResult, TestNotification, UnreadCount,
)
from app.services.notifier import channel_configured, email_provider_configured, send_test_notification

router = APIRouter(tags=["notifications"])


@router.get("/notifications")
def list_notifications(db: DB, user: CurrentUser, page: PageParams,
                       unread_only: bool = False) -> Page[NotificationView]:
    query = select(Notification).where(Notification.user_id == user.id)
    if unread_only:
        query = query.where(Notification.is_read.is_(False))
    rows, cursor = page.fetch(db, query, Notification.created_at, Notification.id)
    return Page(items=[NotificationView.model_validate(item) for (item,) in rows], next_cursor=cursor)


@router.get("/notifications/unread-count")
def unread_count(db: DB, user: CurrentUser) -> UnreadCount:
    count = db.scalar(select(func.count()).select_from(Notification).where(
        Notification.user_id == user.id, Notification.is_read.is_(False),
    ))
    return UnreadCount(count=count or 0)


@router.patch("/notifications/{notification_id}/read")
def mark_read(notification_id: UUID, payload: ReadPatch, db: DB, user: CurrentUser) -> ReadResult:
    notification = owned(db, Notification, notification_id, user.id)
    notification.is_read = payload.is_read
    commit(db)
    return ReadResult(id=notification.id, is_read=notification.is_read)


def notification_settings_view(preferences: dict) -> NotificationSettings:
    return NotificationSettings.model_validate({
        **preferences, "email_provider_configured": email_provider_configured(),
    })


@router.get("/settings/notifications")
def get_settings_view(user: CurrentUser) -> NotificationSettings:
    return notification_settings_view(user.notification_settings)


@router.patch("/settings/notifications")
def patch_settings(payload: NotificationSettingsPatch, db: DB, user: CurrentUser) -> NotificationSettings:
    updates = payload.model_dump(exclude_unset=True)
    if payload.webhook_url is not None:
        validate_url(payload.webhook_url, allow_demo=False)
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(User).where(User.id == user.id).values(notification_settings=User.notification_settings))
    db.refresh(user, attribute_names=["notification_settings"], with_for_update=True)
    settings = notification_settings_view({**user.notification_settings, **updates})
    user.notification_settings = settings.model_dump(exclude={"email_provider_configured"})
    commit(db)
    return settings


@router.post("/settings/notifications/test", status_code=202)
def test_notification(payload: TestNotification, user: CurrentUser, tasks: BackgroundTasks) -> QueuedNotification:
    if not channel_configured(user, payload.channel):
        raise APIError(422, "channel_unconfigured", "Configure the notification channel before testing it.")
    if payload.channel == "webhook":
        validate_url(user.notification_settings["webhook_url"], allow_demo=False)
    tasks.add_task(send_test_notification, user, payload.channel)
    return QueuedNotification()
