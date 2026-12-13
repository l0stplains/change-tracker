from dataclasses import dataclass
from functools import lru_cache
import re
from shutil import which
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import urldefrag, urljoin
import zlib

import httpx

from app.core.config import get_settings
from app.core.errors import APIError
from app.core.ssrf import PinnedTransport, parse_http_url
from app.services.cleaner import MAIN, clean_content, visible_document, visible_text

REDIRECTS = {301, 302, 303, 307, 308}
AUTO_BROWSER_STATUSES = {403, 406, 429}
MAX_REDIRECTS = 5
APP_SHELL = re.compile(r"""\bid\s*=\s*['"](?:root|app|__next)['"][^>]*>\s*</|__NEXT_DATA__""", re.I)
SHELL_PLACEHOLDER = re.compile(r"\b(?:loading\s*(?:\.{3}|…)|enable javascript|javascript is required)", re.I)
HTML_CONTENT_TYPES = {"text/html", "application/xhtml+xml"}
BINARY_CONTENT_TYPES = {"application/pdf", "application/octet-stream", "application/zip"}
BINARY_CONTENT_PREFIXES = ("image/", "video/", "audio/", "font/")
BROWSER_HEADERS = {
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/131.0.0.0 Safari/537.36",
    "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
}
SYSTEM_CHROMIUM_PATHS = ("/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser")
HOP_HEADERS = {
    "connection", "content-encoding", "content-length", "keep-alive", "proxy-authenticate",
    "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade",
}
ZLIB_ENCODINGS = {"gzip": zlib.MAX_WBITS + 16, "deflate": zlib.MAX_WBITS}


class FetchError(Exception):
    def __init__(self, code: str, message: str, status: int | None = None, *, permanent: bool = False):
        self.code = code
        self.status = status
        self.permanent = permanent
        super().__init__(message)


@dataclass(frozen=True)
class FetchResult:
    html: str
    http_status: int
    content_type: str = "text/html"


@dataclass(frozen=True)
class Download:
    url: str
    status: int
    headers: httpx.Headers
    body: bytes
    encoding: str

    @property
    def content_type(self) -> str:
        return media_type(self.headers)

    def as_result(self) -> FetchResult:
        try:
            text = self.body.decode(self.encoding, errors="replace")
        except (LookupError, UnicodeError):
            text = self.body.decode("utf-8", errors="replace")
        return FetchResult(text, self.status, self.content_type)


def media_type(headers: httpx.Headers) -> str:
    return headers.get("content-type", "").split(";", 1)[0].strip().lower() or "text/html"


def check_document(response: httpx.Response) -> None:
    check_status(response.status_code)
    content_type = media_type(response.headers)
    if content_type in BINARY_CONTENT_TYPES or content_type.startswith(BINARY_CONTENT_PREFIXES):
        raise FetchError(
            "unsupported_content_type", "This URL points to a binary file or download rather than a web page.",
            response.status_code, permanent=True,
        )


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
    document: bool = False,
) -> Download:
    settings = get_settings()
    deadline = monotonic() + settings.fetch_connect_timeout + settings.fetch_read_timeout
    headers = {**BROWSER_HEADERS, **(headers or {}), "accept-encoding": "identity"}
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
                                if key in {"accept", "accept-encoding", "accept-language", "user-agent"}
                            }
                        if ((response.status_code == 303 and method != "HEAD")
                                or (response.status_code in {301, 302} and method == "POST")):
                            method, content = "GET", None
                            headers.pop("content-type", None)
                        url = destination
                        continue

                    if document:
                        check_document(response)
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
    return download(url, allow_demo=True, max_bytes=get_settings().fetch_max_bytes, document=True).as_result()


@lru_cache(maxsize=1)
def browser_slots() -> BoundedSemaphore:
    return BoundedSemaphore(get_settings().playwright_concurrency)


