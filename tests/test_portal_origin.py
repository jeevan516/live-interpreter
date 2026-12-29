"""The job portal (127.0.0.1:4181) may hand briefings to the interpreter; other websites may not."""

from __future__ import annotations

from fastapi.testclient import TestClient

from live_interpreter.api import create_app
from live_interpreter.config import Settings


def _preflight(client: TestClient, origin: str):  # type: ignore[no-untyped-def]
    return client.options(
        "/api/briefings",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )


def test_job_portal_origin_may_post_briefings(tmp_path) -> None:  # type: ignore[no-untyped-def]
    client = TestClient(create_app(Settings(mt_provider="off", data_dir=str(tmp_path))))
    for origin in ("http://127.0.0.1:4181", "http://localhost:4181"):
        r = _preflight(client, origin)
        assert r.status_code == 200
        assert r.headers["access-control-allow-origin"] == origin


def test_other_websites_may_not(tmp_path) -> None:  # type: ignore[no-untyped-def]
    client = TestClient(create_app(Settings(mt_provider="off", data_dir=str(tmp_path))))
    r = _preflight(client, "https://evil.example")
    assert "access-control-allow-origin" not in r.headers
