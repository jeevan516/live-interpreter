"""Client for a local Ollama-compatible chat API (Ollama itself or a llama.cpp bridge on this computer).

Briefing facts (CV, project notes) must never leave the computer, so the base URL must point to a loopback
address; anything else is refused when the client is created. Requests stream token by token (NDJSON, Ollama
``/api/chat``) and are bounded by a first-token timeout and a total timeout.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

logger = logging.getLogger(__name__)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
PREFERRED_MODELS = ("qwen2.5:7b-instruct", "qwen2.5:7b", "spark-x2.5-1.7b")
_EMBED_HINTS = ("embed", "bge", "e5-", "minilm")


class LocalLlmError(RuntimeError):
    """The local model did not answer in time or answered with an error."""


def validate_local_url(url: str) -> str:
    """Return the URL without a trailing slash; raise ValueError unless it is http(s) on a loopback host."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Local model URL must look like http://127.0.0.1:11434")
    if parsed.hostname.lower() not in LOOPBACK_HOSTS:
        raise ValueError("Local model URL must point to this computer (127.0.0.1, localhost or ::1)")
    return url.strip().rstrip("/")


@dataclass
class LocalLlmStatus:
    available: bool
    model: str
    base_url: str
    models: list[str]
    detail: str = ""


class LocalLlm:
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:11434",
        model: str = "",
        first_token_timeout_s: float = 4.0,
        total_timeout_s: float = 15.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = validate_local_url(base_url)
        self.configured_model = model.strip()
        self.first_token_timeout_s = first_token_timeout_s
        self.total_timeout_s = total_timeout_s
        self.transport = transport
        self._status: LocalLlmStatus | None = None
        self._status_at = 0.0

    def _client(self, timeout: float) -> httpx.AsyncClient:
        # trust_env=False: never route a loopback request through a proxy from the environment
        return httpx.AsyncClient(timeout=timeout, transport=self.transport, trust_env=False)

    @staticmethod
    def pick_model(names: list[str], configured: str = "") -> str:
        if configured:
            return configured if configured in names else ""
        for preferred in PREFERRED_MODELS:
            if preferred in names:
                return preferred
        for name in names:
            if not any(h in name.lower() for h in _EMBED_HINTS):
                return name
        return ""

    async def status(self, max_age_s: float = 30.0) -> LocalLlmStatus:
        if self._status is not None and time.monotonic() - self._status_at < max_age_s:
            return self._status
        try:
            async with self._client(2.0) as client:
                resp = await client.get(f"{self.base_url}/api/tags")
                resp.raise_for_status()
                names = [str(m.get("name") or m.get("model") or "") for m in resp.json().get("models", [])]
                names = [n for n in names if n]
        except (httpx.HTTPError, ValueError, AttributeError) as exc:
            st = LocalLlmStatus(
                False, self.configured_model, self.base_url, [], f"not reachable ({type(exc).__name__})"
            )
        else:
            model = self.pick_model(names, self.configured_model)
            detail = "" if model else f"model {self.configured_model or '(any chat model)'} not installed"
            st = LocalLlmStatus(bool(model), model or self.configured_model, self.base_url, names, detail)
        self._status, self._status_at = st, time.monotonic()
        return st

    async def stream_chat(
        self,
        messages: list[dict[str, str]],
        *,
        model: str,
        max_tokens: int = 220,
        temperature: float = 0.2,
    ) -> AsyncIterator[str]:
        """Yield text pieces. Raises LocalLlmError on timeout or a server error."""
        body = {
            "model": model,
            "stream": True,
            "think": False,
            "messages": messages,
            "options": {"num_predict": max_tokens, "temperature": temperature},
        }
        started = time.monotonic()
        got_first = False
        try:
            async with self._client(self.first_token_timeout_s) as client:
                async with client.stream("POST", f"{self.base_url}/api/chat", json=body) as resp:
                    if resp.status_code != 200:
                        raise LocalLlmError(f"local model answered HTTP {resp.status_code}")
                    async for line in resp.aiter_lines():
                        if time.monotonic() - started > self.total_timeout_s:
                            raise LocalLlmError("local model took too long")
                        if not line.strip():
                            continue
                        try:
                            data = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if data.get("error"):
                            raise LocalLlmError("local model reported an error")
                        piece = (data.get("message") or {}).get("content") or data.get("response") or ""
                        if piece:
                            if not got_first and time.monotonic() - started > self.first_token_timeout_s:
                                raise LocalLlmError("local model was too slow to start")
                            got_first = True
                            yield piece
                        if data.get("done"):
                            break
        except httpx.TimeoutException as exc:
            raise LocalLlmError("local model timed out") from exc
        except httpx.HTTPError as exc:
            raise LocalLlmError(f"local model not reachable ({type(exc).__name__})") from exc

    async def chat(self, messages: list[dict[str, str]], *, model: str, max_tokens: int = 220) -> str:
        parts: list[str] = []
        async for piece in self.stream_chat(messages, model=model, max_tokens=max_tokens):
            parts.append(piece)
        return "".join(parts)
