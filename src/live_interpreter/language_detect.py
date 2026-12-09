"""Fast DE <-> EN language detection tolerant of mixed corporate Denglisch."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

LangCode = Literal["de", "en"]

_GERMAN_CHARS_RE = re.compile(r"[äöüßÄÖÜ]")

_DE_STOPWORDS = {
    "aber",
    "alle",
    "also",
    "am",
    "an",
    "auch",
    "auf",
    "aus",
    "bei",
    "bin",
    "bis",
    "bitte",
    "dann",
    "das",
    "dass",
    "dem",
    "den",
    "der",
    "des",
    "die",
    "dies",
    "diese",
    "doch",
    "du",
    "ein",
    "eine",
    "einem",
    "einen",
    "einer",
    "es",
    "euch",
    "für",
    "fuer",
    "geht",
    "genau",
    "gibt",
    "gut",
    "haben",
    "habt",
    "hat",
    "heute",
    "hier",
    "ich",
    "ihr",
    "im",
    "in",
    "ist",
    "ja",
    "jetzt",
    "kann",
    "können",
    "koennen",
    "kein",
    "keine",
    "klar",
    "kurz",
    "mal",
    "man",
    "mehr",
    "mein",
    "meine",
    "mit",
    "morgen",
    "muss",
    "müssen",
    "muessen",
    "nach",
    "nein",
    "nicht",
    "noch",
    "nur",
    "oder",
    "ohne",
    "schon",
    "sehr",
    "sein",
    "sind",
    "so",
    "soll",
    "termin",
    "über",
    "ueber",
    "und",
    "uns",
    "unser",
    "unter",
    "viel",
    "vom",
    "von",
    "vor",
    "wann",
    "warum",
    "was",
    "weil",
    "welche",
    "wenn",
    "wer",
    "werden",
    "wie",
    "wir",
    "wird",
    "wo",
    "wollen",
    "zu",
    "zum",
    "zur",
    "zusammen",
}

_EN_STOPWORDS = {
    "about",
    "all",
    "also",
    "am",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "because",
    "but",
    "by",
    "can",
    "could",
    "did",
    "do",
    "does",
    "for",
    "from",
    "get",
    "good",
    "got",
    "had",
    "has",
    "have",
    "here",
    "how",
    "i",
    "if",
    "in",
    "is",
    "it",
    "its",
    "just",
    "know",
    "let",
    "like",
    "may",
    "me",
    "more",
    "most",
    "my",
    "need",
    "no",
    "not",
    "now",
    "of",
    "on",
    "one",
    "or",
    "our",
    "out",
    "please",
    "right",
    "schedule",
    "see",
    "should",
    "so",
    "some",
    "thank",
    "thanks",
    "that",
    "the",
    "their",
    "them",
    "then",
    "there",
    "these",
    "they",
    "this",
    "to",
    "today",
    "tomorrow",
    "understand",
    "up",
    "us",
    "very",
    "want",
    "was",
    "we",
    "what",
    "when",
    "where",
    "which",
    "who",
    "why",
    "will",
    "with",
    "would",
    "yes",
    "you",
    "your",
}

# German morphological/verbal cues that frequently appear even when nouns are English ("deployen").
_DE_VERB_SUFFIX_RE = re.compile(r"\b[a-zäöüß]{4,}(en|ung|heit|keit|schaft)\b")


@dataclass(frozen=True)
class DetectionResult:
    language: LangCode
    confidence: float
    de_score: float
    en_score: float
    is_mixed_denglisch: bool = False


def detect_language(text: str, preferred_default: LangCode = "de") -> DetectionResult:
    """Classify text cleanly between German (`de`) and English (`en`)."""
    cleaned = text.strip()
    if not cleaned:
        return DetectionResult(preferred_default, 0.5, 0.0, 0.0, False)

    tokens = re.findall(r"[A-Za-zÄÖÜäöüß]+", cleaned.lower())
    if not tokens:
        return DetectionResult(preferred_default, 0.5, 0.0, 0.0, False)

    de_hits = sum(1 for t in tokens if t in _DE_STOPWORDS)
    en_hits = sum(1 for t in tokens if t in _EN_STOPWORDS)
    diacritic_bonus = 2.2 * len(_GERMAN_CHARS_RE.findall(cleaned))
    suffix_bonus = 0.4 * len(_DE_VERB_SUFFIX_RE.findall(cleaned.lower()))

    de_score = de_hits * 1.4 + diacritic_bonus + suffix_bonus
    en_score = en_hits * 1.3

    mixed = de_hits > 0 and en_hits > 0 and min(de_score, en_score) >= 1.3
    total = de_score + en_score
    if total == 0:
        return DetectionResult(preferred_default, 0.55, 0.0, 0.0, False)

    if de_score >= en_score:
        conf = min(0.99, round(0.55 + 0.44 * ((de_score - en_score) / max(total, 1.0)), 2))
        return DetectionResult("de", conf, round(de_score, 2), round(en_score, 2), mixed)

    conf = min(0.99, round(0.55 + 0.44 * ((en_score - de_score) / max(total, 1.0)), 2))
    return DetectionResult("en", conf, round(de_score, 2), round(en_score, 2), mixed)


@dataclass
class LanguageTracker:
    """Applies mild hysteresis so single filler words do not flip active speaker language."""

    last_lang: LangCode = "de"

    def classify_turn(self, text: str, explicit_hint: LangCode | None = None) -> DetectionResult:
        if explicit_hint in ("de", "en"):
            self.last_lang = explicit_hint
            return DetectionResult(
                explicit_hint, 0.99, 1.0 if explicit_hint == "de" else 0.0, 1.0 if explicit_hint == "en" else 0.0, False
            )

        result = detect_language(text, preferred_default=self.last_lang)
        # Require stronger evidence to flip when the utterance is very short (1-2 words).
        word_count = len(text.split())
        if word_count <= 2 and result.confidence < 0.72:
            return DetectionResult(
                self.last_lang,
                0.65,
                result.de_score,
                result.en_score,
                result.is_mixed_denglisch,
            )
        self.last_lang = result.language
        return result
