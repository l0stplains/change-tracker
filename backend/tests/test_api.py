import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from hashlib import sha256
from io import BytesIO
from uuid import UUID

import httpx
import jwt
import pytest
from pypdf import PdfReader, PdfWriter
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from app.core.config import get_settings
from app.core.database import get_db
from app.main import MAX_CV_BODY_BYTES
from app.models import ChangeEvent, CheckRun, Monitor, Notification, Snapshot, User

URL = "https://public.example.com/page"


def fail(response, status, code=None):
    assert response.status_code == status, response.text
    payload = response.json()
    assert set(payload) == {"error"}
    assert {"code", "message"} <= payload["error"].keys() <= {"code", "message", "details"}
    if code:
        assert payload["error"]["code"] == code
    return payload["error"]


def create_monitor(client, headers, **kwargs):
    response = client.post("/api/monitors", headers=headers, json={
        "url": URL, "display_name": "Test monitor", "preference_prompt": "Highlight backend roles",
        "interval_minutes": 60, **kwargs,
    })
    assert response.status_code == 201, response.text
    return response.json()


def pdf_bytes(content="Backend engineer with Python"):
    stream = f"BT /F1 12 Tf 24 100 Td ({content}) Tj ET".encode() if content else b""
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream",
    ]
    data = b"%PDF-1.4\n"
    offsets = []
    for index, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{index} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(data)
    data += b"xref\n0 6\n0000000000 65535 f \n"
    data += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    return data + f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


def test_health_and_errors(client):
    assert client.get("/api/health").json() == {"status": "ok", "database": "ok"}
    fail(client.get("/api/unknown"), 404)
    fail(client.put("/api/health"), 405)
    fail(client.get("/api/auth/me"), 401)
    headers = {"Origin": "https://frontend.example.com", "Access-Control-Request-Method": "GET"}
    preflight = client.options("/api/health", headers=headers)
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == headers["Origin"]
    fail(client.options("/api/health", headers={**headers, "Origin": "https://other.example.com"}), 400,
         "cors_rejected")

    class Offline:
        def execute(self, _statement):
            raise OperationalError("SELECT 1", {}, OSError())

    client.app.dependency_overrides[get_db] = Offline
    fail(client.get("/api/health"), 503, "database_unavailable")


def test_auth(client, sessions):
    body = {"email": " User@EXAMPLE.COM ", "password": "correct horse battery staple"}
    response = client.post("/api/auth/register", json=body)
    assert response.status_code == 201, response.text
    result = response.json()
    assert set(result) == {"user", "access_token", "token_type", "expires_in"}
    assert result["token_type"] == "bearer" and result["expires_in"] == 3600
    assert result["user"]["email"] == "user@example.com"
    token = result["access_token"]
    claims = jwt.decode(token, get_settings().jwt_secret, algorithms=["HS256"])
    assert claims["sub"] == result["user"]["id"]
    assert claims["exp"] - claims["iat"] == 3600
    with sessions() as db:
        assert db.get(User, UUID(claims["sub"])).password_hash.startswith("$argon2id$")
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert set(response.json()) == {"id", "email", "created_at"}
    assert response.json()["created_at"].endswith("Z")
    fail(client.post("/api/auth/register", json=body), 409)
    fail(client.post("/api/auth/register", json={**body, "password": "short"}), 422)
    fail(client.post("/api/auth/login", json={**body, "password": "different password"}), 401)
    assert client.post("/api/auth/login", json=body).status_code == 200
    fail(client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}invalid"}), 401)