def fetch_browser(url: str) -> FetchResult:
    settings = get_settings()
    initial = download(
        url, allow_demo=True, max_bytes=settings.fetch_max_bytes, document=True,
        headers={"sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none",
                 "upgrade-insecure-requests": "1"},
    )
    if initial.content_type not in HTML_CONTENT_TYPES:
        return initial.as_result()

    try:
        from playwright.sync_api import Error, TimeoutError, sync_playwright
    except ImportError as exc:
        raise FetchError("browser_unavailable", "Playwright is not installed.") from exc

    with browser_slots(), sync_playwright() as playwright:
        # All page traffic must pass through the pinned route handler.
        launch_options = {
            "timeout": settings.fetch_connect_timeout * 1000,
            "chromium_sandbox": settings.playwright_sandbox,
            "args": [
                "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-quic",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ],
        }
        executable_path = settings.playwright_executable_path
        try:
            try:
                browser = playwright.chromium.launch(executable_path=executable_path, **launch_options)
            except Error as exc:
                # Playwright reports the missing headless-shell executable at launch.
                if executable_path or "Executable doesn't exist at" not in str(exc):
                    raise
                executable_path = next((path for path in SYSTEM_CHROMIUM_PATHS if which(path)), None)
                if executable_path is None:
                    raise
                browser = playwright.chromium.launch(executable_path=executable_path, **launch_options)
        except Error as exc:
            raise FetchError("browser_unavailable", "Headless Chromium could not start.") from exc
        try:
            with browser.new_context(
                service_workers="block", accept_downloads=False,
                user_agent=BROWSER_HEADERS["user-agent"], locale="en-US",
            ) as context:
                return render_page(context, initial)
        except TimeoutError as exc:
            raise FetchError("fetch_timeout", "The browser did not finish in time.") from exc
        except Error as exc:
            raise FetchError("browser_failed", "The browser could not render the website.") from exc
        finally:
            browser.close()


def render_page(context, initial: Download) -> FetchResult:
    from playwright.sync_api import Error, TimeoutError

    settings = get_settings()
    page = context.new_page()
    timeout_ms = settings.fetch_read_timeout * 1000
    page.set_default_timeout(timeout_ms)
    initial_url = httpx.URL(urldefrag(initial.url).url)
    if initial_url.path == "/":
        initial_url = initial_url.copy_with(path="/")
    budget = settings.fetch_max_bytes - len(initial.body)
    prefetched = initial
    navigation_error = None
    main_response = initial

    def intercept(route):
        nonlocal budget, prefetched, navigation_error, main_response
        request = route.request
        try:
            main_document = request.is_navigation_request() and request.frame == page.main_frame
        except Error:
            # Requests for new frames can arrive before Playwright associates a frame.
            main_document = False
        try:
            if prefetched is not None and main_document and httpx.URL(request.url) == initial_url:
                response, prefetched = prefetched, None
            else:
                headers = {
                    key: value for key, value in request.all_headers().items()
                    if key not in HOP_HEADERS | {"host"}
                }
                response = download(request.url, allow_demo=False, max_bytes=budget,
                                    method=request.method, headers=headers, content=request.post_data_buffer,
                                    document=main_document)
                budget -= len(response.body)
            if main_document:
                main_response = response
            headers = {key: value for key, value in response.headers.items() if key not in HOP_HEADERS}
            if httpx.URL(response.url).host != httpx.URL(request.url).host:
                headers.pop("set-cookie", None)
            route.fulfill(status=response.status, headers=headers, body=response.body)
        except FetchError as exc:
            if main_document:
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
    if main_response.content_type not in HTML_CONTENT_TYPES:
        return main_response.as_result()
    if page.evaluate("document.documentElement?.outerHTML.length ?? 0") > settings.fetch_max_bytes:
        raise FetchError("response_too_large", "The rendered page exceeds the byte limit.", response.status)
    html = page.content()
    if len(html.encode("utf-8")) > settings.fetch_max_bytes:
        raise FetchError("response_too_large", "The rendered page exceeds the byte limit.", response.status)
    return FetchResult(html, response.status, main_response.content_type)


def fetch_page(url: str, mode: str = "auto") -> FetchResult:
    if mode == "browser":
        return fetch_browser(url)
    try:
        fetched = fetch_http(url)
    except FetchError as exc:
        if mode == "auto" and not exc.permanent and exc.code == "http_error" and exc.status in AUTO_BROWSER_STATUSES:
            return fetch_browser(url)
        raise
    if mode == "http" or fetched.content_type not in HTML_CONTENT_TYPES:
        return fetched
    soup = visible_document(fetched.html)
    visible = visible_text(soup.body or soup)
    if len(visible) < 200 or (len(visible) < 400 and APP_SHELL.search(fetched.html)):
        return fetch_browser(url)
    main = soup.select_one(MAIN)
    main_text = visible_text(main) if main is not None else visible
    mount = soup.select_one("#root, #app, #__next")
    empty_mount = mount is not None and not mount.get_text(strip=True)
    if empty_mount or SHELL_PLACEHOLDER.search(main_text):
        primary_content = main_text if main is not None else clean_content(fetched.html)
        if len(primary_content) < 400:
            return fetch_browser(url)
    return fetched
