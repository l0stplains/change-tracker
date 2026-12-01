import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response


class APIError(HTTPException):
    def __init__(self, status: int, code: str, message: str, *, details: dict | None = None,
                 headers: dict[str, str] | None = None):
        self.code = code
        self.details = details
        super().__init__(status, message, headers)


class APICORSMiddleware(CORSMiddleware):
    def preflight_response(self, request_headers: Headers) -> Response:
        response = super().preflight_response(request_headers)
        if response.status_code < 400:
            return response
        headers = {key: value for key, value in response.headers.items()
                   if key not in {"content-type", "content-length"}}
        return JSONResponse(
            {"error": {"code": "cors_rejected", "message": response.body.decode()}},
            status_code=response.status_code, headers=headers,
        )


def commit(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise APIError(409, "conflict", "The operation conflicts with existing data.") from exc


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        codes = {400: "bad_request", 401: "unauthorized", 404: "not_found",
                 405: "method_not_allowed", 429: "rate_limited"}
        error = {"code": getattr(exc, "code", codes.get(exc.status_code, "http_error")),
                 "message": str(exc.detail)}
        if isinstance(exc, APIError) and exc.details is not None:
            error["details"] = exc.details
        return JSONResponse({"error": error}, status_code=exc.status_code, headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        errors = [{"location": list(item["loc"]), "message": item["msg"]} for item in exc.errors()]
        return JSONResponse({"error": {"code": "validation_error", "message": "Invalid request.",
                                       "details": {"fields": errors}}}, status_code=422)

    @app.exception_handler(SQLAlchemyError)
    @app.exception_handler(Exception)
    async def server_error(request: Request, exc: Exception) -> JSONResponse:
        logging.getLogger(__name__).error("Unhandled API error", exc_info=exc)
        return JSONResponse({"error": {"code": "internal_error", "message": "Internal server error."}},
                            status_code=500)
