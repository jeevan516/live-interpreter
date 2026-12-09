"""Enterprise German / English / Denglisch office glossary store."""

from __future__ import annotations

import re
from dataclasses import dataclass, field


@dataclass(frozen=True)
class GlossaryEntry:
    """Single directional or bidirectional corporate term mapping."""

    de: str
    en: str
    category: str = "corporate"
    keep_exact: bool = False


DEFAULT_GLOSSARY: list[GlossaryEntry] = [
    GlossaryEntry("Abnahme", "client sign-off", "delivery"),
    GlossaryEntry("Lastenheft", "business requirements spec", "requirements"),
    GlossaryEntry("Pflichtenheft", "functional specification", "requirements"),
    GlossaryEntry("Fachbereich", "business department", "org"),
    GlossaryEntry("Rücksprache", "alignment / consultation", "workflow"),
    GlossaryEntry("Freigabe", "approval", "governance"),
    GlossaryEntry("Betriebsrat", "works council", "governance"),
    GlossaryEntry("DSGVO", "GDPR", "compliance"),
    GlossaryEntry("Schnittstelle", "interface / API", "tech"),
    GlossaryEntry("Einsatz", "production deployment", "ops"),
    GlossaryEntry("Störung", "incident / outage", "ops"),
    GlossaryEntry("Bereitstellung", "provisioning / rollout", "ops"),
    GlossaryEntry("Terminverschiebung", "rescheduling", "calendar"),
    GlossaryEntry("Urlaubsantrag", "leave request", "hr"),
    GlossaryEntry("Krankmeldung", "sick leave notice", "hr"),
    GlossaryEntry("Vertretung", "backup / stand-in", "org"),
    GlossaryEntry("Ticket", "Ticket", "denglisch", keep_exact=True),
    GlossaryEntry("Sprint", "Sprint", "denglisch", keep_exact=True),
    GlossaryEntry("Deployment", "Deployment", "denglisch", keep_exact=True),
    GlossaryEntry("Kubernetes", "Kubernetes", "denglisch", keep_exact=True),
    GlossaryEntry("Release", "Release", "denglisch", keep_exact=True),
]


@dataclass
class GlossaryStore:
    """In-memory glossary manager with word-boundary matching for live translation."""

    entries: dict[str, GlossaryEntry] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.entries:
            for item in DEFAULT_GLOSSARY:
                self.entries[item.de.lower()] = item

    def list_entries(self) -> list[GlossaryEntry]:
        return sorted(self.entries.values(), key=lambda e: e.de.lower())

    def upsert(self, de: str, en: str, category: str = "custom", keep_exact: bool = False) -> GlossaryEntry:
        clean_de = de.strip()
        clean_en = en.strip()
        if not clean_de or not clean_en:
            raise ValueError("Both German and English terms must be non-empty.")
        entry = GlossaryEntry(de=clean_de, en=clean_en, category=category.strip() or "custom", keep_exact=keep_exact)
        self.entries[clean_de.lower()] = entry
        return entry

    def delete(self, de_term: str) -> bool:
        return self.entries.pop(de_term.strip().lower(), None) is not None

    def find_matches(self, text: str, source_lang: str) -> list[GlossaryEntry]:
        """Return glossary entries whose source-language term appears cleanly in `text`."""
        matches: list[GlossaryEntry] = []
        for entry in self.entries.values():
            needle = entry.de if source_lang == "de" else entry.en
            if not needle:
                continue
            pattern = rf"(?i)(?<!\w){re.escape(needle)}(?!\w)"
            if re.search(pattern, text):
                matches.append(entry)
        return matches
