"""Runtime settings for the Live Interpreter service."""

from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed configuration loaded from environment or .env (defaults to local privacy mode)."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    interpreter_host: str = Field(default="127.0.0.1")
    interpreter_port: int = Field(default=8765, ge=1024, le=65535)
    interpreter_privacy_mode: Literal["local-only", "eu-cloud"] = Field(default="local-only")
    interpreter_formality: Literal["sie", "du"] = Field(default="sie")

    whisper_model_size: Literal["tiny", "base", "small"] = Field(default="base")
    asr_warmup_wait_s: float = Field(default=20.0, ge=0.0, le=120.0)
    asr_provider: Literal["auto", "faster_whisper", "openai_compat", "fallback"] = Field(default="auto")
    tts_provider: Literal["auto", "piper", "sapi", "edge_tts", "tone_cue"] = Field(default="auto")
    piper_model_path: str = Field(default="")

    vad_rms_threshold: float = Field(default=0.012, ge=0.001, le=0.5)
    vad_silence_ms: int = Field(default=350, ge=100, le=2000)
    vad_min_speech_ms: int = Field(default=240, ge=80, le=1500)
    max_audio_bytes: int = Field(default=2_097_152, ge=16_384, le=8_388_608)

    translator_provider: Literal["offline", "openai_compat"] = Field(default="offline")
    llm_api_base: str = Field(default="")
    llm_api_key: str = Field(default="")
    llm_model: str = Field(default="llama-3.3-70b-versatile")

    models_dir: str = Field(default="models", description="Cache for downloaded local models (gitignored)")
    mt_provider: Literal["auto", "off"] = Field(default="auto", description="Local neural MT (needs --extra local-mt)")
    mt_auto_download: bool = Field(default=True)
    data_dir: str = Field(default="data", description="Local folder for live-test feedback (gitignored)")

    # Answers from a briefing: local model only (loopback), never the cloud LLM
    local_llm_enabled: bool = Field(default=True)
    local_llm_base: str = Field(default="http://127.0.0.1:11434", description="Ollama-compatible API on this computer")
    local_llm_model: str = Field(default="", description="Empty: qwen2.5:7b-instruct if present, else any chat model")
    local_llm_first_token_timeout_s: float = Field(default=4.0, ge=0.5, le=60.0)
    local_llm_total_timeout_s: float = Field(default=15.0, ge=1.0, le=120.0)
    owner_german_level: Literal["A1", "A2", "B1", "B2", "C1", "C2"] = Field(default="B1")
    owner_english_level: Literal["A1", "A2", "B1", "B2", "C1", "C2"] = Field(default="C1")

    allowed_origins: str = Field(
        default=(
            "http://127.0.0.1:5173,http://localhost:5173,"
            "http://127.0.0.1:5174,http://localhost:5174,"
            "http://127.0.0.1:8765,http://localhost:8765,"
            # the job portal (Jobsearch) hands interview briefings over from its cheat sheet
            "http://127.0.0.1:4181,http://localhost:4181"
        )
    )

    @property
    def origin_list(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def cloud_translation_enabled(self) -> bool:
        return (
            self.interpreter_privacy_mode == "eu-cloud"
            and self.translator_provider == "openai_compat"
            and bool(self.llm_api_base.strip())
            and bool(self.llm_api_key.strip())
        )

    @property
    def cloud_asr_enabled(self) -> bool:
        return (
            self.interpreter_privacy_mode == "eu-cloud"
            and self.asr_provider in ("auto", "openai_compat")
            and bool(self.llm_api_base.strip())
            and bool(self.llm_api_key.strip())
        )
