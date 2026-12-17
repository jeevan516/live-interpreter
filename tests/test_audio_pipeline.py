"""Tests for PCM VAD chunking, /api/interpret/audio, WS audio streaming, and DSGVO guards."""

from __future__ import annotations

import base64
import math
import struct

import pytest
from fastapi.testclient import TestClient

from live_interpreter.api import create_app
from live_interpreter.audio_pipeline import (
    DecodedAudio,
    EnergyVadChunker,
    decode_audio_payload,
    encode_pcm16_to_wav_bytes,
)
from live_interpreter.config import Settings


def _make_tone_pcm16(duration_ms: int, amplitude: int = 8000, sample_rate: int = 16000) -> bytes:
    n_samples = int(sample_rate * (duration_ms / 1000.0))
    frames = bytearray()
    for i in range(n_samples):
        val = int(amplitude * math.sin(2.0 * math.pi * 440.0 * i / sample_rate))
        frames.extend(struct.pack("<h", val))
    return bytes(frames)


def _make_silence_pcm16(duration_ms: int, sample_rate: int = 16000) -> bytes:
    return b"\x00\x00" * int(sample_rate * (duration_ms / 1000.0))


def test_vad_chunker_segments_speech_and_drops_pure_silence() -> None:
    vad = EnergyVadChunker(rms_threshold=0.015, silence_ms=300.0, min_speech_ms=200.0)

    silent = DecodedAudio(_make_silence_pcm16(400), 16000, 400.0, 0.0)
    r0 = vad.push(silent)
    assert r0.speaking is False
    assert r0.ready_segment is None

    voiced = DecodedAudio(_make_tone_pcm16(320), 16000, 320.0, 0.17)
    r1 = vad.push(voiced)
    assert r1.speaking is True
    assert r1.ready_segment is None

    trailing_silence = DecodedAudio(_make_silence_pcm16(350), 16000, 350.0, 0.0)
    r2 = vad.push(trailing_silence)
    assert r2.speaking is False
    assert r2.ready_segment is not None
    assert r2.ready_segment.duration_ms >= 600.0


def test_decode_audio_payload_validates_wav_and_limits() -> None:
    wav_bytes = encode_pcm16_to_wav_bytes(_make_tone_pcm16(250), sample_rate=16000)
    b64 = base64.b64encode(wav_bytes).decode("ascii")
    decoded = decode_audio_payload(b64, encoding="wav")
    assert decoded.sample_rate == 16000
    assert decoded.duration_ms == pytest.approx(250.0, abs=1.0)
    assert decoded.rms > 0.1

    with pytest.raises(ValueError):
        decode_audio_payload("not!valid!b64", encoding="pcm_s16le")

    with pytest.raises(ValueError):
        decode_audio_payload(b64, encoding="wav", max_bytes=100)


def test_dsgvo_local_only_never_enables_cloud_asr() -> None:
    cfg = Settings(
        interpreter_privacy_mode="local-only",
        asr_provider="openai_compat",
        llm_api_base="https://api.groq.com/openai/v1",
        llm_api_key="dummy-key",
    )
    assert cfg.cloud_asr_enabled is False
    assert cfg.cloud_translation_enabled is False


