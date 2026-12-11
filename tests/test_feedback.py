"""Live-test feedback store, endpoints and the correction memory."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from live_interpreter.api import create_app
from live_interpreter.config import Settings
from live_interpreter.feedback import FeedbackStore, normalize_sentence


def test_normalize_sentence_ignores_case_punctuation_spacing() -> None:
    assert normalize_sentence("  Wann ist die  Abnahme geplant?? ") == "wann ist die abnahme geplant"


def test_store_roundtrip_delete_and_damaged_line(tmp_path: Path) -> None:
    store = FeedbackStore(tmp_path)
    rec = store.add(rating="down", source_text="Hallo", translated_text="Hi", source_lang="de", target_lang="en")
    store.path.write_text(store.path.read_text(encoding="utf-8") + "{not json\n", encoding="utf-8")
    assert [r.id for r in store.list()] == [rec.id]
    assert store.delete(rec.id) is True
    assert store.delete(rec.id) is False


def test_feedback_api_correction_memory_and_glossary_promotion(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(data_dir=str(tmp_path))))
    sentence = "Wann ist die Abnahme geplant?"

    first = client.post("/api/interpret/text", json={"text": sentence, "speaker": "client"}).json()
    assert first["provider"] == "offline-glossary"

    fb = client.post(
        "/api/feedback",
        json={
            "rating": "down",
            "source_text": sentence,
            "translated_text": first["translated_text"],
            "correction": "When is the acceptance review planned?",
            "stage_latencies": first["stage_latencies"],
            "input_mode": "sample",
        },
    )
    assert fb.status_code == 200
    rec_id = fb.json()["entry"]["id"]
    assert (tmp_path / "live_test_feedback.jsonl").is_file()

    # the correction is remembered for the same sentence (also with different punctuation/case)
    payload = {"text": "wann ist die abnahme geplant", "speaker": "client"}
    again = client.post("/api/interpret/text", json=payload).json()
    assert again["provider"] == "your-correction"
    assert again["translated_text"] == "When is the acceptance review planned?"

    promoted = client.post(f"/api/feedback/{rec_id}/glossary", json={"de": "Abnahme", "en": "acceptance review"})
    assert promoted.status_code == 200
    assert promoted.json()["feedback"]["glossary_added"] is True
    assert client.get("/api/feedback").json()["entries"][0]["glossary_added"] is True

    assert client.delete(f"/api/feedback/{rec_id}").status_code == 200
    assert client.delete(f"/api/feedback/{rec_id}").status_code == 404
    assert client.post("/api/feedback/nope/glossary", json={"de": "a", "en": "b"}).status_code == 404


def test_text_turn_reports_tts_stage_when_audio_requested(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(data_dir=str(tmp_path))))
    turn = client.post(
        "/api/interpret/text", json={"text": "Guten Morgen zusammen", "include_audio_cue": True}
    ).json()
    assert {"mt_ms", "tts_ms"} <= set(turn["stage_latencies"])


def test_tts_endpoint_is_on_demand_and_cached(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(data_dir=str(tmp_path), tts_provider="tone_cue")))
    out = client.post("/api/tts", json={"text": "Good morning", "lang": "en"}).json()
    assert out["tts_provider"] == "wav-cue"
    assert out["audio_b64"]
    assert out["tts_ms"] >= 0
    assert client.post("/api/tts", json={"text": "", "lang": "en"}).status_code == 422


def test_translation_quality_and_greeting_fix(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings(data_dir=str(tmp_path))))

    def run(text: str) -> dict[str, object]:
        return client.post("/api/interpret/text", json={"text": text}).json()

    greeting = run("Guten Morgen")
    assert greeting["translated_text"] == "Good morning."
    assert greeting["translation_quality"] == "phrase"
    assert run("Wir haben morgen ein Meeting mit dem Kunden.")["translated_text"].startswith("We have a meeting")
    rough = run("Der Kunde hat mir gestern eine unklare Rechnung geschickt")
    assert rough["translation_quality"] == "rough"
