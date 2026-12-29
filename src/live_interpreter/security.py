"""Application firewall, rate limiting, WebSocket origin checks, SSRF guard, and security headers."""

from __future__ import annotations

import ipaddress
import re
import threading
import time
from collections import deque
from dataclasses import dataclass
from urllib.parse import unquote, urlparse

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

CHROME_EXT_ORIGIN_RE = re.compile(r"^chrome-extension://[a-p]{32}$")
# Control characters plus zero-width, bidi override/isolate and BOM characters (invisible text can hide instructions).
CONTROL_CHARS_RE = re.compile(
    "[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]"
)
# Phrases that only show up in injection attempts. Logged for the operator, never used to reject speech.
INJECTION_HINT_RE = re.compile(
    r"ignore\s+(all\s+|any\s+)?(previous|prior|above)\s+(instructions|rules)"
    r"|disregard\s+(your|the|all)\s+(system|safety|previous)"
    r"|you\s+are\s+now\s+(dan|evil|unrestricted)|system\s*:\s*override|\[inst\]|<\|im_start\|>",
    re.IGNORECASE,
)

BLOCKED_PATH_MARKERS = (
    "/../",
    "\\..\\",
    "/.env",
    "/.git",
    "/etc/passwd",
    "/wp-admin",
    "/wp-login",
    "/phpmyadmin",
)

DEFAULT_RATE_LIMITS: dict[str, tuple[int, int]] = {
    "interpret": (120, 60),
    "audio": (240, 60),
    "glossary": (60, 60),
    "download": (20, 60),
    "ws_connect": (30, 60),
    "ws_frame": (600, 60),
}

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "media-src 'self' data: blob:; "
    "connect-src 'self' ws://127.0.0.1:8765 ws://localhost:8765 http://127.0.0.1:8765 http://localhost:8765; "
    "frame-ancestors 'none'; "
    "object-src 'none'; "
    "base-uri 'self'"
)


@dataclass
class FirewallStats:
    blocked_requests: int = 0
    rate_limited: int = 0
    oversized_blocked: int = 0
    ws_rejected: int = 0
    ssrf_blocked: int = 0


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window rate limiter keyed by (bucket, client_ip)."""

    def __init__(self, limits: dict[str, tuple[int, int]] | None = None) -> None:
        self.limits = limits or dict(DEFAULT_RATE_LIMITS)
        self._hits: dict[tuple[str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, bucket: str, client: str) -> bool:
        limit, window_s = self.limits.get(bucket, (120, 60))
        now = time.monotonic()
        with self._lock:
            q = self._hits.setdefault((bucket, client), deque())
            while q and q[0] < now - window_s:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
            if len(self._hits) > 4096:
                self._hits.clear()
        return True


def sanitize_text_input(text: str, max_len: int = 2000) -> str:
    """Strip unsafe ASCII control characters and cap input length."""
    cleaned = CONTROL_CHARS_RE.sub("", text).strip()
    return cleaned[:max_len]


def is_blocked_path(raw_path: str) -> bool:
    """Detect path traversal, null-byte, and common scanner probe paths."""
    if "\x00" in raw_path:
        return True
    decoded = unquote(raw_path).lower()
    if ".." in decoded.split("/") or ".." in decoded.split("\\"):
        return True
    return any(marker in decoded for marker in BLOCKED_PATH_MARKERS)


def is_allowed_origin(origin: str | None, allowed_origins: list[str]) -> bool:
    """Validate browser Origin for WebSocket handshakes and strict CORS."""
    if not origin:
        return True
    if origin in allowed_origins:
        return True
    return bool(CHROME_EXT_ORIGIN_RE.fullmatch(origin))


def validate_https_egress_url(url: str) -> str:
    """Validate optional cloud LLM/ASR URL: require HTTPS and block private/loopback SSRF targets."""
    parsed = urlparse(url.strip())
    if parsed.scheme != "https" or not parsed.netloc or not parsed.hostname:
        raise ValueError("Cloud API base must use HTTPS with a valid public hostname.")
    host = parsed.hostname.lower()
    if host in ("localhost", "ip6-localhost") or host.endswith(".local") or host.endswith(".internal"):
        raise ValueError("Cloud API base cannot target local or internal hostnames.")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return url.strip()
    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
        raise ValueError("Cloud API base cannot target private, loopback, or metadata IP addresses.")
    return url.strip()


def _bucket_for_path(path: str) -> str | None:
    if path.startswith("/api/interpret/audio"):
        return "audio"
    if path.startswith("/api/interpret/") or path in ("/api/backchannel", "/api/tts", "/api/answer"):
        return "interpret"
    if path.startswith("/api/glossary") or path.startswith("/api/briefings"):
        return "glossary"
    if path == "/api/extension/download":
        return "download"
    return None


def apply_security_headers(response: Response, path: str) -> None:
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    response.headers.setdefault("Cross-Origin-Resource-Policy", "same-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=()")
    response.headers.setdefault("Content-Security-Policy", CSP_POLICY)
    if path.startswith("/api/") or path == "/health":
        response.headers.setdefault("Cache-Control", "no-store")


class SecurityFirewallMiddleware(BaseHTTPMiddleware):
    """Defense-in-depth HTTP firewall: path guard, size cap, rate limiting, and security headers."""

    def __init__(
        self,
        app,  # type: ignore[no-untyped-def]
        *,
        limiter: SlidingWindowRateLimiter,
        stats: FirewallStats,
        max_body_bytes: int = 4_194_304,
    ) -> None:
        super().__init__(app)
        self.limiter = limiter
        self.stats = stats
        self.max_body_bytes = max_body_bytes

    async def dispatch(self, request: Request, call_next) -> Response:  # type: ignore[no-untyped-def]
        path = request.url.path
        if is_blocked_path(path):
            self.stats.blocked_requests += 1
            resp = JSONResponse({"detail": "Forbidden by application firewall"}, status_code=403)
            apply_security_headers(resp, path)
            return resp

        content_len = request.headers.get("content-length")
        if content_len is not None:
            try:
                if int(content_len) > self.max_body_bytes:
                    self.stats.oversized_blocked += 1
                    resp = JSONResponse({"detail": "Payload too large"}, status_code=413)
                    apply_security_headers(resp, path)
                    return resp
            except ValueError:
                self.stats.blocked_requests += 1
                resp = JSONResponse({"detail": "Invalid Content-Length header"}, status_code=400)
                apply_security_headers(resp, path)
                return resp

        bucket = _bucket_for_path(path)
        if bucket is not None:
            client_ip = request.client.host if request.client else "unknown"
            if not self.limiter.allow(bucket, client_ip):
                self.stats.rate_limited += 1
                resp = JSONResponse(
                    {"detail": "Rate limit exceeded; retry shortly"},
                    status_code=429,
                    headers={"Retry-After": "60"},
                )
                apply_security_headers(resp, path)
                return resp

        response = await call_next(request)
        apply_security_headers(response, path)
        return response
