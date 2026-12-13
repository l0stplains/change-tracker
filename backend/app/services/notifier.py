from dataclasses import dataclass, field
from email.message import EmailMessage
import hmac
import json
import logging
import smtplib
import ssl
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import serialize_sqlite_write, utc_now
from app.core.errors import APIError
from app.core.ssrf import PinnedTransport
from app.models import ChangeEvent, Notification, User

logger = logging.getLogger(__name__)
DELIVERY_TIMEOUT = 10


class DeliveryError(Exception):
    pass


@dataclass(frozen=True)
class Alert:
    headline: str
    summary: str
    fields: dict = field(default_factory=dict)

    @classmethod
    def from_change(cls, change: ChangeEvent) -> "Alert":
        return cls(change.headline, change.summary, {
            "event": "website_change", "change_event_id": str(change.id),
            "monitor_id": str(change.monitor_id), "monitor_name": change.monitor_name,
            "monitor_url": change.monitor_url, "verdict": change.verdict,
            "relevance_score": change.relevance_score,
        })


def email_provider_configured() -> bool:
    settings = get_settings()
    if settings.email_provider == "resend":
        return bool((settings.resend_api_key or "").strip() and settings.resend_from.strip())
    if settings.email_provider == "smtp":
        return bool((settings.smtp_host or "").strip() and (settings.smtp_from or "").strip()
                    and (not settings.smtp_username or settings.smtp_password))
    return False


def channel_configured(user: User, channel: str) -> bool:
    if channel == "webhook":
        return bool(user.notification_settings.get("webhook_url"))
    return channel == "email" and bool(user.notification_settings.get("email_enabled")) and email_provider_configured()


def send_email(recipient: str, alert: Alert, delivery_id: str | None) -> None:
    settings = get_settings()
    subject = " ".join(alert.headline.split())
    text = alert.summary[:2000]
    if alert.fields.get("monitor_url"):
        text += f"\n\n{alert.fields['monitor_name']}\n{alert.fields['monitor_url']}"
    if settings.email_provider == "resend":
        headers = {"Authorization": f"Bearer {settings.resend_api_key}"}
        if delivery_id:
            headers["Idempotency-Key"] = delivery_id
        with httpx.stream(
            "POST", "https://api.resend.com/emails", headers=headers,
            json={"from": settings.resend_from, "to": [recipient], "subject": subject, "text": text},
            timeout=DELIVERY_TIMEOUT, follow_redirects=False, trust_env=False,
        ) as response:
            response.raise_for_status()
        return

    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = settings.smtp_from, recipient, subject
    message.set_content(text)
    tls = ssl.create_default_context()
    if settings.smtp_port == 465:
        client = smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=DELIVERY_TIMEOUT, context=tls)
    else:
        client = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=DELIVERY_TIMEOUT)
    with client as connection:
        if settings.smtp_port != 465:
            connection.starttls(context=tls)
        if settings.smtp_username:
            connection.login(settings.smtp_username, settings.smtp_password or "")
        connection.send_message(message)


def send_webhook(url: str, alert: Alert, delivery_id: str | None) -> None:
    discord_text = f"{alert.headline}\n{alert.summary}".encode("utf-16-le")[:4000].decode("utf-16-le", errors="ignore")
    payload = {
        **alert.fields, "headline": alert.headline, "summary": alert.summary,
        "content": discord_text, "allowed_mentions": {"parse": []},
    }
    if delivery_id:
        payload["notification_id"] = delivery_id
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    headers = {"Content-Type": "application/json"}
    secret = get_settings().webhook_signing_secret
    if secret:
        headers["X-WCT-Signature"] = hmac.digest(secret.encode(), body, "sha256").hex()

    with httpx.Client(transport=PinnedTransport(url), timeout=DELIVERY_TIMEOUT,
                      trust_env=False, follow_redirects=False) as client:
        with client.stream("POST", url, content=body, headers=headers) as response:
            response.raise_for_status()


def deliver(user: User, channel: str, alert: Alert, delivery_id: str | None = None) -> None:
    if not channel_configured(user, channel):
        raise DeliveryError("The notification channel is unconfigured.")
    try:
        if channel == "email":
            send_email(user.email, alert, delivery_id)
        else:
            send_webhook(user.notification_settings["webhook_url"], alert, delivery_id)
    except APIError as exc:
        raise DeliveryError(str(exc.detail)) from exc
    except (httpx.TimeoutException, TimeoutError) as exc:
        raise DeliveryError("The notification delivery timed out.") from exc
    except httpx.HTTPStatusError as exc:
        raise DeliveryError(f"The notification endpoint returned HTTP {exc.response.status_code}.") from exc
    except smtplib.SMTPResponseException as exc:
        raise DeliveryError(f"The email server returned SMTP {exc.smtp_code}.") from exc
    except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError) as exc:
        raise DeliveryError("The notification could not be delivered.") from exc


def send_test_notification(user: User, channel: str) -> bool:
    alert = Alert("Website Change Tracker test", "Your notification channel is working.", {"event": "test"})
    try:
        deliver(user, channel, alert)
    except DeliveryError as exc:
        logger.warning("Test %s notification failed for user %s: %s", channel, user.id, exc)
        return False
    return True


def queue_priority_notifications(db: Session, change: ChangeEvent) -> None:
    user = db.get(User, change.monitor.user_id)
    existing = {item.channel: item for item in db.scalars(
        select(Notification).where(Notification.change_event_id == change.id)
    )}
    for channel in ("in_app", "email", "webhook"):
        notification = existing.get(channel)
        if notification is None and (channel == "in_app" or channel_configured(user, channel)):
            notification = Notification(user_id=user.id, change_event_id=change.id, channel=channel, status="pending")
            db.add(notification)
        if channel == "in_app" and notification.status != "sent":
            notification.status, notification.sent_at, notification.error = "sent", utc_now(), None


def deliver_pending_notification(db: Session, change_event_id: UUID | None = None) -> bool:
    with db.begin():
        serialize_sqlite_write(db)
        query = select(Notification).where(Notification.status == "pending", Notification.channel != "in_app")
        if change_event_id is not None:
            query = query.where(Notification.change_event_id == change_event_id)
        notification = db.scalar(query.order_by(Notification.created_at, Notification.id).limit(1)
                                 .with_for_update(skip_locked=True))
        if notification is None:
            return False
        user = db.get(User, notification.user_id)
        change = db.get(ChangeEvent, notification.change_event_id)
        try:
            deliver(user, notification.channel, Alert.from_change(change), str(notification.id))
        except DeliveryError as exc:
            notification.status, notification.error = "failed", str(exc)
        else:
            notification.status, notification.sent_at, notification.error = "sent", utc_now(), None
    return True
