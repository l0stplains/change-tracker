from re import fullmatch

from fastapi import FastAPI
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api import auth, changes, demo, monitors, notifications, profiles
from app.core.config import get_settings
from app.core.database import DB
from app.core.errors import APICORSMiddleware, APIError, register_error_handlers
from app.schemas import Health
from app.services.demo_store import DemoStore

from app.services.pdf_extractor import MAX_PDF_BYTES

MAX_CV_BODY_BYTES = MAX_PDF_BYTES + 128 * 1024
CV_BODY_LIMIT_MESSAGE = "The CV upload request exceeds the size limit."


class CVBodyLimitMiddleware:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (scope["type"] != "http" or scope["method"] != "PUT"
                or not fullmatch(r"/api/profiles/[^/]+/cv/?", scope["path"])):
            await self.app(scope, receive, send)
            return

        length = Headers(scope=scope).get("content-length", "").lstrip("0")
        limit = str(MAX_CV_BODY_BYTES)
        if length.isdecimal() and (
            len(length) > len(limit) or (len(length) == len(limit) and length > limit)
        ):
            response = JSONResponse(
                {"error": {"code": "payload_too_large", "message": CV_BODY_LIMIT_MESSAGE}},
                status_code=413,
            )
            await response(scope, receive, send)
            return

        size = 0

        async def limited_receive():
            nonlocal size
            message = await receive()
            if message["type"] == "http.request":
                size += len(message.get("body", b""))
                if size > MAX_CV_BODY_BYTES:
                    raise APIError(413, "payload_too_large", CV_BODY_LIMIT_MESSAGE)
            return message

        await self.app(scope, limited_receive, send)


def create_app() -> FastAPI:
    settings = get_settings()
    application = FastAPI(title="Website Change Tracker", version="1.0")
    application.state.demo_store = DemoStore()
    application.state.auth_rate_limiter = auth.AuthRateLimiter()
    application.add_middleware(CVBodyLimitMiddleware)
    if settings.cors_origins:
        application.add_middleware(
            APICORSMiddleware, allow_origins=settings.cors_origins,
            allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
            allow_headers=["Authorization", "Content-Type"],
        )
    register_error_handlers(application)

    @application.get("/api/health", tags=["health"])
    def health(db: DB) -> Health:
        try:
            db.execute(text("SELECT 1"))
        except SQLAlchemyError as exc:
            raise APIError(503, "database_unavailable", "Database is unavailable.") from exc
        return Health()

    for router in (auth.router, profiles.router, monitors.router, changes.router, notifications.router, demo.router):
        application.include_router(router, prefix="/api")
    application.include_router(demo.pages)
    return application


app = create_app()
