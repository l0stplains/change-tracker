import os
import socket
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

os.environ["APP_ENV"] = "test"
os.environ["DATABASE_URL"] = "sqlite://"

from app.core.config import get_settings
from app.core.database import Base, get_db, make_engine
from app.main import create_app


@pytest.fixture
def sessions(tmp_path):
    postgres_url = os.environ.get("TRACKER_TEST_POSTGRES_URL")
    if postgres_url:
        schema = f"test_{uuid4().hex}"
        admin_engine = make_engine(postgres_url)
        with admin_engine.begin() as connection:
            connection.execute(text(f"CREATE SCHEMA {schema}"))
        engine = make_engine(postgres_url, connect_args={"options": f"-c search_path={schema}"})
    else:
        engine = make_engine(f"sqlite:///{tmp_path / 'test.db'}")
    Base.metadata.create_all(engine)
    yield sessionmaker(bind=engine, expire_on_commit=False)
    engine.dispose()
    if postgres_url:
        with admin_engine.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        admin_engine.dispose()


@pytest.fixture
def client(sessions, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "demo_enabled", True)
    monkeypatch.setattr(settings, "demo_internal_base_url", "http://api:8000")
    monkeypatch.setattr(settings, "email_provider", "none")
    monkeypatch.setattr(settings, "cors_origins", ["https://frontend.example.com"])
    app = create_app()

    def override_db():
        with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    with TestClient(app) as client:
        yield client


@pytest.fixture
def accounts(client):
    def register(email):
        response = client.post("/api/auth/register", json={"email": email, "password": "a long password"})
        assert response.status_code == 201, response.text
        result = response.json()
        return result["user"]["id"], {"Authorization": f'Bearer {result["access_token"]}'}

    return register("first@example.com"), register("second@example.com")


@pytest.fixture
def dns(monkeypatch):
    hosts = {
        "public.example.com": ["93.184.216.34", "2606:4700:4700::1111"],
        "mixed.example.com": ["93.184.216.34", "fd00::123"],
        "api": ["10.0.0.1"],
    }

    def resolve(host, port, **kwargs):
        addresses = hosts.get(host, [host])
        return [(0, 0, 0, "", (address, port)) for address in addresses]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    return hosts