def test_profiles_and_cv(client, accounts, dns):
    (_, auth), (_, other) = accounts
    response = client.post("/api/profiles", headers=auth, json={"name": "Developer"})
    assert response.status_code == 201
    profile = response.json()
    assert set(profile) == {"id", "name", "summary", "has_cv", "cv_filename", "extracted_text_preview",
                            "extracted_char_count", "monitor_count", "created_at", "updated_at"}
    path = f'/api/profiles/{profile["id"]}'
    assert profile["summary"] == "" and profile["has_cv"] is False
    assert client.get("/api/profiles", headers=other).json() == {"items": []}
    fail(client.get(path, headers=other), 404)
    fail(client.patch(path, headers=other, json={"name": "Hijacked"}), 404)
    fail(client.delete(path, headers=other), 404)
    fail(client.post("/api/profiles", headers=auth, json={"name": "Developer"}), 409)
    assert client.patch(path, headers=auth, json={"summary": "Python"}).json()["summary"] == "Python"
    monitor = create_monitor(client, auth, context_profile_id=profile["id"])
    assert monitor["context_profile_name"] == "Developer"
    assert client.get("/api/profiles", headers=auth).json()["items"][0]["monitor_count"] == 1
    assert client.get(path, headers=auth).json()["monitor_count"] == 1

    cv_path = path + "/cv"
    data = pdf_bytes("Python " * 800)
    files = {"file": ("cv.pdf", data, "application/pdf")}
    fail(client.put(cv_path, headers=other, files=files), 404)
    upload = client.put(cv_path, headers=auth, files=files)
    assert upload.status_code == 200, upload.text
    extracted = upload.json()
    assert extracted["profile"]["has_cv"] and extracted["profile"]["cv_filename"] == "cv.pdf"
    assert extracted["profile"]["extracted_char_count"] > 4000
    assert len(extracted["extracted_text_preview"]) == 4000
    assert client.get(path, headers=auth).json()["extracted_text_preview"] == extracted["extracted_text_preview"]
    assert client.delete(cv_path, headers=auth).json()["extracted_char_count"] == 0
    assert client.delete(path, headers=auth).status_code == 204
    assert client.get(f'/api/monitors/{monitor["id"]}', headers=auth).json()["context_profile_id"] is None


@pytest.mark.parametrize(("data", "media", "status"), [
    (b"invalid", "application/pdf", 422),
    (b"%PDF-1.4\nbroken", "application/pdf", 422),
    (pdf_bytes(""), "application/pdf", 422),
    (pdf_bytes(), "text/plain", 415),
    (b"%PDF-" + b"0" * (5 * 1024 * 1024), "application/pdf", 413),
])
def test_invalid_pdf(client, accounts, data, media, status):
    (_, auth), _ = accounts
    profile = client.post("/api/profiles", headers=auth, json={"name": "PDF test"}).json()
    path = f'/api/profiles/{profile["id"]}/cv'
    fail(client.put(path, headers=auth, files={"file": ("cv.pdf", data, media)}), status)


def test_encrypted_pdf(client, accounts):
    (_, auth), _ = accounts
    profile = client.post("/api/profiles", headers=auth, json={"name": "Encrypted"}).json()
    writer = PdfWriter(clone_from=PdfReader(BytesIO(pdf_bytes())))
    writer.encrypt("secret")
    destination = BytesIO()
    writer.write(destination)
    fail(client.put(f'/api/profiles/{profile["id"]}/cv', headers=auth,
                    files={"file": ("cv.pdf", destination.getvalue(), "application/pdf")}), 422, "invalid_pdf")


