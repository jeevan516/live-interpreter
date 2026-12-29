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

from fastapi import FastAPI, File, HTTPException, Response, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .answers import AnswerSet, answer_question, model_facts, stream_model_answer
from .audio_devices import inspect_audio_devices
from .audio_pipeline import AudioEncoding, EnergyVadChunker, decode_audio_payload
from .backchannels import BACKCHANNELS
from .briefings import MAX_FACTS, MAX_FILE_BYTES, Briefing, BriefingStore, extract_text_from_file
from .config import Settings
from .desktop_bridge import DesktopAudioBridge
from .feedback import FeedbackStore
from .local_llm import LocalLlm, LocalLlmError
from .pipeline import Formality, LangCode, LiveInterpreterEngine, SpeakerRole
from .security import (
    FirewallStats,
    SecurityFirewallMiddleware,
    SlidingWindowRateLimiter,
    is_allowed_origin,
    sanitize_text_input,
)
from .suggestions import suggest_async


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


class BriefingCreateRequest(BaseModel):
    kind: Literal["interview", "client"] = "interview"
    title: str = Field(default="", max_length=120)
    text: str = Field(default="", max_length=60_000)


class BriefingUpdateRequest(BaseModel):
    kind: Literal["interview", "client"] | None = None
    title: str | None = Field(default=None, max_length=120)
    facts: list[str] | None = Field(default=None, max_length=MAX_FACTS)


class BriefingTextRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=60_000)
    name: str = Field(default="Pasted text", max_length=120)


class BriefingActiveRequest(BaseModel):
    id: str | None = Field(default=None, max_length=32)


class AnswerRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000, description="English side of the client turn")
    source_text: str = Field(default="", max_length=2000, description="German side of the client turn")
    formality: Formality | None = None
    use_model: bool = True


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
    briefings = BriefingStore(cfg.data_dir)
    app.state.briefings = briefings
    local_llm: LocalLlm | None = None
    if cfg.local_llm_enabled:
        try:
            local_llm = LocalLlm(
                cfg.local_llm_base,
                cfg.local_llm_model,
                first_token_timeout_s=cfg.local_llm_first_token_timeout_s,
                total_timeout_s=cfg.local_llm_total_timeout_s,
            )
        except ValueError:
            local_llm = None  # a non-local URL is refused: briefing facts never leave the computer
    app.state.local_llm = local_llm
    owner_levels = {"de": cfg.owner_german_level, "en": cfg.owner_english_level}
    fw_stats = FirewallStats()
    fw_limiter = SlidingWindowRateLimiter()
    app.state.firewall_stats = fw_stats
    app.state.firewall_limiter = fw_limiter

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.origin_list,
        allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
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
            "cloud_enabled": engine.settings.cloud_translation_enabled and not engine.cloud_suspended,
            "briefing_active": briefings.active_id is not None,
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
            cloud_translator=engine.active_cloud_translator,
        )
        return res.as_dict()

    def question_sides(turn: object) -> tuple[str, str]:
        """(English, German) text of a client turn, whichever language the client spoke."""
        src, dst = getattr(turn, "source_text", ""), getattr(turn, "translated_text", "")
        return (dst, src) if getattr(turn, "source_lang", "de") == "de" else (src, dst)

    async def briefing_answer(text_en: str, text_de: str, formality: Formality | None) -> AnswerSet | None:
        b = briefings.active()
        if b is None:
            return None
        form: Formality = formality or engine.settings.interpreter_formality

        async def translate(text: str, src: str, tgt: str) -> str:
            return await engine.translate_local(text, src, tgt, form)  # type: ignore[arg-type]

        return await answer_question(
            text_en,
            text_de,
            facts=b.facts,
            briefing_kind=b.kind,
            formality=form,
            translate=translate,
            briefing_id=b.id,
            owner_levels=owner_levels,
        )

    async def model_answer_stream(base: AnswerSet, formality: Formality):  # type: ignore[no-untyped-def]
        """Yield ("draft", lines) and ("final", AnswerSet); only the local model, only with briefing facts."""
        if local_llm is None or not base.facts_used:
            yield ("final", base)
            return
        st = await local_llm.status()
        if not st.available:
            yield ("final", base)
            return
        async for item in stream_model_answer(base, local_llm, st.model, formality, owner_levels):
            yield item

    async def turn_message(turn: object) -> dict[str, object]:
        """WebSocket frame for a turn; client questions and requests also carry suggested replies."""
        msg: dict[str, object] = {"type": "turn", "turn": asdict(turn)}  # type: ignore[call-overload]
        if getattr(turn, "speaker", "") == "client" and not getattr(turn, "suppressed", False):
            msg["suggestions"] = await suggestions_for(turn, getattr(turn, "formality", None))
            if briefings.active_id is not None:
                text_en, text_de = question_sides(turn)
                base = await briefing_answer(text_en, text_de, getattr(turn, "formality", None))
                msg["answer"] = base.as_dict() if base else None
                if base is not None:
                    msg["_answer_base"] = base
        return msg

    @app.post("/api/suggest")
    async def suggest_replies(req: SuggestRequest) -> dict[str, object]:
        """Suggested English replies (each with German) for a client question or request."""
        res = await suggest_async(
            text=sanitize_text_input(req.text, 2000),
            source_text=sanitize_text_input(req.source_text, 2000),
            formality=req.formality or engine.settings.interpreter_formality,
            cloud_translator=engine.active_cloud_translator,
        )
        return res.as_dict()

    # ------------------------------------------------------------ briefings (local only, gitignored data dir)

    def briefing_or_404(briefing_id: str) -> Briefing:
        b = briefings.get(briefing_id)
        if b is None:
            raise HTTPException(status_code=404, detail="Briefing not found")
        return b

    def set_active(briefing_id: str | None) -> None:
        briefings.active_id = briefing_id
        engine.cloud_suspended = briefing_id is not None

    @app.get("/api/briefings")
    def list_briefings() -> dict[str, object]:
        return {"briefings": [b.summary() for b in briefings.list()], "active_id": briefings.active_id}

    @app.post("/api/briefings")
    def create_briefing(req: BriefingCreateRequest) -> dict[str, object]:
        return {"briefing": briefings.create(req.kind, req.title, req.text).as_dict()}

    @app.get("/api/briefings/active")
    def get_active_briefing() -> dict[str, object]:
        b = briefings.active()
        return {"active_id": briefings.active_id, "briefing": b.as_dict() if b else None}

    @app.post("/api/briefings/active")
    def activate_briefing(req: BriefingActiveRequest) -> dict[str, object]:
        if req.id:
            briefing_or_404(req.id)
        set_active(req.id or None)
        return {"active_id": briefings.active_id, "cloud_enabled": engine.active_cloud_translator is not None}

    @app.get("/api/briefings/{briefing_id}")
    def get_briefing(briefing_id: str) -> dict[str, object]:
        return {"briefing": briefing_or_404(briefing_id).as_dict()}

    @app.put("/api/briefings/{briefing_id}")
    def update_briefing(briefing_id: str, req: BriefingUpdateRequest) -> dict[str, object]:
        briefing_or_404(briefing_id)
        b = briefings.update(briefing_id, title=req.title, kind=req.kind, facts=req.facts)
        return {"briefing": b.as_dict()}

    @app.delete("/api/briefings/{briefing_id}")
    def delete_briefing(briefing_id: str) -> dict[str, object]:
        if not briefings.delete(briefing_id):
            raise HTTPException(status_code=404, detail="Briefing not found")
        if briefings.active_id is None:
            engine.cloud_suspended = False
        return {"deleted": briefing_id}

    @app.post("/api/briefings/{briefing_id}/text")
    def add_briefing_text(briefing_id: str, req: BriefingTextRequest) -> dict[str, object]:
        briefing_or_404(briefing_id)
        try:
            b = briefings.add_source(briefing_id, req.name, req.text, kind="text")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"briefing": b.as_dict()}

    @app.post("/api/briefings/{briefing_id}/files")
    async def add_briefing_file(briefing_id: str, file: UploadFile = File(...)) -> dict[str, object]:  # noqa: B008
        briefing_or_404(briefing_id)
        data = await file.read(MAX_FILE_BYTES + 1)
        try:
            text = extract_text_from_file(file.filename or "file.txt", data)
            b = briefings.add_source(briefing_id, file.filename or "file", text, kind="file")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"briefing": b.as_dict()}

    @app.post("/api/briefings/{briefing_id}/facts/model")
    async def suggest_facts_with_model(briefing_id: str) -> dict[str, object]:
        """Fact bullets proposed by the local model (not saved; the owner reviews and saves them)."""
        b = briefing_or_404(briefing_id)
        if local_llm is None:
            raise HTTPException(status_code=503, detail="Local model is switched off")
        st = await local_llm.status()
        if not st.available:
            raise HTTPException(status_code=503, detail=f"Local model not available: {st.detail}")
        try:
            facts = await model_facts(b.source_text, local_llm, st.model)
        except LocalLlmError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return {"facts": facts, "provider": f"local:{st.model}"}

    @app.get("/api/local-llm/status")
    async def local_llm_status() -> dict[str, object]:
        if local_llm is None:
            return {"enabled": False, "available": False, "model": "", "base_url": cfg.local_llm_base, "models": []}
        st = await local_llm.status(max_age_s=5.0)
        return {"enabled": True, **asdict(st)}

    @app.post("/api/answer")
    async def answer(req: AnswerRequest) -> dict[str, object]:
        """Answer a client question from the active briefing (instant facts answer, then the local model)."""
        if briefings.active_id is None:
            raise HTTPException(status_code=409, detail="No briefing is active")
        form: Formality = req.formality or engine.settings.interpreter_formality
        t0 = time.perf_counter()
        base = await briefing_answer(
            sanitize_text_input(req.text, 2000), sanitize_text_input(req.source_text, 2000), form
        )
        instant_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        if base is None:
            return {"answer": None, "instant_ms": instant_ms}
        final, first_draft_ms = base, None
        if req.use_model:
            async for kind, payload in model_answer_stream(base, form):
                if kind == "draft" and first_draft_ms is None and payload:
                    first_draft_ms = round((time.perf_counter() - t0) * 1000.0, 1)
                elif kind == "final":
                    final = payload  # type: ignore[assignment]
        return {
            "answer": final.as_dict(),
            "instant_ms": instant_ms,
            "first_draft_ms": first_draft_ms,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        }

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
        if req.privacy_mode == "eu-cloud" and briefings.active_id is not None:
            raise HTTPException(status_code=409, detail="Cloud mode is off while a briefing is active")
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
        send_lock = asyncio.Lock()
        answer_task: asyncio.Task[None] | None = None

        async def send(payload: dict[str, object]) -> None:
            async with send_lock:
                await websocket.send_json(payload)

        async def stream_answer(turn_id: str, base: AnswerSet, form: Formality) -> None:
            try:
                async for kind, payload in model_answer_stream(base, form):
                    if kind == "draft":
                        await send({"type": "answer_draft", "turn_id": turn_id, "lines": payload})
                    else:
                        await send({"type": "answer", "turn_id": turn_id, "answer": payload.as_dict()})  # type: ignore[union-attr]
            except (WebSocketDisconnect, RuntimeError):
                pass

        async def emit_turn(turn: object) -> None:
            nonlocal answer_task
            msg = await turn_message(turn)
            base = msg.pop("_answer_base", None)
            await send(msg)
            if isinstance(base, AnswerSet):
                if answer_task is not None and not answer_task.done():
                    answer_task.cancel()  # a new question arrived: stop the old answer
                if base.facts_used and local_llm is not None:
                    form: Formality = getattr(turn, "formality", None) or engine.settings.interpreter_formality
                    answer_task = asyncio.create_task(stream_answer(getattr(turn, "turn_id", ""), base, form))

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
            await send(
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
                    await send({"type": "error", "detail": "WebSocket frame exceeds limit"})
                    continue
                if not fw_limiter.allow("ws_frame", client_ip):
                    fw_stats.rate_limited += 1
                    await send({"type": "error", "detail": "WebSocket frame rate limit exceeded"})
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await send({"type": "error", "detail": "Invalid JSON frame"})
                    continue

                kind = msg.get("type")
                if kind == "ptt":
                    active = bool(msg.get("active", False))
                    engine.gate.set_ptt(active)
                    await send({"type": "ptt_ack", "active": active})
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
                            await emit_turn(turn)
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
                        await send({"type": "error", "detail": str(exc)})
                        continue
                    vad_res = vad_chunkers[spk].push(chunk, commit=bool(msg.get("commit", False)))
                    await send(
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
                        await emit_turn(turn)
                elif kind == "backchannel":
                    turn = await engine.trigger_backchannel_spoken(
                        phrase_id=str(msg.get("phrase_id", "")),
                        formality=msg.get("formality"),
                    )
                    if turn:
                        await emit_turn(turn)
                    else:
                        await send({"type": "error", "detail": "Unknown phrase_id"})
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
                    await emit_turn(turn)
                elif kind == "ping":
                    await send({"type": "pong"})
                else:
                    await send({"type": "error", "detail": f"Unsupported frame type: {kind}"})
        except WebSocketDisconnect:
            pass
        finally:
            if answer_task is not None and not answer_task.done():
                answer_task.cancel()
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
