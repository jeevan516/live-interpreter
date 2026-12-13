"""Local neural MT: placeholder protection and register swaps are unit-tested without a model;
the real model test is skipped unless the converted models are already downloaded."""

from __future__ import annotations

from pathlib import Path

import pytest

from live_interpreter.glossary import GlossaryEntry
from live_interpreter.local_mt import (
    _DU_SWAPS,
    _PH_RE,
    _SIE_SWAPS,
    LocalMtTranslator,
    mt_dependencies_available,
)

MODELS = Path(__file__).resolve().parents[1] / "models"
HAVE_MODELS = (
    mt_dependencies_available()
    and (MODELS / "opus-mt-de-en-ctranslate2" / "model.bin").is_file()
    and (MODELS / "opus-mt-en-de-ctranslate2" / "model.bin").is_file()
)


def test_placeholder_pattern_tolerates_spacing_and_case() -> None:
    assert _PH_RE.sub("X", "a XQ0Z b xq 12 z c") == "a X b X c"


def test_register_swap_tables() -> None:
    import re

    def apply(swaps: list[tuple[str, str]], text: str) -> str:
        for pat, rep in swaps:
            text = re.sub(pat, rep, text)
        return text

    assert apply(_DU_SWAPS, "Können Sie mir Ihre Datei schicken?") == "Kannst du mir deine Datei schicken?"
    assert apply(_SIE_SWAPS, "Kannst du meinen Bildschirm sehen?") == "Können Sie meinen Bildschirm sehen?"


def test_unavailable_model_returns_none_without_download(tmp_path: Path) -> None:
    mt = LocalMtTranslator(tmp_path, auto_download=False)
    assert mt.translate("Guten Morgen", "de", "en", "sie", []) is None
    assert mt.available("de", "en") is False


@pytest.mark.skipif(not HAVE_MODELS, reason="converted opus-mt models are not downloaded")
def test_real_model_protects_glossary_terms_and_register() -> None:
    mt = LocalMtTranslator(MODELS, auto_download=False)
    glossary = [GlossaryEntry("Ticket", "Ticket", "denglisch", keep_exact=True)]
    out = mt.translate("Können wir das Ticket heute noch deployen?", "de", "en", "sie", glossary)
    assert out is not None and "Ticket" in out, mt.last_error
    sie = mt.translate("Can you see my screen?", "en", "de", "sie", [])
    du = mt.translate("Can you see my screen?", "en", "de", "du", [])
    assert sie is not None and du is not None, mt.last_error
    assert "Sie" in sie and "du" in du
