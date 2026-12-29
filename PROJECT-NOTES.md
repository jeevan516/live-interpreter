# Live Interpreter: project notes

_Last updated: 29 Dec 2026_

## Project

**Live Interpreter** is a German ↔ English live interpreter that runs on my own computer, for Google Meet, Teams Web
(Chrome extension with side panel and tab capture) and the Teams desktop app (virtual audio cable).

- **Problem:** I work with German clients and go to German job interviews. My German is B1, my English C1. I need to
  understand what is said and, more and more, answer in German myself.
- **Data:** the call audio (captured locally, never sent to a cloud service by default), an enterprise/Denglisch
  glossary, my corrections from the live test, and, since this update, **briefings** I write before a call (job ad, CV
  facts, project notes, agenda) stored in the gitignored `data/briefings/`.
- **Goal:** subtitles and translations in real time, quick German replies in the right register (Sie/du), and
  answers I can read aloud in simple German that only use facts I gave it.

## Approach

1. Local FastAPI + WebSocket server (`src/live_interpreter/`): speech to text with faster-whisper, DE/EN detection
   with Denglisch handling, local neural translation (opus-mt via CTranslate2) with glossary placeholders and a rule
   fallback, Sie/du register, half-duplex echo gate, TTS, Prometheus metrics, firewall and rate limits.
2. Chrome MV3 extension: tab capture, side panel with status strip, start-on-demand via a native messaging host,
   push-to-talk, quick replies, suggested replies from an offline intent bank (optional cloud LLM, sanitised).
3. React web app: start page, "Try it live" test with feedback and corrections, meeting test guide, dashboard.
4. **Briefings (this update):** store (`briefings.py`, JSON per briefing, 0600), local text extraction for .txt/.md/.pdf
   (`pypdf`), deterministic fact sheet (bullets, no headings, links or injection-like lines), owner edits facts
   before the call; optional fact suggestions from the local model, checked against the source.
5. **Answers (this update, `answers.py`):** detect the question (8 interview types for job interviews, otherwise the
   existing intents), pick matching facts, answer instantly from those facts (German via the local translator) with
   key points, fall back to honest bank replies or a polite salary deferral when the briefing does not cover it.
   Then the local model (`local_llm.py`, loopback-only Ollama-compatible API, streaming, timeouts) rewrites the
   matching facts into B1 sentences; a guard drops every sentence pair with numbers, names, organisations, skills,
   dates or language levels not in the facts or question, any German claim above B1 / English above C1, wrong
   Sie/du, links, or repeats.
6. **Cloud lock:** while a briefing is active the engine suspends the cloud translator and cloud suggestions, and
   switching to EU cloud returns 409 (tested).
7. **Read-aloud view** in the side panel (default while a briefing is active): pinned question DE/EN, answer one
   clause per line in 26 px bold, English meaning, key-point chips, ← → / J K / 1-3 shortcuts, auto-advance on the
   next question, streamed model drafts, "Say this" (German TTS, into the call when the WebRTC mic is on), EN/DE labels,
   40 px targets. Briefings page in the web app (`/#briefings`) with a "test a question" box.
8. Tests with made-up briefings only (fake person, fake employer, fake job ad); latency measured with
   `scripts/bench_answers.py`.

## Results

| What | Result (29 Dec 2026, this Mac) |
|---|---|
| Python tests (`uv run pytest`) | 186 passed, 2 skipped (was 107 passed, 2 skipped; +79 for briefings, answers, guard, local model, API, WebSocket, cloud lock) |
| Side panel logic (`node --test tests_js/*.test.js`) | 21 pass (was 11) |
| Web tests (`npm test`) | 7 pass (was 5); `npm run lint`, `npm run build`, `npm audit` (0 vulnerabilities) pass |
| Local model serving answers | `spark-x2.5-1.7b` (llama.cpp behind an Ollama-compatible bridge on 127.0.0.1:11434) |
| Instant facts answer (no model), 10 questions | max 0.7 ms |
| Model first token, median of 10 (5 questions × 2) | 97 ms |
| First streamed German text, median | 77 ms |
| Full guarded model answer, median | 784 ms |
| `qwen2.5:7b-instruct` pull | not possible: the bridge has no `/api/pull` (HTTP 404); manual commands documented |
| Answer quality with the 1.7B model | grounded but with word mistakes (e.g. "kurze Sprünge" for "short sprints"); the guard cannot catch wrong wording, only invented facts |

## Future engineering

- Run `qwen2.5:7b-instruct` (or similar 7B) locally and compare answer quality and latency with the 1.7B model on the
  same 5 questions.
- Test in a real Meet/Teams call end to end (tab capture → question detection → read-aloud) and tune question
  detection on real speech-recognition output (missing question marks, split sentences).
- Embedding-based fact matching (mxbai-embed-large is already available locally) instead of keyword overlap.
- A grammar check of model sentences (e.g. a German-to-English back-translation compare) to catch wrong words.
- Remember which suggested answer I picked, to rank answers better next time.
- Rebuild the slide deck with the briefing/read-aloud results.

## Update log

- 29 Dec 2026: Briefings and read-aloud answers: local briefing store with .txt/.md/.pdf extraction and editable fact
  sheet, answers in simple German from the active briefing only (interview helpers, fact guard, B1/C1 language cap,
  honest fallbacks), loopback-only local model with streaming, cloud locked while a briefing is active, read-aloud view
  in the side panel and a Briefings page in the web app. 186 + 21 + 7 tests pass; median full answer 784 ms with
  spark-x2.5-1.7b.
