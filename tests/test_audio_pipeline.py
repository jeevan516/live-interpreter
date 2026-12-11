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
