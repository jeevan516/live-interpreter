"""FastAPI + WebSocket backend bridge for Live Interpreter (Chrome Extension & MS Teams Desktop)."""

from __future__ import annotations

import asyncio
import io
import json
import time
import zipfile
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .audio_devices import inspect_audio_devices
from .audio_pipeline import AudioEncoding, EnergyVadChunker, decode_audio_payload
from .backchannels import BACKCHANNELS
from .config import Settings
from .desktop_bridge import DesktopAudioBridge
from .feedback import FeedbackStore
from .pipeline import Formality, LangCode, LiveInterpreterEngine, SpeakerRole
from .suggestions import suggest_async
from .security import (
    FirewallStats,
    SecurityFirewallMiddleware,
    SlidingWindowRateLimiter,
    is_allowed_origin,
    sanitize_text_input,
)


class InterpretTextRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    speaker: SpeakerRole = "client"
    formality: Formality | None = None
    explicit_source_lang: LangCode | None = None
    is_echo_flagged: bool = False
    include_audio_cue: bool = False


class InterpretAudioRequest(BaseModel):
    audio_b64: str = Field(..., min_length=4, max_length=3_000_000)
    sample_rate: int = Field(default=16000, ge=8000, le=48000)
    encoding: AudioEncoding = "wav"
    speaker: SpeakerRole = "client"
    formality: Formality | None = None
    explicit_source_lang: LangCode | None = None
    is_echo_flagged: bool = False


class GlossaryUpsertRequest(BaseModel):
    de: str = Field(..., min_length=1, max_length=120)
    en: str = Field(..., min_length=1, max_length=120)
    category: str = Field(default="custom", max_length=40)
    keep_exact: bool = False


class BackchannelRequest(BaseModel):
    phrase_id: str = Field(..., min_length=1, max_length=40)
    formality: Formality | None = None


class FeedbackRequest(BaseModel):
    rating: Literal["up", "down"]
    source_text: str = Field(..., min_length=1, max_length=2000)
    translated_text: str = Field(default="", max_length=4000)
    source_lang: LangCode = "de"
    target_lang: LangCode = "en"
    correction: str = Field(default="", max_length=4000)
    note: str = Field(default="", max_length=1000)
    provider: str = Field(default="", max_length=200)
    latency_ms: float = 0.0
    stage_latencies: dict[str, float] | None = None
    input_mode: Literal["text", "sample", "mic"] = "text"


class SuggestRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000, description="English translation of the client turn")
    source_text: str = Field(default="", max_length=2000)
    formality: Formality | None = None


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=600)
    lang: LangCode = "en"


