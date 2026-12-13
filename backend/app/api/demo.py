from datetime import datetime
from html import escape

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

from app.core.config import get_settings
from app.core.errors import APIError
from app.schemas import DemoState, DemoTarget, DemoToggleResult, DemoUpdate, Empty
from app.services.demo_store import DemoStore, DemoValues, demo_content, parse_target

router = APIRouter(prefix="/demo", tags=["demo"])
pages = APIRouter(prefix="/demo", tags=["demo"])


def store(request: Request) -> DemoStore:
    return request.app.state.demo_store


def require_demo() -> None:
    if not get_settings().demo_enabled:
        raise APIError(404, "not_found", "Demo mutations are disabled.")


def demo_view(target: DemoTarget, state: DemoValues, updated_at: datetime) -> DemoState:
    settings = get_settings()
    title, lines = demo_content(state)
    return DemoState(target=target, state=state,
                     url=f"{settings.demo_internal_base_url.rstrip('/')}/demo/{target}",
                     plain_text_preview="\n".join([title, *lines]), updated_at=updated_at,
                     demo_enabled=settings.demo_enabled)


@router.get("/state/{target}")
def get_state(target: str, request: Request) -> DemoState:
    target = parse_target(target)
    return demo_view(target, *store(request).read(target))


@router.post("/state/{target}")
def set_state(target: str, payload: DemoUpdate, request: Request) -> DemoState:
    require_demo()
    target = parse_target(target)
    return demo_view(target, *store(request).update(target, payload))


@router.post("/jobs/toggle")
def toggle_jobs(request: Request, payload: Empty | None = None) -> DemoToggleResult:
    require_demo()
    return DemoToggleResult(state=store(request).toggle("jobs"))


@router.post("/product/toggle")
def toggle_product(request: Request, payload: Empty | None = None) -> DemoToggleResult:
    require_demo()
    return DemoToggleResult(state=store(request).toggle("product"))


@pages.get("/jobs", response_class=HTMLResponse)
@pages.get("/product", response_class=HTMLResponse)
def render_target(request: Request) -> HTMLResponse:
    target = parse_target(request.url.path.rsplit("/", 1)[-1])
    state, _ = store(request).read(target)
    title, lines = demo_content(state)
    content = "".join(f"<li>{escape(line)}</li>" for line in lines)
    return HTMLResponse(
        f'<!doctype html><html lang="id"><head><meta charset="utf-8">'
        f'<meta name="viewport" content="width=device-width, initial-scale=1">'
        f'<title>{escape(title)}</title></head><body><main><h1>{escape(title)}</h1>'
        f'<ul>{content}</ul></main></body></html>',
        headers={"Cache-Control": "no-store"},
    )
