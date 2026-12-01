from dataclasses import dataclass
from functools import lru_cache
import re
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import urldefrag, urljoin
import zlib

import httpx

from app.core.config import get_settings
from app.core.errors import APIError
from app.core.ssrf import PinnedTransport, parse_http_url
from app.services.cleaner import visible_text

REDIRECTS = {301, 302, 303, 307, 308}
MAX_REDIRECTS = 5
APP_SHELL = re.compile(r"""id\s*=\s*['"](?:root|app|__next)['"]\s*>\s*</|__NEXT_DATA__""", re.I)
HOP_HEADERS = {
    "connection", "content-encoding", "content-length", "keep-alive", "proxy-authenticate",
    "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade",
}
ZLIB_ENCODINGS = {"gzip": zlib.MAX_WBITS + 16, "deflate": zlib.MAX_WBITS}


class FetchError(Exception):
    def __init__(self, code: str, message: str, status: int | None = None):
        self.code = code
        self.status = status
        super().__init__(message)


@dataclass(frozen=True)
class FetchResult:
    html: str
    http_status: int


@dataclass(frozen=True)
class Download:
    url: str
    status: int
    headers: httpx.Headers
    body: bytes
    encoding: str


def read_body(response: httpx.Response, max_bytes: int, deadline: float) -> bytes:
    too_large = FetchError("response_too_large", "The website response exceeds the byte limit.",
                           response.status_code)
    length = response.headers.get("content-length", "")
    if response.request.method != "HEAD" and length.isdecimal() and len(length) < 20 and int(length) > max_bytes:
        raise too_large

    encoding = response.headers.get("content-encoding", "identity").lower().strip()
    if encoding in ZLIB_ENCODINGS:
        decoder = zlib.decompressobj(ZLIB_ENCODINGS[encoding])
        chunks = response.iter_raw()
    elif encoding in {"", "identity"}:
        decoder = None
        chunks = response.iter_bytes()
    else:
        raise FetchError("unsupported_encoding", "The website returned an unsupported content encoding.",
                         response.status_code)

    body = bytearray()
    received = 0
    try:
        for chunk in chunks:
            if monotonic() > deadline:
                raise FetchError("fetch_timeout", "The website did not respond in time.")
            received += len(chunk)
            if received > max_bytes:
                raise too_large
            if decoder is not None:
                chunk = decoder.decompress(chunk, max_bytes - len(body) + 1)
            if len(body) + len(chunk) > max_bytes:
                raise too_large
            body.extend(chunk)
        if decoder is not None and received and (not decoder.eof or decoder.unused_data):
            raise zlib.error("Invalid compressed stream.")
    except zlib.error as exc:
        raise FetchError("fetch_failed", "The website sent an invalid compressed response.", response.status_code) from exc
    return bytes(body)


def download(
    url: str, *, allow_demo: bool, max_bytes: int,
    method: str = "GET", headers: dict[str, str] | None = None, content: bytes | None = None,
) -> Download:
    settings = get_settings()
    deadline = monotonic() + settings.fetch_connect_timeout + settings.fetch_read_timeout
    headers = {**(headers or {}), "accept-encoding": "identity"}
    try:
        for hop in range(MAX_REDIRECTS + 1):
            transport = PinnedTransport(url, allow_demo=allow_demo)
            remaining = deadline - monotonic()
            if remaining <= 0:
                transport.close()
                raise FetchError("fetch_timeout", "The website did not respond in time.")
            timeout = httpx.Timeout(min(settings.fetch_read_timeout, remaining),
                                    connect=min(settings.fetch_connect_timeout, remaining))
            with httpx.Client(transport=transport, timeout=timeout, trust_env=False,
                              follow_redirects=False) as client:
                with client.stream(method, url, headers=headers, content=content) as response:
                    location = response.headers.get("location")
                    if response.status_code in REDIRECTS and location:
                        if hop == MAX_REDIRECTS:
                            raise FetchError("too_many_redirects", "The website exceeded five redirects.")
                        destination = urljoin(url, location)
                        source, target = parse_http_url(url), parse_http_url(destination)
                        if (source.scheme, source.netloc) != (target.scheme, target.netloc):
                            headers = {
                                key: value for key, value in headers.items()
                                if key in {"accept", "accept-encoding", "user-agent"}
                            }
                        if ((response.status_code == 303 and method != "HEAD")
                                or (response.status_code in {301, 302} and method == "POST")):
                            method, content = "GET", None
                            headers.pop("content-type", None)
                        url = destination
                        continue

                    body = read_body(response, max_bytes, deadline)
                    return Download(url, response.status_code, response.headers, body,
                                    response.encoding or "utf-8")
    except APIError as exc:
        raise FetchError(exc.code, str(exc.detail)) from exc
    except httpx.TimeoutException as exc:
        raise FetchError("fetch_timeout", "The website did not respond in time.") from exc
    except (httpx.HTTPError, httpx.InvalidURL) as exc:
        raise FetchError("fetch_failed", "The website could not be reached.") from exc
    raise AssertionError("Redirect loop terminated without a response")