def test_monitors(client, accounts, dns):
    (_, auth), (_, other) = accounts
    other_profile = client.post("/api/profiles", headers=other, json={"name": "Private"}).json()
    monitor = create_monitor(client, auth)
    path = f'/api/monitors/{monitor["id"]}'
    assert set(monitor) == {"id", "url", "display_name", "preference_prompt", "interval_minutes",
                            "context_profile_id", "context_profile_name", "fetch_mode", "css_selector",
                            "is_active", "next_check_at", "last_checked_at", "last_run_status",
                            "last_error_message", "latest_snapshot_id", "latest_snapshot_chars",
                            "created_at", "updated_at"}
    assert monitor["is_active"] and monitor["fetch_mode"] == "auto" and monitor["last_run_status"] is None
    assert monitor["latest_snapshot_id"] is None and monitor["latest_snapshot_chars"] is None
    fail(client.patch(path, headers=auth, json={"context_profile_id": other_profile["id"]}), 404)
    fail(client.patch(path, headers=auth, json={"interval_minutes": 20}), 422)
    fail(client.patch(path, headers=auth, json={"display_name": None}), 422)
    patched = client.patch(path, headers=auth, json={"interval_minutes": 15, "display_name": "Updated"}).json()
    assert patched["display_name"] == "Updated"
    assert datetime.fromisoformat(patched["next_check_at"]) > datetime.fromisoformat(monitor["next_check_at"])
    assert client.post(path + "/pause", headers=auth).json()["is_active"] is False
    resumed = client.post(path + "/resume", headers=auth).json()
    assert resumed["is_active"]
    assert datetime.fromisoformat(resumed["next_check_at"]) < datetime.fromisoformat(patched["next_check_at"])
    for subpath in ("", "/runs", "/snapshots"):
        fail(client.get(path + subpath, headers=other), 404)
    fail(client.post(path + "/check-now", headers=other, json={}), 404)
    fail(client.delete(path, headers=other), 404)

    for _ in range(3):
        create_monitor(client, auth)
    seen = []
    cursor = None
    while True:
        params = {"limit": 1, **({"cursor": cursor} if cursor else {})}
        response = client.get("/api/monitors", headers=auth, params=params)
        assert response.status_code == 200, response.text
        page = response.json()
        seen += [item["id"] for item in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
        assert len(seen) <= 4
    assert len(seen) == len(set(seen)) == 4
    fail(client.get("/api/monitors", headers=auth, params={"cursor": "invalid!"}), 422, "invalid_cursor")
    assert client.delete(path, headers=auth).status_code == 204
    fail(client.get(path, headers=auth), 404)


def test_monitor_preference_prompt_length(client, accounts, dns):
    (_, auth), _ = accounts
    max_prompt = "é" * 5000
    monitor = create_monitor(client, auth, preference_prompt=max_prompt)
    path = f'/api/monitors/{monitor["id"]}'
    assert monitor["preference_prompt"] == max_prompt
    over_limit = {"preference_prompt": max_prompt + "x"}
    responses = [
        client.post("/api/monitors", headers=auth, json={
            "url": URL, "display_name": "Too long", "interval_minutes": 15, **over_limit,
        }),
        client.patch(path, headers=auth, json=over_limit),
    ]
    for response in responses:
        error = fail(response, 422, "validation_error")
        assert error["details"]["fields"][0]["location"] == ["body", "preference_prompt"]
    updated = client.patch(path, headers=auth, json={"preference_prompt": "x" * 5000})
    assert updated.status_code == 200 and updated.json()["preference_prompt"] == "x" * 5000


def test_manual_queue_concurrency(client, accounts, dns, sessions):
    (_, auth), _ = accounts
    monitor = create_monitor(client, auth)
    path = f'/api/monitors/{monitor["id"]}'
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post(path + "/check-now", headers=auth, json={}), range(2)))
    assert sorted(response.status_code for response in responses) == [202, 409]
    queued = next(response.json() for response in responses if response.status_code == 202)
    conflict = fail(next(response for response in responses if response.status_code == 409),
                    409, "active_run_exists")
    assert conflict["details"] == {"active_run_id": queued["run_id"], "triggered_by": "manual"}
    runs = client.get(path + "/runs", headers=auth).json()["items"]
    assert len(runs) == 1 and runs[0]["id"] == queued["run_id"]
    assert runs[0]["triggered_by"] == "manual" and runs[0]["status"] == "queued"
    assert client.get(path, headers=auth).json()["last_run_status"] == "queued"
    with sessions.begin() as db:
        run = db.get(CheckRun, UUID(queued["run_id"]))
        run.status, run.error_message = "failed", "Fetch failed"
    assert client.get(path, headers=auth).json()["last_error_message"] == "Fetch failed"
    assert client.post(path + "/check-now", headers=auth, json={}).status_code == 202


