"""Local neural machine translation (Helsinki-NLP opus-mt de<->en, CTranslate2 int8, CPU).

Optional: needs `uv sync --extra local-mt`. The converted models (about 75 MB each) are downloaded once from the
Hugging Face hub into the gitignored `models/` folder. Everything runs on this computer afterwards.

Glossary terms are protected: each matched term is swapped for a placeholder before translation and replaced by
the glossary translation afterwards, so "Ticket", "Sprint" or "Abnahme" are never mistranslated.
"""

from __future__ import annotations

import re
import threading
from pathlib import Path

from .glossary import GlossaryEntry

_REPOS = {
    ("de", "en"): "gaudi/opus-mt-de-en-ctranslate2",
    ("en", "de"): "gaudi/opus-mt-en-de-ctranslate2",
}

# Marian copes best with a short, rare-looking alphanumeric token that it copies through unchanged.
_PH = "XQ{}Z"
_PH_RE = re.compile(r"XQ\s*(\d+)\s*Z", re.IGNORECASE)

# Informal register for EN->DE: opus-mt writes formal "Sie" German; these swaps cover the common office cases.
_DU_SWAPS: list[tuple[str, str]] = [
    (r"\bKönnten Sie\b", "Könntest du"),
    (r"\bKönnen Sie\b", "Kannst du"),
    (r"\bWürden Sie\b", "Würdest du"),
    (r"\bHaben Sie\b", "Hast du"),
    (r"\bSind Sie\b", "Bist du"),
    (r"\bWerden Sie\b", "Wirst du"),
    (r"\bWollen Sie\b", "Willst du"),
    (r"\bMüssen Sie\b", "Musst du"),
    (r"\bSollten Sie\b", "Solltest du"),
    (r"\bmit Ihnen\b", "mit dir"),
    (r"\bbei Ihnen\b", "bei dir"),
    (r"\bfür Sie\b", "für dich"),
    (r"\bIhnen\b", "dir"),
    (r"\bIhre\b", "deine"),
    (r"\bIhren\b", "deinen"),
    (r"\bIhrem\b", "deinem"),
    (r"\bIhrer\b", "deiner"),
    (r"\bIhr\b", "dein"),
    (r"\bSie können\b", "du kannst"),
    (r"\bSie haben\b", "du hast"),
    (r"\bSie sind\b", "du bist"),
    (r"\bSie\b", "du"),
]


# Formal register for EN->DE: opus-mt sometimes picks informal "du" for an English "you".
_SIE_SWAPS: list[tuple[str, str]] = [
    (r"\bKannst du\b", "Können Sie"),
    (r"\bKönntest du\b", "Könnten Sie"),
    (r"\bHast du\b", "Haben Sie"),
    (r"\bBist du\b", "Sind Sie"),
    (r"\bWirst du\b", "Werden Sie"),
    (r"\bWillst du\b", "Wollen Sie"),
    (r"\bMusst du\b", "Müssen Sie"),
    (r"\bSollst du\b", "Sollen Sie"),
    (r"\bmit dir\b", "mit Ihnen"),
    (r"\bbei dir\b", "bei Ihnen"),
    (r"\bfür dich\b", "für Sie"),
    (r"\bdeine\b", "Ihre"),
    (r"\bdeinen\b", "Ihren"),
    (r"\bdeinem\b", "Ihrem"),
    (r"\bdeiner\b", "Ihrer"),
    (r"\bdein\b", "Ihr"),
]


def mt_dependencies_available() -> bool:
    try:
        import ctranslate2  # noqa: F401
        import sentencepiece  # noqa: F401
    except ImportError:
        return False
    return True


