"""Local model client: loopback only, model choice, streaming and failures."""

from __future__ import annotations

import json

import httpx
import pytest

from live_interpreter.local_llm import LocalLlm, LocalLlmError, validate_local_url


@pytest.mark.parametrize("url", ["http://127.0.0.1:11434", "http://localhost:11434/", "http://[::1]:11434"])
def test_validate_local_url_accepts_loopback(url: str) -> None:
    assert validate_local_url(url) == url.rstrip("/")


@pytest.mark.parametrize(
    "url",
    [
        "https://api.groq.com/openai/v1",
        "http://10.0.0.5:11434",
        "http://192.168.1.20:11434",
        "http://127.0.0.1.evil.com:11434",
        "ftp://127.0.0.1",
        "",
    ],
)
def test_validate_local_url_refuses_anything_else(url: str) -> None:
    with pytest.raises(ValueError):
        validate_local_url(url)
    with pytest.raises(ValueError):
        LocalLlm(url)


def _tags(names: list[str]) -> httpx.MockTransport:
    return httpx.MockTransport(lambda r: httpx.Response(200, json={"models": [{"name": n} for n in names]}))


async def test_status_prefers_qwen_then_any_chat_model() -> None:
    st = await LocalLlm(transport=_tags(["mxbai-embed-large", "spark-x2.5-1.7b", "qwen2.5:7b-instruct"])).status()
    assert st.available and st.model == "qwen2.5:7b-instruct"
    st = await LocalLlm(transport=_tags(["mxbai-embed-large", "other-chat"])).status()
    assert st.available and st.model == "other-chat"
    st = await LocalLlm(transport=_tags(["mxbai-embed-large"])).status()
    assert not st.available


async def test_status_configured_model_must_exist() -> None:
    st = await LocalLlm(model="qwen2.5:7b-instruct", transport=_tags(["spark-x2.5-1.7b"])).status()
    assert not st.available and "not installed" in st.detail


async def test_status_unreachable() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    st = await LocalLlm(transport=httpx.MockTransport(boom)).status()
    assert not st.available and "not reachable" in st.detail


async def test_stream_chat_yields_pieces_and_sends_bounded_request() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        lines = [{"message": {"content": "Hal"}}, {"message": {"content": "lo"}}, {"done": True}]
        return httpx.Response(200, content="\n".join(json.dumps(x) for x in lines).encode())

    llm = LocalLlm(transport=httpx.MockTransport(handler))
    out = [p async for p in llm.stream_chat([{"role": "user", "content": "hi"}], model="m", max_tokens=50)]
    assert out == ["Hal", "lo"]
    assert seen[0]["options"]["num_predict"] == 50 and seen[0]["think"] is False


async def test_stream_chat_errors_become_local_llm_error() -> None:
    llm = LocalLlm(transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    with pytest.raises(LocalLlmError):
        await llm.chat([{"role": "user", "content": "x"}], model="m")

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    with pytest.raises(LocalLlmError):
        await LocalLlm(transport=httpx.MockTransport(timeout)).chat([], model="m")

    err = httpx.MockTransport(lambda r: httpx.Response(200, content=b'{"error": "model not found"}\n'))
    with pytest.raises(LocalLlmError):
        await LocalLlm(transport=err).chat([], model="m")