@pytest.fixture
def history(client, accounts, dns, sessions):
    (owner_id, auth), (other_id, other) = accounts
    monitor_id = UUID(create_monitor(client, auth)["id"])
    other_monitor_id = UUID(create_monitor(client, other)["id"])

    def seed(db, monitor_id, user_id):
        snapshots = [
            Snapshot(monitor_id=monitor_id, version=index, content=content,
                     content_sha256=sha256(content.encode()).hexdigest())
            for index, content in enumerate(("Original price", "New price", "Original price"), 1)
        ]
        db.add_all(snapshots)
        db.flush()
        priority = ChangeEvent(
            monitor_id=monitor_id, old_snapshot_id=snapshots[0].id, new_snapshot_id=snapshots[1].id,
            verdict="priority", relevance_score=1.0, headline="Price changed", summary="It went down",
            reasoning="Matches preference", diff_unified="-Original price\n+New price",
            supporting_quotes=[{"quote": "New price", "source_excerpt": "New price"}], llm_status="succeeded",
        )
        failed = ChangeEvent(
            monitor_id=monitor_id, old_snapshot_id=snapshots[1].id, new_snapshot_id=snapshots[2].id,
            diff_unified="-New price\n+Original price", llm_status="failed", llm_error="Timeout",
        )
        db.add_all([priority, failed])
        db.flush()
        notification = Notification(user_id=UUID(user_id), change_event_id=priority.id, channel="in_app", status="sent")
        db.add(notification)
        db.flush()
        return priority.id, failed.id, notification.id

    with sessions.begin() as db:
        priority_id, failed_id, notification_id = seed(db, monitor_id, owner_id)
        other_change_id, _, other_notification_id = seed(db, other_monitor_id, other_id)
    return monitor_id, priority_id, failed_id, notification_id, other_monitor_id, other_change_id, other_notification_id


def test_changes_and_cascades(client, accounts, history, sessions):
    (_, auth), (_, other) = accounts
    monitor, priority, failed, _, other_monitor, other_change, _ = history
    header = {"headers": auth}
    query = client.get("/api/changes", params={"monitor_id": str(monitor), "verdict": "priority", "unread_only": True},
                       **header)
    assert [item["id"] for item in query.json()["items"]] == [str(priority)]
    page = client.get("/api/changes", params={"limit": 1}, **header).json()
    next_page = client.get("/api/changes", params={"limit": 1, "cursor": page["next_cursor"]}, **header).json()
    assert {page["items"][0]["id"], next_page["items"][0]["id"]} == {str(priority), str(failed)}
    assert next_page["next_cursor"] is None
    detail = client.get(f"/api/changes/{priority}", **header).json()
    assert detail["monitor_url"] == URL and detail["reasoning"] == "Matches preference"
    assert detail["llm_error"] is None and detail["diff_unified"].startswith("-Original price")
    assert detail["supporting_quotes"] == [{"quote": "New price", "source_excerpt": "New price"}]
    assert set(detail["old_snapshot"]) == {"id", "version", "content", "fetched_at"}
    assert detail["new_snapshot"]["content"] == "New price"
    snapshot_path = f"/api/monitors/{monitor}/snapshots"
    snapshots = client.get(snapshot_path, **header).json()["items"]
    hashes = {item["version"]: item["content_sha256"] for item in snapshots}
    assert hashes[1] == hashes[3] != hashes[2]
    assert all(set(item) == {"id", "version", "content_sha256", "fetched_at"} for item in snapshots)

    fail(client.get(f"/api/changes/{priority}", headers=other), 404)
    fail(client.patch(f"/api/changes/{other_change}/read", json={"is_read": True}, **header), 404)
    fail(client.get("/api/changes", params={"monitor_id": str(other_monitor)}, **header), 404)
    fail(client.post(f"/api/changes/{priority}/retry-analysis", json={}, **header), 409)
    fail(client.post(f"/api/changes/{failed}/retry-analysis", json={}, headers=other), 404)
    read = client.patch(f"/api/changes/{priority}/read", json={"is_read": True}, **header)
    assert read.json() == {"id": str(priority), "is_read": True}
    assert client.post("/api/changes/mark-all-read", json={"monitor_id": str(monitor)}, **header).json() == {"updated_count": 1}
    assert client.get("/api/changes", params={"unread_only": True}, **header).json()["items"] == []
    assert len(client.get("/api/changes", params={"unread_only": True}, headers=other).json()["items"]) == 2

    retry = client.post(f"/api/changes/{failed}/retry-analysis", json={}, **header)
    assert retry.status_code == 202 and retry.json()["change_event_id"] == str(failed)
    assert retry.json()["llm_status"] == "pending"
    state = client.get(f"/api/changes/{failed}", **header).json()
    assert state["llm_status"] == "pending" and state["llm_error"] is None
    fail(client.post(f"/api/changes/{failed}/retry-analysis", json={}, **header), 409)
    run = client.get(f"/api/monitors/{monitor}/runs", **header).json()["items"][0]
    assert run["triggered_by"] == "retry" and run["change_event_id"] == str(failed)
    with sessions() as db:
        assert db.scalar(select(func.count()).select_from(Notification)) == 2

    assert client.delete(f"/api/monitors/{monitor}", **header).status_code == 204
    with sessions() as db:
        assert db.get(Monitor, monitor) is None
        assert db.get(ChangeEvent, priority) is None
        assert db.get(CheckRun, UUID(retry.json()["run_id"])) is None
        assert db.scalar(select(func.count()).select_from(Snapshot)) == 3
        assert db.scalar(select(func.count()).select_from(Notification)) == 1


