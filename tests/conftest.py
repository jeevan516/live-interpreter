"""Keep tests fast and offline: never load or download neural models."""

import os

os.environ.setdefault("MT_PROVIDER", "off")

import pytest  # noqa: E402

from live_interpreter.config import Settings  # noqa: E402


@pytest.fixture(autouse=True)
def _ignore_local_env_file(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests must not depend on the developer's .env (e.g. LOCAL_LLM_MODEL pointing at a real local model)."""
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    for key in ("LOCAL_LLM_BASE", "LOCAL_LLM_MODEL", "LOCAL_LLM_ENABLED"):
        monkeypatch.delenv(key, raising=False)