def test_rest_audio_interpret_and_websocket_pcm_streaming() -> None:
    client = TestClient(create_app(Settings(asr_provider="fallback", tts_provider="tone_cue")))

    health = client.get("/health").json()
    assert "asr_backend" in health
    assert "tts_backend" in health

    # REST WAV interpretation returns stage timings and WAV audio payload
    wav_b64 = base64.b64encode(encode_pcm16_to_wav_bytes(_make_tone_pcm16(300))).decode("ascii")
    resp = client.post(
        "/api/interpret/audio",
        json={"audio_b64": wav_b64, "encoding": "wav", "speaker": "client", "formality": "sie"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["suppressed"] is False
    assert body["tts_wav_b64"] is not None
    assert "asr_ms" in body["stage_latencies"]
    assert "tts_ms" in body["stage_latencies"]

    # Desktop bridge lifecycle returns clean status cleanly even without VB-Cable
    b_start = client.post("/api/bridge/start")
    assert b_start.status_code == 200
    b_stop = client.post("/api/bridge/stop")
    assert b_stop.status_code == 200
    assert b_stop.json()["running"] is False

    # WebSocket streaming PCM audio chunks with VAD commit
    pcm_b64 = base64.b64encode(_make_tone_pcm16(320)).decode("ascii")
    with client.websocket_connect("/ws/interpret") as ws:
        hello = ws.receive_json()
        assert "asr_backend" in hello

        ws.send_json(
            {
                "type": "audio_chunk",
                "audio_b64": pcm_b64,
                "sample_rate": 16000,
                "encoding": "pcm_s16le",
                "speaker": "client",
                "commit": True,
            }
        )
        vad_msg = ws.receive_json()
        assert vad_msg["type"] == "vad_state"
        assert vad_msg["rms"] > 0.05

        turn_msg = ws.receive_json()
        assert turn_msg["type"] == "turn"
        assert turn_msg["turn"]["tts_wav_b64"] is not None


# --- ASR warm-up race: requests during model loading must wait (bounded) or say "loading", never placeholder text ---


def _install_slow_whisper(monkeypatch: pytest.MonkeyPatch, load_s: float) -> None:
    import sys
    import time
    import types

    class _Info:
        language = "de"
        language_probability = 0.9

    class _Seg:
        text = " Guten Tag "

    class SlowModel:
        def __init__(self, *_a: object, **_k: object) -> None:
            time.sleep(load_s)

        def transcribe(self, *_a: object, **_k: object) -> tuple[list[_Seg], _Info]:
            return [_Seg()], _Info()

    mod = types.ModuleType("faster_whisper")
    mod.WhisperModel = SlowModel  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "faster_whisper", mod)


def _speech() -> DecodedAudio:
    return DecodedAudio(pcm_s16le=_make_tone_pcm16(400), sample_rate=16000, duration_ms=400.0, rms=0.3)


def test_asr_request_during_warmup_waits_for_the_model(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio
    import threading

    from live_interpreter.audio_pipeline import AsrRouter

    pytest.importorskip("numpy")
    _install_slow_whisper(monkeypatch, 0.6)
    asr = AsrRouter(Settings(asr_provider="auto", asr_warmup_wait_s=10.0))
    t = threading.Thread(target=asr.warm_up)
    t.start()
    try:
        while not asr.is_loading() and t.is_alive():
            pass
        assert asr.available_backend() == "faster-whisper-loading"  # honest, and does not block
        res = asyncio.run(asr.transcribe(_speech(), "de"))
    finally:
        t.join()
    assert res.provider.startswith("faster-whisper")
    assert res.text == "Guten Tag"
    assert asr.available_backend().startswith("faster-whisper:")


def test_asr_reports_loading_when_the_wait_is_over(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from live_interpreter.audio_pipeline import ASR_LOADING_PROVIDER, AsrRouter

    _install_slow_whisper(monkeypatch, 1.0)
    asr = AsrRouter(Settings(asr_provider="auto", asr_warmup_wait_s=0.1))
    res = asyncio.run(asr.transcribe(_speech(), "de"))
    assert res.provider == ASR_LOADING_PROVIDER
    assert res.text == ""  # no placeholder text
    assert "PCM" not in res.text


def test_asr_without_whisper_still_uses_the_labelled_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio
    import builtins

    from live_interpreter.audio_pipeline import AsrRouter

    real_import = builtins.__import__

    def no_whisper(name: str, *a: object, **k: object) -> object:
        if name == "faster_whisper":
            raise ImportError(name)
        return real_import(name, *a, **k)  # type: ignore[arg-type]

    monkeypatch.setattr(builtins, "__import__", no_whisper)
    asr = AsrRouter(Settings(asr_provider="auto"))
    res = asyncio.run(asr.transcribe(_speech(), "de"))
    assert res.provider == "local-vad-fallback"
    assert asr.available_backend() == "local-vad-fallback"


def test_loading_turn_is_suppressed_with_reason(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_slow_whisper(monkeypatch, 1.0)
    client = TestClient(create_app(Settings(asr_provider="auto", tts_provider="tone_cue", asr_warmup_wait_s=0.1)))
    wav_b64 = base64.b64encode(encode_pcm16_to_wav_bytes(_make_tone_pcm16(300))).decode("ascii")
    body = client.post(
        "/api/interpret/audio", json={"audio_b64": wav_b64, "encoding": "wav", "speaker": "client", "formality": "sie"}
    ).json()
    assert body["suppressed"] is True
    assert body["suppression_reason"] == "asr_loading"
    assert body["source_text"] == ""
