"""FastAPI REST, WebSocket, Prometheus metrics, and CORS security tests."""

from __future__ import annotations

from fastapi.testclient import TestClient

from live_interpreter.api import create_app


def test_health_devices_metrics_and_glossary_endpoints() -> None:
    client = TestClient(create_app())

    h = client.get("/health")
    assert h.status_code == 200
    body = h.json()
    assert body["status"] == "ok"
    assert body["privacy_mode"] == "local-only"
    assert body["cloud_enabled"] is False

    dev = client.get("/api/devices")
    assert dev.status_code == 200
    assert isinstance(dev.json()["setup_steps"], list)

    up = client.post("/api/glossary", json={"de": "Fachkonzept", "en": "technical design doc"})
    assert up.status_code == 200
    assert up.json()["entry"]["en"] == "technical design doc"

    bad = client.post("/api/glossary", json={"de": "   ", "en": "empty"})
    assert bad.status_code == 400

    res = client.post(
        "/api/interpret/text",
        json={"text": "Wir brauchen noch die Freigabe vom Fachbereich.", "speaker": "client"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["source_lang"] == "de"
    assert data["target_lang"] == "en"
    assert "business department" in data["translated_text"].lower()

    m = client.get("/metrics")
    assert m.status_code == 200
    assert "interpreter_turns_total" in m.text

    analytics = client.get("/api/analytics")
    assert analytics.status_code == 200
    an_body = analytics.json()
    assert an_body["turn_count"] == 1
    assert an_body["de_to_en_count"] == 1
    assert an_body["glossary_hit_count"] >= 1
    assert len(an_body["latency_history"]) == 1


def test_websocket_bidirectional_flow_and_summary() -> None:
    client = TestClient(create_app())

    with client.websocket_connect("/ws/interpret") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello"

        ws.send_json({"type": "text", "text": "Wann ist die Abnahme geplant?", "speaker": "client"})
        reply = ws.receive_json()
        assert reply["type"] == "turn"
        assert reply["turn"]["target_lang"] == "en"
        assert "sign-off" in reply["turn"]["translated_text"].lower()

        # Hold Push-to-Talk -> incoming client frames are suppressed by echo gate
        ws.send_json({"type": "ptt", "active": True})
        assert ws.receive_json() == {"type": "ptt_ack", "active": True}

        ws.send_json({"type": "text", "text": "Hallo?", "speaker": "client"})
        suppressed = ws.receive_json()
        assert suppressed["turn"]["suppressed"] is True
        assert suppressed["turn"]["suppression_reason"] == "ptt_active"

        ws.send_json({"type": "ptt", "active": False})
        assert ws.receive_json() == {"type": "ptt_ack", "active": False}

        ws.send_json({"type": "backchannel", "phrase_id": "ack", "formality": "sie"})
        bc = ws.receive_json()
        assert "Alles klar" in bc["turn"]["translated_text"]

    summary = client.post("/api/meeting/summary")
    assert summary.status_code == 200
    assert summary.json()["turn_count"] == 2
    assert "Abnahme" in summary.json()["glossary_terms"]


def test_cors_blocks_untrusted_origins() -> None:
    client = TestClient(create_app())
    resp = client.get("/health", headers={"Origin": "https://evil-site.example"})
    assert "access-control-allow-origin" not in {k.lower() for k in resp.headers}

    ok = client.get("/health", headers={"Origin": "http://127.0.0.1:5173"})
    assert ok.headers.get("access-control-allow-origin") == "http://127.0.0.1:5173"


def test_download_chrome_extension_zip() -> None:
    import io
    import json
    import zipfile

    client = TestClient(create_app())
    resp = client.get("/api/extension/download")
    assert resp.status_code == 200
    assert resp.headers.get("content-type") == "application/zip"

    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        names = set(zf.namelist())
        assert "manifest.json" in names
        assert "background.js" in names
        assert "content_bridge.js" in names
        assert "content_webrtc_mic.js" in names
        assert "sidepanel.js" in names
        assert "icons/icon128.png" in names
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert manifest["manifest_version"] == 3
