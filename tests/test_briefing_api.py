"""Briefing endpoints, cloud lock while a briefing is active, answers over HTTP and WebSocket (made-up data)."""

from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import live_interpreter.api as api_module
from fake_briefing import FAKE_CV, FAKE_JOB_AD, minimal_pdf
from live_interpreter.api import create_app
from live_interpreter.config import Settings
from live_interpreter.local_llm import LocalLlm

MODEL_REPLY = (
    "DE: Ich heiße Alex Beispiel. || EN: My name is Alex Beispiel.\n"
    "DE: Ich arbeite seit 4 Jahren als Data Analyst. || EN: I have worked as a Data Analyst for 4 years.\n"
    "DE: Ich habe 9 Jahre bei Contoso GmbH gearbeitet. || EN: I worked at Contoso GmbH for 9 years.\n"
)


def fake_llm_transport(calls: list[str], reply: str = MODEL_REPLY) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{"name": "fake-chat"}, {"name": "mxbai-embed-large"}]})
        assert request.url.host == "127.0.0.1"
        body = "".join(json.dumps({"message": {"content": line + "\n"}}) + "\n" for line in reply.splitlines())
        return httpx.Response(200, content=(body + json.dumps({"done": True}) + "\n").encode())

    return httpx.MockTransport(handler)


@pytest.fixture
def llm_calls(monkeypatch) -> list[str]:
    calls: list[str] = []
    transport = fake_llm_transport(calls)

    class FakeLocalLlm(LocalLlm):
        def __init__(self, *args, **kwargs) -> None:  # type: ignore[no-untyped-def]
            super().__init__(*args, transport=transport, **kwargs)

    monkeypatch.setattr(api_module, "LocalLlm", FakeLocalLlm)
    return calls


def make_client(tmp_path, **overrides) -> TestClient:  # type: ignore[no-untyped-def]
    settings = Settings(mt_provider="off", data_dir=str(tmp_path), **overrides)
    return TestClient(create_app(settings))


def create_briefing(client: TestClient, kind: str = "interview") -> dict:
    r = client.post("/api/briefings", json={"kind": kind, "title": "Beispiel AG interview", "text": FAKE_CV})
    assert r.status_code == 200
    return r.json()["briefing"]


def test_briefing_crud_and_files(tmp_path, llm_calls) -> None:
    client = make_client(tmp_path)
    b = create_briefing(client)
    assert b["kind"] == "interview" and b["facts_count"] >= 6
    assert client.get("/api/briefings").json()["briefings"][0]["id"] == b["id"]

    up = client.post(
        f"/api/briefings/{b['id']}/files", files={"file": ("job.md", FAKE_JOB_AD.encode(), "text/markdown")}
    )
    assert up.status_code == 200
    assert "Deutsch C1 erforderlich" in up.json()["briefing"]["facts"]
    pdf = client.post(
        f"/api/briefings/{b['id']}/files",
        files={"file": ("cv.pdf", minimal_pdf("Projekt Lagerplanung 2024"), "application/pdf")},
    )
    assert pdf.status_code == 200
    assert any("Lagerplanung" in f for f in pdf.json()["briefing"]["facts"])
    bad = client.post(f"/api/briefings/{b['id']}/files", files={"file": ("cv.exe", b"MZ", "application/octet-stream")})
    assert bad.status_code == 400

    txt = client.post(f"/api/briefings/{b['id']}/text", json={"text": "- Agenda: Projektstatus und nächste Schritte"})
    assert any("Agenda" in f for f in txt.json()["briefing"]["facts"])

    edited = client.put(f"/api/briefings/{b['id']}", json={"facts": ["Only fact A", "Only fact B"], "title": "T2"})
    assert edited.json()["briefing"]["facts"] == ["Only fact A", "Only fact B"]
    assert client.get(f"/api/briefings/{b['id']}").json()["briefing"]["title"] == "T2"

    assert client.get("/api/briefings/0000000000000000").status_code == 404
    assert client.get("/api/briefings/..%2F..%2Fetc").status_code in (403, 404)
    assert client.delete(f"/api/briefings/{b['id']}").status_code == 200
    assert client.get("/api/briefings").json()["briefings"] == []
    # data stays in the (gitignored) data dir given in the settings
    assert (tmp_path / "briefings").is_dir()