def test_monitor_snapshot_metadata_and_content_are_scoped_to_owner(client, accounts, history):
    (_, auth), (_, other) = accounts
    monitor, _, _, _, other_monitor, _, _ = history
    path = f"/api/monitors/{monitor}"
    snapshots = client.get(path + "/snapshots", headers=auth).json()["items"]
    latest = next(item for item in snapshots if item["version"] == 3)
    for monitor_view in (
        client.get(path, headers=auth).json(),
        client.get("/api/monitors", headers=auth).json()["items"][0],
    ):
        assert monitor_view["latest_snapshot_id"] == latest["id"]
        assert monitor_view["latest_snapshot_chars"] == len("Original price")

    old = next(item for item in snapshots if item["version"] == 2)
    snapshot_path = f'{path}/snapshots/{old["id"]}'
    detail = client.get(snapshot_path, headers=auth)
    assert detail.status_code == 200
    assert detail.json() == {
        "id": old["id"], "monitor_id": str(monitor), "version": 2, "fetched_at": old["fetched_at"],
        "content_text": "New price", "content_chars": len("New price"),
    }
    fail(client.get(snapshot_path, headers=other), 404)
    fail(client.get(f'/api/monitors/{other_monitor}/snapshots/{old["id"]}', headers=other), 404)
    fail(client.get(f"{path}/snapshots/00000000-0000-0000-0000-000000000000", headers=auth), 404)


