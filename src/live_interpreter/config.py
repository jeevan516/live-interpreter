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

    whisper_model_size: Literal["tiny", "base", "small"] = Field(default="small")

    translator_provider: Literal["offline", "openai_compat"] = Field(default="offline")
    llm_api_base: str = Field(default="")
    llm_api_key: str = Field(default="")
    llm_model: str = Field(default="llama-3.3-70b-versatile")

    allowed_origins: str = Field(
        default=("http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:8765,http://localhost:8765")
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