def test_cloud_is_locked_while_a_briefing_is_active(tmp_path, llm_calls, monkeypatch) -> None:
    client = make_client(
        tmp_path,
        interpreter_privacy_mode="eu-cloud",
        translator_provider="openai_compat",
        llm_api_base="https://llm.example/v1",
        llm_api_key="test-key",
    )
    engine = client.app.state.engine
    assert engine.cloud_translator is not None
    assert client.get("/health").json()["cloud_enabled"] is True

    async def no_cloud_translate(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("cloud translation must not run while a briefing is active")

    async def no_cloud_suggest(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("cloud suggestions must not run while a briefing is active")

    b = create_briefing(client)
    r = client.post("/api/briefings/active", json={"id": b["id"]})
    assert r.json() == {"active_id": b["id"], "cloud_enabled": False}
    monkeypatch.setattr(engine.cloud_translator, "translate", no_cloud_translate)
    monkeypatch.setattr("live_interpreter.suggestions.llm_suggestions", no_cloud_suggest)

    health = client.get("/health").json()
    assert health["cloud_enabled"] is False and health["briefing_active"] is True
    assert engine.active_cloud_translator is None
    assert engine.translator_backend() != "eu-cloud-llm"
    assert client.post("/api/settings/privacy", json={"privacy_mode": "eu-cloud"}).status_code == 409

    turn = client.post("/api/interpret/text", json={"text": "Wann können Sie anfangen?", "speaker": "client"})
    assert turn.status_code == 200 and turn.json()["provider"] != "eu-cloud-llm"
    sug = client.post("/api/suggest", json={"text": "When can you start?", "source_text": "Wann können Sie anfangen?"})
    assert sug.json()["provider"] == "intent-bank"

    client.post("/api/briefings/active", json={"id": None})
    assert client.get("/health").json()["cloud_enabled"] is True
    assert engine.active_cloud_translator is engine.cloud_translator


def test_non_local_model_url_is_refused(tmp_path) -> None:
    client = make_client(tmp_path, local_llm_base="https://api.example.com")
    assert client.app.state.local_llm is None
    assert client.get("/api/local-llm/status").json()["available"] is False


def test_answer_endpoint(tmp_path, llm_calls) -> None:
    client = make_client(tmp_path)
    q = {"text": "Please introduce yourself briefly.", "source_text": "Stellen Sie sich bitte kurz vor."}
    assert client.post("/api/answer", json=q).status_code == 409  # no briefing yet

    b = create_briefing(client)
    client.post("/api/briefings/active", json={"id": b["id"]})

    instant = client.post("/api/answer", json={**q, "use_model": False}).json()
    assert instant["answer"]["provider"] == "briefing-facts"
    assert instant["answer"]["answers"][0]["source"] == "facts"
    assert "/api/chat" not in llm_calls

    full = client.post("/api/answer", json=q).json()
    ans = full["answer"]
    assert ans["provider"] == "local:fake-chat"
    first = ans["answers"][0]
    assert first["source"] == "model"
    assert first["lines"] == ["Ich heiße Alex Beispiel.", "Ich arbeite seit 4 Jahren als Data Analyst."]
    assert "Contoso" not in first["de"]  # invented employer dropped by the guard
    assert full["first_draft_ms"] is not None and full["total_ms"] >= full["instant_ms"]

    salary = client.post(
        "/api/answer",
        json={"text": "What is your salary expectation?", "source_text": "Was ist Ihre Gehaltsvorstellung?"},
    ).json()["answer"]
    assert salary["grounded"] is False and salary["interview_kind"] == "salary"
    assert llm_calls.count("/api/chat") == 1  # no model call without facts for the question

    statement = client.post("/api/answer", json={"text": "Thank you.", "source_text": "Danke."}).json()
    assert statement["answer"] is None


def test_model_facts_endpoint_is_guarded(tmp_path, monkeypatch) -> None:
    calls: list[str] = []
    reply = "- Name: Alex Beispiel\n- 4 years as Data Analyst at Musterfirma GmbH\n- 12 years at Contoso GmbH\n"
    transport = fake_llm_transport(calls, reply)

    class FakeLocalLlm(LocalLlm):
        def __init__(self, *args, **kwargs) -> None:  # type: ignore[no-untyped-def]
            super().__init__(*args, transport=transport, **kwargs)

    monkeypatch.setattr(api_module, "LocalLlm", FakeLocalLlm)
    client = make_client(tmp_path)
    b = create_briefing(client)
    out = client.post(f"/api/briefings/{b['id']}/facts/model").json()
    assert out["provider"] == "local:fake-chat"
    assert "4 years as Data Analyst at Musterfirma GmbH" in out["facts"]
    assert not any("Contoso" in f for f in out["facts"])


def test_ws_client_question_gets_instant_answer_then_model_answer(tmp_path, llm_calls) -> None:
    client = make_client(tmp_path)
    b = create_briefing(client)
    client.post("/api/briefings/active", json={"id": b["id"]})
    with client.websocket_connect("/ws/interpret") as ws:
        ws.receive_json()  # hello
        ws.send_json(
            {"type": "text", "text": "Stellen Sie sich bitte kurz vor.", "speaker": "client", "formality": "sie"}
        )
        turn = ws.receive_json()
        assert turn["type"] == "turn"
        assert turn["answer"]["answers"][0]["source"] == "facts"
        assert turn["answer"]["interview_kind"] == "intro"
        assert "_answer_base" not in turn
        frames = []
        while True:
            msg = ws.receive_json()
            frames.append(msg)
            if msg["type"] == "answer":
                break
        assert any(f["type"] == "answer_draft" for f in frames)
        final = frames[-1]
        assert final["turn_id"] == turn["turn"]["turn_id"]
        assert final["answer"]["provider"] == "local:fake-chat"

        ws.send_json({"type": "text", "text": "Ich verstehe.", "speaker": "user"})
        own = ws.receive_json()
        assert "answer" not in own


def test_ws_without_briefing_is_unchanged(tmp_path, llm_calls) -> None:
    client = make_client(tmp_path)
    with client.websocket_connect("/ws/interpret") as ws:
        ws.receive_json()
        ws.send_json({"type": "text", "text": "Bis wann ist das fertig?", "speaker": "client"})
        msg = ws.receive_json()
        assert msg["suggestions"]["intent"] == "deadline"
        assert "answer" not in msg
    assert llm_calls == []
