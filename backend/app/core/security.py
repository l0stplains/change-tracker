from datetime import timedelta
from threading import Semaphore
from typing import Annotated
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import get_settings
from app.core.database import DB, utc_now
from app.core.errors import APIError
from app.models import User

_hasher = PasswordHasher()
_bearer = HTTPBearer(auto_error=False)
_argon2_slots = Semaphore(4)


def hash_password(password: str) -> str:
    with _argon2_slots:
        return _hasher.hash(password)


_dummy_hash = hash_password("authentication-timing-placeholder")


def verify_password(password: str, password_hash: str | None) -> bool:
    try:
        with _argon2_slots:
            return _hasher.verify(password_hash or _dummy_hash, password) and password_hash is not None
    except (InvalidHashError, VerificationError):
        return False


def create_access_token(user_id: UUID) -> str:
    settings = get_settings()
    now = utc_now()
    return jwt.encode(
        {"sub": str(user_id), "iat": now, "exp": now + timedelta(seconds=settings.jwt_expire_seconds)},
        settings.jwt_secret, algorithm="HS256",
    )


def get_current_user(
    db: DB, credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> User:
    error = APIError(401, "unauthorized", "A valid bearer token is required.",
                     headers={"WWW-Authenticate": "Bearer"})
    if credentials is None:
        raise error
    try:
        claims = jwt.decode(credentials.credentials, get_settings().jwt_secret,
                            algorithms=["HS256"], options={"require": ["sub", "exp"]})
        user_id = UUID(claims["sub"])
    except (jwt.InvalidTokenError, ValueError, TypeError) as exc:
        raise error from exc
    user = db.get(User, user_id)
    if user is None:
        raise error
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