def test_notifications(client, accounts, history, dns, monkeypatch):
    monkeypatch.setattr("app.services.notifier.send_webhook", lambda *_: None)
    monkeypatch.setattr("app.services.notifier.send_email", lambda *_: None)
    (_, auth), (_, other) = accounts
    _, _, _, notification, _, _, other_notification = history
    settings = "/api/settings/notifications"
    assert client.get(settings, headers=auth).json() == {
        "email_enabled": False, "webhook_url": None, "email_provider_configured": False,
    }
    fail(client.post(settings + "/test", headers=auth, json={"channel": "webhook"}), 422, "channel_unconfigured")
    fail(client.post(settings + "/test", headers=auth, json={"channel": "in_app"}), 422)
    fail(client.patch(settings, headers=auth, json={"webhook_url": "http://127.0.0.1/"}), 422, "unsafe_url")
    assert client.patch(settings, headers=auth, json={"webhook_url": URL, "email_enabled": True}).json() == {
        "email_enabled": True, "webhook_url": URL, "email_provider_configured": False,
    }
    assert client.get(settings, headers=other).json()["webhook_url"] is None
    assert client.post(settings + "/test", headers=auth, json={"channel": "webhook"}).json() == {"status": "queued"}
    fail(client.post(settings + "/test", headers=auth, json={"channel": "email"}), 422, "channel_unconfigured")
    monkeypatch.setattr(get_settings(), "email_provider", "resend")
    monkeypatch.setattr(get_settings(), "resend_api_key", "test-key")
    assert client.post(settings + "/test", headers=auth, json={"channel": "email"}).status_code == 202
    assert client.patch(settings, headers=auth, json={"webhook_url": None}).json() == {
        "email_enabled": True, "webhook_url": None, "email_provider_configured": True,
    }
    notifications = "/api/notifications"
    item = client.get(notifications, headers=auth).json()["items"][0]
    assert set(item) == {"id", "change_event_id", "channel", "status", "is_read", "error", "sent_at", "created_at"}
    assert client.get(notifications + "/unread-count", headers=auth).json() == {"count": 1}
    fail(client.patch(f"{notifications}/{other_notification}/read", headers=auth, json={"is_read": True}), 404)
    assert client.patch(f"{notifications}/{notification}/read", headers=auth, json={"is_read": True}).json() == {
        "id": str(notification), "is_read": True,
    }
    assert client.get(notifications, headers=auth, params={"unread_only": True}).json()["items"] == []
    assert client.get(notifications + "/unread-count", headers=auth).json() == {"count": 0}


def test_notification_email_provider_availability(client, accounts, sessions, monkeypatch):
    (user_id, auth), _ = accounts
    settings = get_settings()
    path = "/api/settings/notifications"
    monkeypatch.setattr(settings, "email_provider", "resend")
    monkeypatch.setattr(settings, "resend_api_key", None)
    assert client.get(path, headers=auth).json()["email_provider_configured"] is False
    monkeypatch.setattr(settings, "resend_api_key", "test-key")
    monkeypatch.setattr(settings, "resend_from", "")
    assert client.get(path, headers=auth).json()["email_provider_configured"] is False
    monkeypatch.setattr(settings, "email_provider", "smtp")
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from", "tracker@example.com")
    monkeypatch.setattr(settings, "smtp_username", "tracker")
    monkeypatch.setattr(settings, "smtp_password", None)
    assert client.get(path, headers=auth).json()["email_provider_configured"] is False
    monkeypatch.setattr(settings, "smtp_password", "test-password")
    assert client.patch(path, headers=auth, json={"email_enabled": False}).json() == {
        "email_enabled": False, "webhook_url": None, "email_provider_configured": True,
    }
    with sessions() as db:
        assert db.get(User, UUID(user_id)).notification_settings == {"email_enabled": False, "webhook_url": None}


@pytest.mark.parametrize("url", [
    "not a URL", "file:///tmp/local", "https://name:secret@public.example.com/",
    "http://public.example.com:8080/", "https://mixed.example.com/", "http://127.0.0.1/",
    "http://169.254.169.254/", "http://[::ffff:127.0.0.1]/", "http://api:8000/demo/jobs?x=1",
    "http://api:8000/demo/other", "http://api:8000/demo/jobs#",
])
def test_monitor_ssrf(client, accounts, dns, url):
    (_, auth), _ = accounts
    monitor = create_monitor(client, auth, url="http://api:8000/demo/jobs")
    fail(client.patch(f'/api/monitors/{monitor["id"]}', headers=auth, json={"url": url}), 422)


