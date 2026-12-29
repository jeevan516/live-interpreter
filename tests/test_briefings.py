"""Briefing store and deterministic fact extraction (made-up data only)."""

from __future__ import annotations

import stat

import pytest

from fake_briefing import FAKE_CV, FAKE_JOB_AD, minimal_pdf
from live_interpreter.briefings import (
    MAX_FILE_BYTES,
    BriefingStore,
    clean_facts,
    extract_facts,
    extract_text_from_file,
)


def test_extract_facts_keeps_bullets_drops_headings() -> None:
    facts = extract_facts(FAKE_CV)
    assert "4 years as Data Analyst at Musterfirma GmbH" in facts
    assert "Languages: German B1 (DTZ), English C1" in facts
    assert "Profil" not in facts and "Erfahrung" not in facts and "Alex Beispiel" not in facts
    assert all(not f.startswith(("-", "#")) for f in facts)


def test_extract_facts_drops_injection_and_links_and_duplicates() -> None:
    facts = extract_facts(FAKE_JOB_AD + "\n- Deutsch C1 erforderlich\n")
    assert not any("ignore" in f.lower() for f in facts)
    assert not any("http" in f for f in facts)
    assert facts.count("Deutsch C1 erforderlich") == 1


def test_extract_facts_splits_long_paragraphs() -> None:
    para = " ".join(["Ich habe ein Projekt mit vielen Teilen geleitet und dokumentiert."] * 6)
    facts = extract_facts(para)
    assert facts and all(len(f) <= 202 for f in facts)


def test_clean_facts_trims_and_limits() -> None:
    out = clean_facts(["  - Fact one here ", "fact one here", "", "x" * 500, 3])  # type: ignore[list-item]
    assert out[0] == "Fact one here"
    assert len(out) == 2
    assert len(out[1]) <= 202


def test_store_roundtrip_private_files(tmp_path) -> None:
    store = BriefingStore(tmp_path)
    b = store.create("interview", "Beispiel AG, Data Analyst", FAKE_CV)
    assert b.facts and b.sources[0].kind == "text"
    path = tmp_path / "briefings" / f"{b.id}.json"
    assert path.is_file()
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert store.get(b.id).title == "Beispiel AG, Data Analyst"
    assert [x.id for x in store.list()] == [b.id]

    store.update(b.id, facts=["Edited fact one", "Edited fact two"], title="New title", kind="client")
    again = store.get(b.id)
    assert again.facts == ["Edited fact one", "Edited fact two"] and again.kind == "client"

    store.add_source(b.id, "job.md", FAKE_JOB_AD)
    added = store.get(b.id)
    assert added.facts[:2] == ["Edited fact one", "Edited fact two"]  # edits stay first
    assert "Deutsch C1 erforderlich" in added.facts
    assert added.sources[-1].name == "job.md"

    store.active_id = b.id
    assert store.active().id == b.id
    assert store.delete(b.id) is True
    assert store.active_id is None and store.get(b.id) is None


@pytest.mark.parametrize("bad", ["../etc/passwd", "abc", "", "0123456789abcdef0"])
def test_store_rejects_bad_ids(tmp_path, bad: str) -> None:
    store = BriefingStore(tmp_path)
    assert store.get(bad) is None
    assert store.delete(bad) is False


def test_extract_text_txt_md_pdf() -> None:
    assert "Musterfirma" in extract_text_from_file("cv.txt", FAKE_CV.encode())
    assert "Musterfirma" in extract_text_from_file("notes.MD", FAKE_CV.encode())
    assert "Alex Beispiel Data Analyst" in extract_text_from_file("cv.pdf", minimal_pdf("Alex Beispiel Data Analyst"))


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("cv.docx", b"PK..."),
        ("cv.pdf", b"not a pdf"),
        ("cv.txt", b"x" * (MAX_FILE_BYTES + 1)),
    ],
)
def test_extract_text_refuses_other_files(name: str, data: bytes) -> None:
    with pytest.raises(ValueError):
        extract_text_from_file(name, data)