def check_status(status: int) -> None:
    if not 200 <= status < 300:
        raise FetchError("http_error", f"The website returned HTTP {status}.", status)


def fetch_http(url: str) -> FetchResult:
    response = download(url, allow_demo=True, max_bytes=get_settings().fetch_max_bytes)
    check_status(response.status)
    return FetchResult(response.body.decode(response.encoding, errors="replace"), response.status)


@lru_cache(maxsize=1)
def browser_slots() -> BoundedSemaphore:
    return BoundedSemaphore(get_settings().playwright_concurrency)


def fetch_browser(url: str) -> FetchResult:
    try:
        from playwright.sync_api import Error, TimeoutError, sync_playwright
    except ImportError as exc:
        raise FetchError("browser_unavailable", "Playwright is not installed.") from exc

    settings = get_settings()
    with browser_slots(), sync_playwright() as playwright:
        try:
            # All page traffic must pass through the pinned route handler.
            browser = playwright.chromium.launch(
                timeout=settings.fetch_connect_timeout * 1000,
                chromium_sandbox=settings.playwright_sandbox,
                args=[
                    "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>",
                    "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-quic",
                    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                ],
            )
        except Error as exc:
            raise FetchError("browser_unavailable", "Headless Chromium could not start.") from exc
        try:
            with browser.new_context(service_workers="block", accept_downloads=False) as context:
                return render_page(context, url)
        except TimeoutError as exc:
            raise FetchError("fetch_timeout", "The browser did not finish in time.") from exc
        except Error as exc:
            raise FetchError("browser_failed", "The browser could not render the website.") from exc
        finally:
            browser.close()


def render_page(context, url: str) -> FetchResult:
    from playwright.sync_api import Error, TimeoutError

    settings = get_settings()
    page = context.new_page()
    timeout_ms = settings.fetch_read_timeout * 1000
    page.set_default_timeout(timeout_ms)
    initial = download(url, allow_demo=True, max_bytes=settings.fetch_max_bytes,
                       headers={"user-agent": page.evaluate("navigator.userAgent")})
    check_status(initial.status)
    initial_url = httpx.URL(urldefrag(initial.url).url)
    if initial_url.path == "/":
        initial_url = initial_url.copy_with(path="/")
    budget = settings.fetch_max_bytes - len(initial.body)
    prefetched = initial
    navigation_error = None

    def intercept(route):
        nonlocal budget, prefetched, navigation_error
        request = route.request
        main_document = request.is_navigation_request()
        try:
            if prefetched is not None and main_document and httpx.URL(request.url) == initial_url:
                response, prefetched = prefetched, None
            else:
                headers = {
                    key: value for key, value in request.all_headers().items()
                    if key not in HOP_HEADERS | {"host"}
                }
                response = download(request.url, allow_demo=False, max_bytes=budget,
                                    method=request.method, headers=headers, content=request.post_data_buffer)
                budget -= len(response.body)
            headers = {key: value for key, value in response.headers.items() if key not in HOP_HEADERS}
            if httpx.URL(response.url).host != httpx.URL(request.url).host:
                headers.pop("set-cookie", None)
            route.fulfill(status=response.status, headers=headers, body=response.body)
        except FetchError as exc:
            if main_document and request.frame == page.main_frame:
                navigation_error = exc
            route.abort()

    context.route("**/*", intercept)
    context.route_web_socket("**/*", lambda socket: socket.close())
    try:
        response = page.goto(str(initial_url), wait_until="load", timeout=timeout_ms)
        # A bounded idle wait gives client-rendered fetches time to populate the DOM.
        try:
            page.wait_for_load_state("networkidle", timeout=min(timeout_ms, 2000))
        except TimeoutError:
            pass
    except Error:
        if navigation_error is not None:
            raise navigation_error from None
        raise

    if navigation_error is not None:
        raise navigation_error
    if response is None:
        raise FetchError("browser_failed", "The browser did not receive a document.")
    check_status(response.status)
    if page.evaluate("document.documentElement?.outerHTML.length ?? 0") > settings.fetch_max_bytes:
        raise FetchError("response_too_large", "The rendered page exceeds the byte limit.", response.status)
    html = page.content()
    if len(html.encode("utf-8")) > settings.fetch_max_bytes:
        raise FetchError("response_too_large", "The rendered page exceeds the byte limit.", response.status)
    return FetchResult(html, response.status)


def fetch_page(url: str, mode: str = "auto") -> FetchResult:
    if mode == "browser":
        return fetch_browser(url)
    fetched = fetch_http(url)
    if mode == "http":
        return fetched
    visible_length = len(visible_text(fetched.html))
    if visible_length < 200 or (visible_length < 400 and APP_SHELL.search(fetched.html)):
        return fetch_browser(url)
    return fetched