class PrivacyModeRequest(BaseModel):
    privacy_mode: Literal["local-only", "eu-cloud"]


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or Settings()
    engine = LiveInterpreterEngine(settings=cfg)
    bridge = DesktopAudioBridge(engine)

    @asynccontextmanager
    async def lifespan(_: FastAPI):  # type: ignore[no-untyped-def]
        # Load speech recognition + voice in the background so the first sentence is not slow.
        warm = [
            asyncio.create_task(asyncio.to_thread(engine.tts.warm_up)),
            asyncio.create_task(asyncio.to_thread(engine.asr.warm_up)),
            asyncio.create_task(asyncio.to_thread(engine.local_mt.warm_up)) if engine.local_mt else None,
        ]
        yield
        for task in warm:
            if task is not None:
                task.cancel()

    app = FastAPI(
        lifespan=lifespan,
        title="Live Interpreter Bridge",
        version="0.1.0",
        description="Real-time bidirectional DE<->EN interpreter for Chrome & MS Teams Desktop",
    )
    app.state.engine = engine
    app.state.bridge = bridge
    feedback = FeedbackStore(cfg.data_dir)
    engine.corrections = feedback
    app.state.feedback = feedback
    fw_stats = FirewallStats()
    fw_limiter = SlidingWindowRateLimiter()
    app.state.firewall_stats = fw_stats
    app.state.firewall_limiter = fw_limiter

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.origin_list,
        allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Content-Type"],
    )
    app.add_middleware(
        SecurityFirewallMiddleware,
        limiter=fw_limiter,
        stats=fw_stats,
        max_body_bytes=max(cfg.max_audio_bytes * 2, 4_194_304),
    )

    @app.get("/health")
    def health() -> dict[str, object]:
        return {
            "status": "ok",
            "host": cfg.interpreter_host,
            "port": cfg.interpreter_port,
            "privacy_mode": engine.settings.interpreter_privacy_mode,
            "cloud_enabled": engine.settings.cloud_translation_enabled,
            "default_formality": engine.settings.interpreter_formality,
            "glossary_count": len(engine.glossary.entries),
            "asr_backend": engine.asr.available_backend(),
            "tts_backend": engine.tts.available_backend(),
            "mt_backend": engine.translator_backend(),
        }

    @app.get("/metrics")
    def metrics() -> Response:
        return Response(content=engine.metrics.render(), media_type="text/plain; version=0.0.4")

    @app.get("/api/devices")
    def get_devices() -> dict[str, object]:
        diag = inspect_audio_devices()
        return asdict(diag)

    @app.get("/api/glossary")
    def list_glossary() -> dict[str, object]:
        return {"entries": [asdict(e) for e in engine.glossary.list_entries()]}

    @app.post("/api/glossary")
    def upsert_glossary(req: GlossaryUpsertRequest) -> dict[str, object]:
        try:
            entry = engine.glossary.upsert(
                de=sanitize_text_input(req.de, 120),
                en=sanitize_text_input(req.en, 120),
                category=sanitize_text_input(req.category, 40) or "custom",
                keep_exact=req.keep_exact,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"entry": asdict(entry)}

    @app.delete("/api/glossary/{term}")
    def delete_glossary(term: str) -> dict[str, object]:
        deleted = engine.glossary.delete(term)
        if not deleted:
            raise HTTPException(status_code=404, detail="Term not found")
        return {"deleted": term}

    @app.get("/api/backchannels")
    def list_backchannels() -> dict[str, object]:
        return {"phrases": [asdict(p) for p in BACKCHANNELS]}

    @app.post("/api/backchannel")
    async def fire_backchannel(req: BackchannelRequest) -> dict[str, object]:
        turn = await engine.trigger_backchannel_spoken(phrase_id=req.phrase_id, formality=req.formality)
        if turn is None:
            raise HTTPException(status_code=404, detail="Backchannel phrase not found")
        return asdict(turn)

    @app.post("/api/interpret/text")
    async def interpret_text(req: InterpretTextRequest) -> dict[str, object]:
        clean = sanitize_text_input(req.text, 2000)
        if not clean:
            raise HTTPException(status_code=400, detail="Text must not be empty")
        turn = await engine.interpret_text(
            text=clean,
            speaker=req.speaker,
            formality=req.formality,
            explicit_source_lang=req.explicit_source_lang,
            is_echo_flagged=req.is_echo_flagged,
            include_audio_cue=req.include_audio_cue,
        )
        return asdict(turn)

    async def suggestions_for(turn: object, formality: Formality | None) -> dict[str, object]:
        res = await suggest_async(
            text=turn.translated_text,  # type: ignore[attr-defined]
            source_text=turn.source_text,  # type: ignore[attr-defined]
            formality=formality or engine.settings.interpreter_formality,
            cloud_translator=engine.cloud_translator,
        )
        return res.as_dict()

    async def turn_message(turn: object) -> dict[str, object]:
        """WebSocket frame for a turn; client questions and requests also carry suggested replies."""
        msg: dict[str, object] = {"type": "turn", "turn": asdict(turn)}  # type: ignore[call-overload]
        if getattr(turn, "speaker", "") == "client" and not getattr(turn, "suppressed", False):
            msg["suggestions"] = await suggestions_for(turn, getattr(turn, "formality", None))
        return msg

    @app.post("/api/suggest")
    async def suggest_replies(req: SuggestRequest) -> dict[str, object]:
        """Suggested English replies (each with German) for a client question or request."""
        res = await suggest_async(
            text=sanitize_text_input(req.text, 2000),
            source_text=sanitize_text_input(req.source_text, 2000),
            formality=req.formality or engine.settings.interpreter_formality,
            cloud_translator=engine.cloud_translator,
        )
        return res.as_dict()

    @app.post("/api/interpret/audio")
    async def interpret_audio(req: InterpretAudioRequest) -> dict[str, object]:
        try:
            decoded = decode_audio_payload(
                req.audio_b64,
                sample_rate=req.sample_rate,
                encoding=req.encoding,
                max_bytes=cfg.max_audio_bytes,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        turn = await engine.interpret_audio(
            decoded,
            speaker=req.speaker,
            formality=req.formality,
            explicit_source_lang=req.explicit_source_lang,
            is_echo_flagged=req.is_echo_flagged,
        )
        return asdict(turn)

    @app.post("/api/tts")
    async def speak(req: TtsRequest) -> dict[str, object]:
        """Synthesize one sentence on demand (used by the Play button in the live test)."""
        t0 = time.perf_counter()
        out = await engine.tts.synthesize(req.text, req.lang)
        return {
            "audio_b64": out.audio_b64,
            "mime_type": out.mime_type,
            "tts_provider": out.provider,
            "tts_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }

    @app.get("/api/feedback")
    def list_feedback() -> dict[str, object]:
        return {"entries": [asdict(r) for r in feedback.list()], "storage": str(feedback.path)}

    @app.post("/api/feedback")
    def add_feedback(req: FeedbackRequest) -> dict[str, object]:
        rec = feedback.add(**req.model_dump())
        return {"entry": asdict(rec)}

    @app.delete("/api/feedback/{record_id}")
    def delete_feedback(record_id: str) -> dict[str, object]:
        if not feedback.delete(record_id):
            raise HTTPException(status_code=404, detail="Feedback entry not found")
        return {"deleted": record_id}

    @app.post("/api/feedback/{record_id}/glossary")
    def feedback_to_glossary(record_id: str, req: GlossaryUpsertRequest) -> dict[str, object]:
        """Turn a reviewed try into a glossary term and remember that it was promoted."""
        try:
            entry = engine.glossary.upsert(de=req.de, en=req.en, category=req.category, keep_exact=req.keep_exact)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        rec = feedback.mark_glossary_added(record_id)
        if rec is None:
            raise HTTPException(status_code=404, detail="Feedback entry not found")
        return {"entry": asdict(entry), "feedback": asdict(rec)}

    @app.get("/api/bridge/status")
    def bridge_status() -> dict[str, object]:
        return asdict(bridge.status())

    @app.post("/api/bridge/start")
    async def bridge_start() -> dict[str, object]:
        return asdict(await bridge.start())

    @app.post("/api/bridge/stop")
    async def bridge_stop() -> dict[str, object]:
        return asdict(await bridge.stop())

    @app.post("/api/settings/privacy")
    def set_privacy(req: PrivacyModeRequest) -> dict[str, object]:
        engine.settings.interpreter_privacy_mode = req.privacy_mode
        return {
            "privacy_mode": engine.settings.interpreter_privacy_mode,
            "cloud_enabled": engine.settings.cloud_translation_enabled,
        }

    @app.post("/api/meeting/summary")
    def meeting_summary() -> dict[str, object]:
        return engine.summarize_session()

    @app.get("/api/analytics")
    def analytics() -> dict[str, object]:
        return engine.get_analytics()

    @app.get("/api/security/status")
    def security_status() -> dict[str, object]:
        return {
            "firewall_active": True,
            "privacy_mode": engine.settings.interpreter_privacy_mode,
            "csp_enabled": True,
            "ws_origin_guard": True,
            "ssrf_guard": True,
            "stats": asdict(fw_stats),
        }

    @app.post("/api/session/reset")
    def reset_session() -> dict[str, object]:
        count = len(engine.transcript)
        engine.transcript.clear()
        engine.suppressed_count = 0
        return {"cleared_turns": count}

    @app.websocket("/ws/interpret")
    async def ws_interpret(websocket: WebSocket) -> None:
        origin = websocket.headers.get("origin")
        if not is_allowed_origin(origin, cfg.origin_list):
            fw_stats.ws_rejected += 1
            await websocket.close(code=1008)
            return
        client_ip = websocket.client.host if websocket.client else "unknown"
        if not fw_limiter.allow("ws_connect", client_ip):
            fw_stats.rate_limited += 1
            await websocket.close(code=1008)
            return
        if engine.metrics.active_sessions._value.get() >= 16:  # noqa: SLF001
            fw_stats.ws_rejected += 1
            await websocket.close(code=1013)
            return
        await websocket.accept()
        engine.metrics.active_sessions.inc()
        vad_chunkers: dict[SpeakerRole, EnergyVadChunker] = {
            "client": EnergyVadChunker(
                rms_threshold=engine.settings.vad_rms_threshold,
                silence_ms=float(engine.settings.vad_silence_ms),
                min_speech_ms=float(engine.settings.vad_min_speech_ms),
            ),
            "user": EnergyVadChunker(
                rms_threshold=engine.settings.vad_rms_threshold,
                silence_ms=float(engine.settings.vad_silence_ms),
                min_speech_ms=float(engine.settings.vad_min_speech_ms),
            ),
        }
        try:
            await websocket.send_json(
                {
                    "type": "hello",
                    "privacy_mode": engine.settings.interpreter_privacy_mode,
                    "default_formality": engine.settings.interpreter_formality,
                    "asr_backend": engine.asr.available_backend(),
                    "tts_backend": engine.tts.available_backend(),
                }
            )
            while True:
                raw = await websocket.receive_text()
                if len(raw.encode("utf-8")) > 3_500_000:
                    fw_stats.oversized_blocked += 1
                    await websocket.send_json({"type": "error", "detail": "WebSocket frame exceeds limit"})
                    continue
                if not fw_limiter.allow("ws_frame", client_ip):
                    fw_stats.rate_limited += 1
                    await websocket.send_json({"type": "error", "detail": "WebSocket frame rate limit exceeded"})
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await websocket.send_json({"type": "error", "detail": "Invalid JSON frame"})
                    continue

                kind = msg.get("type")
                if kind == "ptt":
                    active = bool(msg.get("active", False))
                    engine.gate.set_ptt(active)
                    await websocket.send_json({"type": "ptt_ack", "active": active})
                    if not active:
                        # Flush any pending user speech segment when PTT key is released
                        empty_chunk = decode_audio_payload("AAAA", sample_rate=16000, encoding="pcm_s16le")
                        flushed = vad_chunkers["user"].push(empty_chunk, commit=True)
                        if flushed.ready_segment is not None:
                            turn = await engine.interpret_audio(
                                flushed.ready_segment,
                                speaker="user",
                                formality=msg.get("formality"),
                                explicit_source_lang=msg.get("explicit_source_lang"),
                            )
                            await websocket.send_json(await turn_message(turn))
                elif kind == "audio_chunk":
                    spk: SpeakerRole = "user" if msg.get("speaker") == "user" else "client"
                    try:
                        chunk = decode_audio_payload(
                            str(msg.get("audio_b64", "")),
                            sample_rate=int(msg.get("sample_rate", 16000)),
                            encoding="wav" if msg.get("encoding") == "wav" else "pcm_s16le",
                            max_bytes=cfg.max_audio_bytes,
                        )
                    except (ValueError, TypeError) as exc:
                        await websocket.send_json({"type": "error", "detail": str(exc)})
                        continue
                    vad_res = vad_chunkers[spk].push(chunk, commit=bool(msg.get("commit", False)))
                    await websocket.send_json(
                        {"type": "vad_state", "speaker": spk, "speaking": vad_res.speaking, "rms": vad_res.rms}
                    )
                    if vad_res.ready_segment is not None:
                        turn = await engine.interpret_audio(
                            vad_res.ready_segment,
                            speaker=spk,
                            formality=msg.get("formality"),
                            explicit_source_lang=msg.get("explicit_source_lang"),
                            is_echo_flagged=bool(msg.get("is_echo_flagged", False)),
                        )
                        await websocket.send_json(await turn_message(turn))
                elif kind == "backchannel":
                    turn = await engine.trigger_backchannel_spoken(
                        phrase_id=str(msg.get("phrase_id", "")),
                        formality=msg.get("formality"),
                    )
                    if turn:
                        await websocket.send_json(await turn_message(turn))
                    else:
                        await websocket.send_json({"type": "error", "detail": "Unknown phrase_id"})
                elif kind == "text":
                    txt = str(msg.get("text", "")).strip()
                    if not txt:
                        continue
                    turn = await engine.interpret_text(
                        text=txt,
                        speaker=msg.get("speaker", "client"),
                        formality=msg.get("formality"),
                        explicit_source_lang=msg.get("explicit_source_lang"),
                        is_echo_flagged=bool(msg.get("is_echo_flagged", False)),
                        include_audio_cue=bool(msg.get("include_audio_cue", True)),
                    )
                    await websocket.send_json(await turn_message(turn))
                elif kind == "ping":
                    await websocket.send_json({"type": "pong"})
                else:
                    await websocket.send_json({"type": "error", "detail": f"Unsupported frame type: {kind}"})
        except WebSocketDisconnect:
            pass
        finally:
            engine.metrics.active_sessions.dec()

    @app.get("/api/extension/download")
    def download_extension() -> Response:
        root = Path(__file__).resolve().parents[2]
        ext_dir = root / "chrome-extension"
        if not ext_dir.is_dir():
            raise HTTPException(status_code=404, detail="Chrome extension directory not found")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for path in sorted(ext_dir.rglob("*")):
                if path.is_file() and path.name != ".DS_Store":
                    zf.write(path, path.relative_to(ext_dir))
        return Response(
            content=buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="live-interpreter-chrome-extension.zip"'},
        )

    web_dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    if web_dist.is_dir():
        app.mount("/", StaticFiles(directory=str(web_dist), html=True), name="web")

    return app


app = create_app()