def test_demo(client, monkeypatch, accounts, dns):
    (_, auth), _ = accounts
    jobs = "/api/demo/state/jobs"
    product = "/api/demo/state/product"
    baseline = client.get(jobs).json()
    assert baseline["url"] == "http://api:8000/demo/jobs"
    assert set(baseline) == {"target", "state", "url", "plain_text_preview", "updated_at", "demo_enabled"}
    assert baseline["demo_enabled"] is True
    html = client.get("/demo/jobs")
    assert html.status_code == 200 and html.headers["content-type"].startswith("text/html")
    assert "Junior Backend Developer | Terbuka · remote · 0–1 tahun" in html.text
    assert client.post(jobs, json={"preset": "baseline"}).json() == baseline
    flags = {"show_swe_role": True, "show_senior_role": True, "close_junior_role": True}
    updated = client.post(jobs, json={"toggles": flags}).json()
    assert updated["state"] == flags
    assert "Software Engineer I | Baru · backend · Python · remote · 0–1 tahun" in updated["plain_text_preview"]
    assert "wajib pengalaman kerja 3 tahun" in client.get("/demo/jobs").text
    assert "Ditutup" in client.get("/demo/jobs").text
    assert client.post(jobs, json={"preset": "updated"}).json()["state"]["show_swe_role"] is True
    assert client.post("/api/demo/jobs/toggle", json={}).json()["state"]["show_swe_role"] is False
    assert "Rp750.000 (Harga normal)" in client.get("/demo/product").text
    assert client.post(product, json={"preset": "promo"}).json()["state"] == {"price_tier": "promo", "in_stock": True}
    assert "Rp500.000 (Promo pukul 12.00–14.00)" in client.get("/demo/product").text
    assert client.post(product, json={"preset": "updated"}).json()["state"]["in_stock"] is False
    assert "Habis" in client.get("/demo/product").text
    assert client.post("/api/demo/product/toggle", json={}).json()["state"]["price_tier"] == "normal"
    fail(client.post(jobs, json={"toggles": {"unknown": True}}), 422)
    fail(client.get("/api/demo/state/not-real"), 404)
    fail(client.post("/api/demo/state/not-real", json={"preset": "baseline"}), 404)
    monkeypatch.setattr(get_settings(), "demo_enabled", False)
    fail(client.post(jobs, json={"preset": "baseline"}), 404)
    fail(client.post("/api/demo/product/toggle", json={}), 404)
    disabled = client.get(jobs)
    assert disabled.status_code == 200 and disabled.json()["demo_enabled"] is False
    assert client.get("/demo/product").status_code == 200
    monitor = create_monitor(client, auth)
    fail(client.patch(f'/api/monitors/{monitor["id"]}', headers=auth,
                      json={"url": "http://api:8000/demo/jobs"}), 422)


def test_auth_rate_limits_ip_and_email(client, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_rate_limit_per_email", 1)
    monkeypatch.setattr(settings, "auth_rate_limit_per_ip", 2)

    payload = {"email": "first@example.com", "password": "a long password"}
    fail(client.post("/api/auth/login", json=payload), 401)
    fail(client.post("/api/auth/register", json=payload), 429, "rate_limited")
    payload["email"] = "second@example.com"
    assert client.post("/api/auth/register", json=payload).status_code == 201
    payload["email"] = "third@example.com"
    fail(client.post("/api/auth/login", json=payload), 429, "rate_limited")


def test_cv_body_limit_rejects_chunked_upload(client, accounts):
    (_, auth), _ = accounts
    profile = client.post("/api/profiles", headers=auth, json={"name": "CV"}).json()
    path = f'/api/profiles/{profile["id"]}/cv'
    headers = {**auth, "Content-Type": "multipart/form-data; boundary=cv"}

    async def upload():
        yield (b'--cv\r\nContent-Disposition: form-data; name="file"; filename="cv.pdf"\r\n'
               b'Content-Type: application/pdf\r\n\r\n')
        for _ in range(MAX_CV_BODY_BYTES // (128 * 1024)):
            yield b"x" * (128 * 1024)
        pytest.fail("The application consumed the stream past the limit.")

    async def send():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://testserver",
        ) as api:
            return await api.put(path, headers=headers, content=upload())

    fail(asyncio.run(send()), 413, "payload_too_large")
    fail(client.put(path, headers={**headers, "Content-Length": str(MAX_CV_BODY_BYTES + 1)}),
         413, "payload_too_large")
