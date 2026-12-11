"""Local-only store for live-test feedback (thumbs + corrected translations).

Records live in a JSON-lines file under the (gitignored) data/ directory. Nothing leaves the machine.
A correction also acts as a "memory": the next time the exact same sentence is interpreted, the corrected
translation is used instead of the machine translation.
"""

from __future__ import annotations

import json
import re
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

Rating = Literal["up", "down"]


def normalize_sentence(text: str) -> str:
    """Case/punctuation/whitespace-insensitive key used to match a corrected sentence."""
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", text.casefold())).strip()


@dataclass
class FeedbackRecord:
    id: str
    rating: Rating
    source_text: str
    translated_text: str
    source_lang: str
    target_lang: str
    correction: str = ""
    note: str = ""
    provider: str = ""
    latency_ms: float = 0.0
    stage_latencies: dict[str, float] | None = None
    input_mode: str = "text"
    glossary_added: bool = False
    created_epoch: float = field(default_factory=time.time)


class FeedbackStore:
    def __init__(self, directory: str | Path) -> None:
        self.path = Path(directory) / "live_test_feedback.jsonl"
        self._lock = threading.Lock()

    def _read(self) -> list[FeedbackRecord]:
        if not self.path.is_file():
            return []
        records: list[FeedbackRecord] = []
        for line in self.path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                records.append(FeedbackRecord(**json.loads(line)))
            except (json.JSONDecodeError, TypeError):
                continue  # skip a damaged line instead of losing the whole file
        return records

    def _write(self, records: list[FeedbackRecord]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text("".join(json.dumps(asdict(r), ensure_ascii=False) + "\n" for r in records), encoding="utf-8")
        tmp.replace(self.path)

    def list(self) -> list[FeedbackRecord]:
        with self._lock:
            return sorted(self._read(), key=lambda r: r.created_epoch, reverse=True)

    def add(self, **fields: object) -> FeedbackRecord:
        with self._lock:
            records = self._read()
            rec = FeedbackRecord(id=uuid.uuid4().hex[:10], **fields)  # type: ignore[arg-type]
            records.append(rec)
            self._write(records)
            return rec

    def delete(self, record_id: str) -> bool:
        with self._lock:
            records = self._read()
            kept = [r for r in records if r.id != record_id]
            if len(kept) == len(records):
                return False
            self._write(kept)
            return True

    def mark_glossary_added(self, record_id: str) -> FeedbackRecord | None:
        with self._lock:
            records = self._read()
            found: FeedbackRecord | None = None
            for r in records:
                if r.id == record_id:
                    r.glossary_added = True
                    found = r
            if found is not None:
                self._write(records)
            return found

    def lookup_correction(self, source_text: str) -> str | None:
        """Newest non-empty correction for this sentence, or None."""
        key = normalize_sentence(source_text)
        if not key:
            return None
        for rec in self.list():  # newest first
            if rec.correction.strip() and normalize_sentence(rec.source_text) == key:
                return rec.correction.strip()
        return None
