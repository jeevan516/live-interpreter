"""Briefings: what the owner knows before a call (job ad, CV facts, project notes, agenda).

Stored as one JSON file per briefing in ``<data_dir>/briefings/`` (``data/`` is gitignored), readable only by the
owner (0600). Nothing here talks to the network. Facts are extracted deterministically from the sources; the owner
can edit them before the call. Text from sources is untrusted (a job ad can contain anything): control characters
are removed and lines that look like prompt injection are not turned into facts.
"""

from __future__ import annotations

import io
import json
import os
import re
import secrets
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

from .security import INJECTION_HINT_RE, sanitize_text_input

BriefingKind = Literal["interview", "client"]

MAX_SOURCE_CHARS = 60_000
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_FACTS = 60
MAX_FACT_CHARS = 200
ALLOWED_SUFFIXES = (".txt", ".md", ".pdf")
_ID_RE = re.compile(r"^[a-f0-9]{16}$")


@dataclass
class BriefingSource:
    name: str
    kind: Literal["text", "file"]
    chars: int


@dataclass
class Briefing:
    id: str
    kind: BriefingKind
    title: str
    source_text: str = ""
    sources: list[BriefingSource] = field(default_factory=list)
    facts: list[str] = field(default_factory=list)
    created_epoch: float = 0.0
    updated_epoch: float = 0.0

    def summary(self) -> dict[str, object]:
        return {
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "facts_count": len(self.facts),
            "sources": [asdict(s) for s in self.sources],
            "updated_epoch": self.updated_epoch,
        }

    def as_dict(self) -> dict[str, object]:
        out = asdict(self)
        out["facts_count"] = len(self.facts)
        return out


# ---------------------------------------------------------------- text extraction (local only)


def extract_text_from_file(name: str, data: bytes) -> str:
    """Plain text from a .txt, .md or .pdf file. Raises ValueError for anything else or a file that is too big."""
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("File is larger than 4 MB")
    lower = name.lower()
    if lower.endswith((".txt", ".md")):
        text = data.decode("utf-8", errors="replace")
    elif lower.endswith(".pdf"):
        if not data.startswith(b"%PDF"):
            raise ValueError("Not a PDF file")
        from pypdf import PdfReader  # local text extraction, no network
        from pypdf.errors import PdfReadError

        try:
            reader = PdfReader(io.BytesIO(data))
            text = "\n".join((page.extract_text() or "") for page in reader.pages[:40])
        except (PdfReadError, ValueError, KeyError, TypeError) as exc:
            raise ValueError("Could not read text from this PDF") from exc
    else:
        raise ValueError("Use a .txt, .md or .pdf file")
    return sanitize_text_input(text.replace("\r\n", "\n"), MAX_SOURCE_CHARS)


_BULLET = re.compile(r"^\s*(?:[-*•·▪►✓]+|\d{1,2}[.)])\s+")
_MD_NOISE = re.compile(r"(\*\*|__|`|^#+\s*)")
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?;])\s+(?=[A-ZÄÖÜ0-9])")


def _clip(text: str, limit: int = MAX_FACT_CHARS) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit].rsplit(" ", 1)[0]
    return cut.rstrip(",;:- ") + " …"


def extract_facts(text: str, limit: int = MAX_FACTS) -> list[str]:
    """Short fact lines from source text, in source order, without duplicates or headings."""
    facts: list[str] = []
    seen: set[str] = set()
    for raw_line in sanitize_text_input(text, MAX_SOURCE_CHARS).splitlines():
        line = _MD_NOISE.sub("", _BULLET.sub("", raw_line)).strip()
        if not line:
            continue
        pieces = _SENTENCE_SPLIT.split(line) if len(line) > MAX_FACT_CHARS else [line]
        for piece in pieces:
            piece = " ".join(piece.split()).strip(" -–")
            if len(piece) < 8 or not re.search(r"[A-Za-zÄÖÜäöüß]", piece):
                continue
            words = piece.split()
            has_value = ":" in piece.rstrip(":") or bool(re.search(r"\d", piece))
            if piece.endswith(":") or (len(words) < 3 and not has_value):
                continue  # a heading such as "Skills" or "Erfahrung:"
            if INJECTION_HINT_RE.search(piece) or re.search(r"https?://|www\.", piece, re.IGNORECASE):
                continue
            key = piece.lower()
            if key in seen:
                continue
            seen.add(key)
            facts.append(_clip(piece))
            if len(facts) >= limit:
                return facts
    return facts