class LocalMtTranslator:
    def __init__(self, models_dir: str | Path, auto_download: bool = True, threads: int = 2) -> None:
        self.models_dir = Path(models_dir)
        self.auto_download = auto_download
        self.threads = threads
        self._lock = threading.Lock()
        self._loaded: dict[tuple[str, str], tuple[object, object, object]] = {}
        self._failed: set[tuple[str, str]] = set()
        self.last_error = ""

    def _model_path(self, pair: tuple[str, str]) -> Path:
        return self.models_dir / _REPOS[pair].split("/")[1]

    def _load(self, pair: tuple[str, str]) -> tuple[object, object, object] | None:
        if pair in self._loaded:
            return self._loaded[pair]
        if pair in self._failed or not mt_dependencies_available():
            return None
        with self._lock:
            if pair in self._loaded:
                return self._loaded[pair]
            try:
                import ctranslate2
                import sentencepiece as spm

                path = self._model_path(pair)
                if not (path / "model.bin").is_file():
                    if not self.auto_download:
                        self._failed.add(pair)
                        return None
                    from huggingface_hub import snapshot_download

                    snapshot_download(repo_id=_REPOS[pair], local_dir=str(path))
                translator = ctranslate2.Translator(
                    str(path), device="cpu", compute_type="int8", inter_threads=1, intra_threads=self.threads
                )
                src = spm.SentencePieceProcessor(model_file=str(path / "source.spm"))
                tgt = spm.SentencePieceProcessor(model_file=str(path / "target.spm"))
                self._loaded[pair] = (translator, src, tgt)
                return self._loaded[pair]
            except Exception as exc:
                self.last_error = repr(exc)
                self._failed.add(pair)
                return None

    def available(self, source: str, target: str) -> bool:
        return self._load((source, target)) is not None  # type: ignore[arg-type]

    def backend_name(self) -> str:
        if not mt_dependencies_available():
            return "rules (install --extra local-mt for neural MT)"
        ready = [f"{s}-{t}" for (s, t) in _REPOS if (s, t) in self._loaded]
        return "opus-mt-ct2:" + "+".join(ready) if ready else "opus-mt-ct2 (not loaded yet)"

    def warm_up(self) -> None:
        for pair in _REPOS:
            if self._load(pair) is not None:
                try:
                    self.translate("Guten Morgen" if pair[0] == "de" else "Good morning", pair[0], pair[1], "sie", [])
                except Exception:  # noqa: S110 - best effort
                    pass

    def translate(
        self, text: str, source: str, target: str, formality: str, glossary: list[GlossaryEntry]
    ) -> str | None:
        """Translate one sentence; returns None when the model is not available."""
        loaded = self._load((source, target))  # type: ignore[arg-type]
        if loaded is None:
            return None
        translator, sp_src, sp_tgt = loaded

        # protect glossary terms (longest first) with placeholders
        protected: dict[int, str] = {}
        work = text.strip()
        ordered = sorted(glossary, key=lambda e: len(e.de if source == "de" else e.en), reverse=True)
        for entry in ordered:
            needle = entry.de if source == "de" else entry.en
            pattern = re.compile(rf"(?i)(?<!\w){re.escape(needle)}(?!\w)")
            if pattern.search(work):
                idx = len(protected)
                target_term = needle if entry.keep_exact else (entry.en if source == "de" else entry.de)
                protected[idx] = target_term.split(" / ")[0]  # glossary values may list alternatives
                work = pattern.sub(_PH.format(idx), work, count=1)

        pieces = [*sp_src.encode(work, out_type=str), "</s>"]  # type: ignore[attr-defined]
        res = translator.translate_batch(  # type: ignore[attr-defined]
            [pieces], beam_size=2, max_decoding_length=256, repetition_penalty=1.1
        )
        out_text = sp_tgt.decode(res[0].hypotheses[0])  # type: ignore[attr-defined]

        def restore(m: re.Match[str]) -> str:
            return protected.get(int(m.group(1)), m.group(0))

        out_text = _PH_RE.sub(restore, out_text).strip()
        if source == "en" and target == "de":
            for pat, rep in _DU_SWAPS if formality == "du" else _SIE_SWAPS:
                out_text = re.sub(pat, rep, out_text)
        return out_text[:1].upper() + out_text[1:] if out_text else out_text
