"""FastAPI + WebSocket backend bridge for Live Interpreter (Chrome Extension & MS Teams Desktop)."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .audio_devices import inspect_audio_devices
from .backchannels import BACKCHANNELS
from .config import Settings
from .pipeline import Formality, LangCode, LiveInterpreterEngine, SpeakerRole


class InterpretTextRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    speaker: SpeakerRole = "client"
    formality: Formality | None = None
    explicit_source_lang: LangCode | None = None
    is_echo_flagged: bool = False
    include_audio_cue: bool = False


class GlossaryUpsertRequest(BaseModel):
    de: str = Field(..., min_length=1, max_length=120)
    en: str = Field(..., min_length=1, max_length=120)
    category: str = Field(default="custom", max_length=40)
    keep_exact: bool = False


class BackchannelRequest(BaseModel):
    phrase_id: str = Field(..., min_length=1, max_length=40)
    formality: Formality | None = None


class PrivacyModeRequest(BaseModel):
    privacy_mode: Literal["local-only", "eu-cloud"]


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or Settings()
    engine = LiveInterpreterEngine(settings=cfg)

    app = FastAPI(
        title="Live Interpreter Bridge",
        version="0.1.0",
        description="Real-time bidirectional DE<->EN interpreter for Chrome & MS Teams Desktop",
    )
    app.state.engine = engine

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.origin_list,
        allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Content-Type"],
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
            entry = engine.glossary.upsert(de=req.de, en=req.en, category=req.category, keep_exact=req.keep_exact)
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
    def fire_backchannel(req: BackchannelRequest) -> dict[str, object]:
        turn = engine.trigger_backchannel(phrase_id=req.phrase_id, formality=req.formality)
        if turn is None:
            raise HTTPException(status_code=404, detail="Backchannel phrase not found")
        return asdict(turn)

    @app.post("/api/interpret/text")
    async def interpret_text(req: InterpretTextRequest) -> dict[str, object]:
        turn = await engine.interpret_text(
            text=req.text,
            speaker=req.speaker,
            formality=req.formality,
            explicit_source_lang=req.explicit_source_lang,
            is_echo_flagged=req.is_echo_flagged,
            include_audio_cue=req.include_audio_cue,
        )
        return asdict(turn)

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

    @app.post("/api/session/reset")
    def reset_session() -> dict[str, object]:
        count = len(engine.transcript)
        engine.transcript.clear()
        engine.suppressed_count = 0
        return {"cleared_turns": count}

    @app.websocket("/ws/interpret")
    async def ws_interpret(websocket: WebSocket) -> None:
        await websocket.accept()
        engine.metrics.active_sessions.inc()
        try:
            await websocket.send_json(
                {
                    "type": "hello",
                    "privacy_mode": engine.settings.interpreter_privacy_mode,
                    "default_formality": engine.settings.interpreter_formality,
                }
            )
            while True:
                raw = await websocket.receive_text()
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
                elif kind == "backchannel":
                    turn = engine.trigger_backchannel(
                        phrase_id=str(msg.get("phrase_id", "")),
                        formality=msg.get("formality"),
                    )
                    if turn:
                        await websocket.send_json({"type": "turn", "turn": asdict(turn)})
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
                    await websocket.send_json({"type": "turn", "turn": asdict(turn)})
                elif kind == "ping":
                    await websocket.send_json({"type": "pong"})
                else:
                    await websocket.send_json({"type": "error", "detail": f"Unsupported frame type: {kind}"})
        except WebSocketDisconnect:
            pass
        finally:
            engine.metrics.active_sessions.dec()

    web_dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    if web_dist.is_dir():
        app.mount("/", StaticFiles(directory=str(web_dist), html=True), name="web")

    return app


app = create_app()
