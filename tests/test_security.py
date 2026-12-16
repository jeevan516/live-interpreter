"""Security firewall tests: headers, path traversal, size caps, rate limits, WS origins, and SSRF."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from live_interpreter.api import create_app
from live_interpreter.config import Settings
from live_interpreter.security import (
    SlidingWindowRateLimiter,
    is_allowed_origin,
    is_blocked_path,
    sanitize_text_input,
    validate_https_egress_url,
)


def test_security_headers_and_firewall_status_endpoint() -> None:
    client = TestClient(create_app(Settings(asr_provider="fallback", tts_provider="tone_cue")))

    res = client.get("/api/security/status")
    assert res.status_code == 200
    body = res.json()
    assert body["firewall_active"] is True
    assert body["csp_enabled"] is True
    assert body["ws_origin_guard"] is True
    assert body["ssrf_guard"] is True

    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "DENY"
    assert res.headers["referrer-policy"] == "no-referrer"
    assert "frame-ancestors 'none'" in res.headers["content-security-policy"]
    assert res.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "bad_path",
    [
        "/.env",
        "/.git/config",
        "/api/../etc/passwd",
        "/wp-admin",
    ],
)
def test_firewall_blocks_scanner_and_traversal_paths(bad_path: str) -> None:
    assert is_blocked_path(bad_path) is True
    client = TestClient(create_app(Settings(asr_provider="fallback", tts_provider="tone_cue")))
    resp = client.get(bad_path)
    assert resp.status_code == 403


def test_firewall_rejects_oversized_content_length_and_rate_limits() -> None:
    app = create_app(Settings(asr_provider="fallback", tts_provider="tone_cue"))
    client = TestClient(app)

    big = client.post(
        "/api/interpret/text",
        content=b"{}",
        headers={"Content-Type": "application/json", "Content-Length": "99999999"},
    )
    assert big.status_code == 413

    limiter = SlidingWindowRateLimiter({"interpret": (2, 60)})
    assert limiter.allow("interpret", "127.0.0.1") is True
    assert limiter.allow("interpret", "127.0.0.1") is True
    assert limiter.allow("interpret", "127.0.0.1") is False


def test_websocket_origin_firewall_blocks_untrusted_sites_and_allows_extension() -> None:
    assert is_allowed_origin("http://127.0.0.1:5173", ["http://127.0.0.1:5173"]) is True
    assert is_allowed_origin("chrome-extension://" + "a" * 32, []) is True
    assert is_allowed_origin("https://evil.example", ["http://127.0.0.1:5173"]) is False

    client = TestClient(create_app(Settings(asr_provider="fallback", tts_provider="tone_cue")))
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect("/ws/interpret", headers={"Origin": "https://evil.example"}):
            pass
    assert exc_info.value.code == 1008


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://api.openai.com/v1",
        "https://localhost:8080/v1",
        "https://127.0.0.1/v1",
        "https://169.254.169.254/latest/meta-data",
        "https://10.0.0.5/v1",
        "https://192.168.1.10/v1",
        "https://internal-llm.local/v1",
    ],
)
def test_ssrf_egress_firewall_blocks_private_and_insecure_urls(bad_url: str) -> None:
    with pytest.raises(ValueError):
        validate_https_egress_url(bad_url)


def test_ssrf_allows_public_https_and_sanitizes_control_chars() -> None:
    assert validate_https_egress_url("https://api.groq.com/openai/v1") == "https://api.groq.com/openai/v1"
    assert sanitize_text_input("  Hallo\x00\x07 Welt  ") == "Hallo Welt"


def test_sanitize_strips_zero_width_and_bidi_characters() -> None:
    assert sanitize_text_input("Ha​l‮lo﻿ Welt\nzwei\tspalten") == "Hallo Welt\nzwei\tspalten"