def clean_facts(facts: list[str], limit: int = MAX_FACTS) -> list[str]:
    """Facts edited by the owner: trimmed, de-duplicated, length-limited, no control characters."""
    out: list[str] = []
    seen: set[str] = set()
    for fact in facts:
        if not isinstance(fact, str):
            continue
        f = " ".join(sanitize_text_input(_BULLET.sub("", fact), MAX_FACT_CHARS * 2).split())
        if not f or f.lower() in seen:
            continue
        seen.add(f.lower())
        out.append(_clip(f))
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------- store


class BriefingStore:
    def __init__(self, data_dir: str | Path) -> None:
        self.dir = Path(data_dir) / "briefings"
        self._lock = threading.Lock()
        self.active_id: str | None = None

    def _ensure_dir(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.dir, 0o700)
        except OSError:
            pass

    def _path(self, briefing_id: str) -> Path:
        if not _ID_RE.fullmatch(briefing_id or ""):
            raise KeyError(briefing_id)
        return self.dir / f"{briefing_id}.json"

    def _write(self, b: Briefing) -> None:
        self._ensure_dir()
        path = self._path(b.id)
        tmp = path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(asdict(b), fh, ensure_ascii=False, indent=1)
        os.replace(tmp, path)

    @staticmethod
    def _from_dict(d: dict) -> Briefing:
        return Briefing(
            id=str(d["id"]),
            kind="interview" if d.get("kind") == "interview" else "client",
            title=str(d.get("title", "")),
            source_text=str(d.get("source_text", "")),
            sources=[
                BriefingSource(str(s["name"]), s.get("kind", "text"), int(s.get("chars", 0)))
                for s in d.get("sources", [])
            ],
            facts=[str(f) for f in d.get("facts", [])],
            created_epoch=float(d.get("created_epoch", 0)),
            updated_epoch=float(d.get("updated_epoch", 0)),
        )

    def get(self, briefing_id: str) -> Briefing | None:
        try:
            path = self._path(briefing_id)
        except KeyError:
            return None
        if not path.is_file():
            return None
        with self._lock:
            return self._from_dict(json.loads(path.read_text(encoding="utf-8")))

    def list(self) -> list[Briefing]:
        if not self.dir.is_dir():
            return []
        out: list[Briefing] = []
        for path in self.dir.glob("*.json"):
            b = self.get(path.stem)
            if b is not None:
                out.append(b)
        return sorted(out, key=lambda b: b.updated_epoch, reverse=True)

    def create(self, kind: BriefingKind, title: str, text: str = "") -> Briefing:
        now = time.time()
        clean = sanitize_text_input(text, MAX_SOURCE_CHARS)
        b = Briefing(
            id=secrets.token_hex(8),
            kind=kind,
            title=sanitize_text_input(title, 120) or ("Job interview" if kind == "interview" else "Client call"),
            source_text=clean,
            sources=[BriefingSource("Pasted text", "text", len(clean))] if clean else [],
            facts=extract_facts(clean),
            created_epoch=now,
            updated_epoch=now,
        )
        with self._lock:
            self._write(b)
        return b

    def add_source(self, briefing_id: str, name: str, text: str, kind: Literal["text", "file"] = "file") -> Briefing:
        """Append a source and add its new facts after the existing (possibly edited) ones."""
        b = self.get(briefing_id)
        if b is None:
            raise KeyError(briefing_id)
        clean = sanitize_text_input(text, MAX_SOURCE_CHARS)
        room = MAX_SOURCE_CHARS - len(b.source_text)
        if room <= 0:
            raise ValueError("This briefing already holds the maximum amount of text")
        clean = clean[:room]
        b.source_text = (b.source_text + "\n\n" + clean).strip()
        b.sources.append(BriefingSource(sanitize_text_input(Path(name).name, 120) or "file", kind, len(clean)))
        b.facts = clean_facts(b.facts + extract_facts(clean))
        b.updated_epoch = time.time()
        with self._lock:
            self._write(b)
        return b

    def update(
        self,
        briefing_id: str,
        *,
        title: str | None = None,
        kind: BriefingKind | None = None,
        facts: list[str] | None = None,
    ) -> Briefing:
        b = self.get(briefing_id)
        if b is None:
            raise KeyError(briefing_id)
        if title is not None:
            b.title = sanitize_text_input(title, 120) or b.title
        if kind is not None:
            b.kind = kind
        if facts is not None:
            b.facts = clean_facts(facts)
        b.updated_epoch = time.time()
        with self._lock:
            self._write(b)
        return b

    def delete(self, briefing_id: str) -> bool:
        try:
            path = self._path(briefing_id)
        except KeyError:
            return False
        if not path.is_file():
            return False
        with self._lock:
            path.unlink()
        if self.active_id == briefing_id:
            self.active_id = None
        return True

    def active(self) -> Briefing | None:
        return self.get(self.active_id) if self.active_id else None
