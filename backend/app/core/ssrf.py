import ipaddress
import socket
from time import monotonic
from urllib.parse import SplitResult, urlsplit

import httpx

from app.core.config import get_settings
from app.core.errors import APIError

DEMO_PATHS = {"/demo/jobs", "/demo/product"}
IPV6_TRANSLATION_RANGES = tuple(ipaddress.ip_network(prefix) for prefix in (
    "64:ff9b::/96", "64:ff9b:1::/48", "2001::/32", "2002::/16",
))


def parse_http_url(url: str) -> SplitResult:
    invalid = APIError(422, "invalid_url", "Enter a valid HTTP or HTTPS URL without credentials.")
    if not url or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in url) or "\\" in url:
        raise invalid
    try:
        parsed = urlsplit(url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or "@" in parsed.netloc or "%" in parsed.hostname):
            raise invalid
        parsed.port
        return parsed
    except ValueError as exc:
        raise invalid from exc


def resolve_url(url: str, *, allow_demo: bool = True) -> list[str]:
    parsed = parse_http_url(url)
    settings = get_settings()
    demo = (allow_demo and settings.demo_enabled and parsed.path in DEMO_PATHS
            and url == settings.demo_internal_base_url.rstrip("/") + parsed.path)
    standard_port = 443 if parsed.scheme == "https" else 80
    if not demo and parsed.port not in {None, standard_port}:
        raise APIError(422, "invalid_url", "The URL must use the standard port for its scheme.")

    try:
        port = parsed.port if parsed.port is not None else standard_port
        hostname = httpx.URL(url).raw_host.decode("ascii")
        answers = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
        addresses = [ipaddress.ip_address(answer[4][0]) for answer in answers]
    except (OSError, ValueError, httpx.InvalidURL) as exc:
        raise APIError(422, "invalid_url", "The URL hostname could not be resolved.") from exc

    if not addresses:
        raise APIError(422, "invalid_url", "The URL hostname could not be resolved.")
    if not demo and not all(is_public(address) for address in addresses):
        raise APIError(422, "unsafe_url", "The URL must resolve only to public addresses.")
    return list(dict.fromkeys(map(str, addresses)))


def is_public(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped:
            return is_public(address.ipv4_mapped)
        if address.is_site_local or any(address in network for network in IPV6_TRANSLATION_RANGES):
            return False
    return address.is_global and not address.is_multicast and not address.is_reserved


def validate_url(url: str, *, allow_demo: bool = True) -> None:
    resolve_url(url, allow_demo=allow_demo)


class PinnedTransport(httpx.HTTPTransport):
    def __init__(self, url: str, *, allow_demo: bool = False):
        self.addresses = resolve_url(url, allow_demo=allow_demo)
        super().__init__(trust_env=False)

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        # Dial a validated address while TLS and HTTP retain the original origin.
        timeout = request.extensions["timeout"]
        deadline = monotonic() + timeout["connect"]
        for address in self.addresses:
            remaining = deadline - monotonic()
            if remaining <= 0:
                break
            pinned = httpx.Request(
                request.method, request.url.copy_with(host=address), headers=request.headers,
                stream=request.stream, extensions={
                    **request.extensions, "sni_hostname": request.url.raw_host.decode("ascii"),
                    "timeout": {**timeout, "connect": remaining},
                },
            )
            try:
                return super().handle_request(pinned)
            except (httpx.ConnectError, httpx.ConnectTimeout):
                if address == self.addresses[-1]:
                    raise
        raise httpx.ConnectTimeout("Connection timed out.")
