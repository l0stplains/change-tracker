from collections import Counter, deque
from threading import Lock
from time import monotonic

from fastapi import APIRouter, Request
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import DB
from app.core.errors import APIError, commit
from app.core.security import CurrentUser, create_access_token, hash_password, verify_password
from app.models import User
from app.schemas import Login, Me, Register, Token, UserView

router = APIRouter(prefix="/auth", tags=["auth"])


class AuthRateLimiter:
    def __init__(self):
        self.lock = Lock()
        self.attempts = deque()
        self.by_ip = Counter()
        self.by_email = Counter()

    def check(self, request: Request, email: str) -> None:
        settings = get_settings()
        ip = request.client.host if request.client else ""
        email = email.casefold()
        with self.lock:
            now = monotonic()
            cutoff = now - settings.auth_rate_limit_window_seconds
            while self.attempts and self.attempts[0][0] <= cutoff:
                _, old_ip, old_email = self.attempts.popleft()
                for counts, key in ((self.by_ip, old_ip), (self.by_email, old_email)):
                    counts[key] -= 1
                    if not counts[key]:
                        del counts[key]
            if (self.by_ip[ip] >= settings.auth_rate_limit_per_ip
                    or self.by_email[email] >= settings.auth_rate_limit_per_email):
                raise APIError(429, "rate_limited", "Too many authentication attempts. Try again later.")
            self.attempts.append((now, ip, email))
            self.by_ip[ip] += 1
            self.by_email[email] += 1


def issue_token(user: User) -> Token:
    return Token(user=UserView.model_validate(user), access_token=create_access_token(user.id),
                 expires_in=get_settings().jwt_expire_seconds)


@router.post("/register", status_code=201)
def register(payload: Register, db: DB, request: Request) -> Token:
    request.app.state.auth_rate_limiter.check(request, payload.email)
    user = User(email=payload.email, password_hash=hash_password(payload.password))
    db.add(user)
    commit(db)
    return issue_token(user)


@router.post("/login")
def login(payload: Login, db: DB, request: Request) -> Token:
    request.app.state.auth_rate_limiter.check(request, payload.email)
    user = db.scalar(select(User).where(User.email == payload.email))
    if not verify_password(payload.password, user.password_hash if user else None) or user is None:
        raise APIError(401, "invalid_credentials", "Email or password is incorrect.",
                       headers={"WWW-Authenticate": "Bearer"})
    return issue_token(user)


@router.get("/me", response_model=Me)
def me(user: CurrentUser) -> User:
    return user
