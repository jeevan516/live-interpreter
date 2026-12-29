# Live Interpreter — Real-Time DE <-> EN Voice & Subtitle Bridge

Bidirectional **German ↔ English** live voice interpreter built for **Microsoft Teams Desktop** and **Chrome (MS Teams Web / Google Meet)** — tailored for international engineers working with German enterprise clients.

## Key Capabilities

- **Dual Mode (Desktop Teams + Browser Calls)**:
  - **Chrome Extension (Manifest V3)**: Side-panel live HUD with `chrome.tabCapture` offscreen audio analysis, bilingual subtitle feed, and an opt-in WebRTC `getUserMedia` virtual mic shim for Teams Web / Google Meet.
  - **Microsoft Teams Desktop Bridge**: Local FastAPI + WebSocket server (`127.0.0.1:8765`) with VB-Cable / BlackHole device diagnostics (`GET /api/devices`).
- **Denglisch & Enterprise Glossary**: Recognizes mixed business/IT sentences (*"Können wir das Ticket heute noch im Sprint deployen?"*, *Abnahme*, *Lastenheft*, *Fachbereich*) cleanly without breaking acronyms.
- **German Register Control (`Sie` vs `Du`)**: Toggle between external client formality (*Sie*) and internal agile team tone (*Du*).
- **Half-Duplex Echo Gate & Push-to-Talk**: Prevents infinite self-translation loops when speaking English or playing German audio back into the call.
- **Instant German Backchannels (~50 ms)**: One-click localized acknowledgements (*"Alles klar, ich habe das verstanden"*, *"Kurze Rückfrage..."*).
- **Local DSGVO Privacy Mode (`local-only`)**: Works offline with zero external audio transmission by default, with optional HTTPS EU-cloud LLM support and Prometheus `/metrics`.

## Try it live (test the interpreter once, then improve it)

Start the server, open <http://127.0.0.1:8765/> and press the amber **Try it live** button (or open `/#live`).

1. **Allow microphone**, then hold **Hold to talk** (or the space bar) and say a sentence. Or type one, or click a sample
   (including Denglisch such as *"Können wir das Ticket heute noch im Sprint deployen?"*).
2. You see the transcript, detected language and direction, glossary hits, a rough/good flag for the translation and the
   time of each step (speech to text, translation, spoken voice). **Play spoken translation** creates the voice on demand.
3. Rate it (Good / Needs work) and write a better translation. Feedback is saved **locally** in
   `data/live_test_feedback.jsonl` (gitignored) and listed on the page. A correction is remembered: the same sentence is
   translated with your text next time. **Add to word list** turns a try into a glossary term. Download everything as JSON.

Privacy: audio goes only to the server on your computer (Whisper runs locally; no Web Speech API, no cloud). On the
GitHub Pages demo there is no server, so the page says so, shows the start command, and only the typed/sample path works
with the small browser demo engine (not the real pipeline, no real timings).

API additions: `GET/POST /api/feedback`, `DELETE /api/feedback/{id}`, `POST /api/feedback/{id}/glossary`, `POST /api/tts`.
Design system: see [DESIGN.md](DESIGN.md).

![Start page](docs/screenshots/home-dark-1440.png)
![Try it live](docs/screenshots/live-mic-dark-1440.png)
![Light theme, 390 px](docs/screenshots/live-light-390.png)
![Without a server](docs/screenshots/live-offline-light-1440.png)

## Chrome side panel: starts the server for you, suggests replies

![Side panel, dark](docs/screenshots/sidepanel-dark-400.png)
![Side panel, light](docs/screenshots/sidepanel-light-400.png)

**Start on demand (no always-running server).** The side panel asks a small Chrome *native messaging host*
(`native-host/`, Python standard library only) to start the server when it is not reachable. It shows
"Starting the interpreter... (first start loads speech models, about 20 s)" with a progress bar and connects by itself.
It tries once; if it cannot, it says so and offers a Try again button (no silent retry loop). The host only understands
`start` and `status`; it never runs anything else it is sent. Server output goes to `logs/native-host-server.log`.

One-time setup (per user, no admin rights, nothing system-wide; it writes one `HKCU` registry value and one JSON file):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install_native_host.ps1
# remove again:
powershell -ExecutionPolicy Bypass -File .\scripts\install_native_host.ps1 -Uninstall
```

**macOS:** `bash scripts/mac/install_native_host.sh` (remove with `--uninstall`). It writes one JSON file to
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` that points at `native-host/live_interpreter_host.sh`;
the host finds `uv` in Homebrew or `~/.local/bin` even with Chrome's minimal PATH, and the server keeps running after
Chrome ends the host.

**Start the local answer model at login (macOS):** `bash scripts/mac/install_autostart.sh` adds two login agents to
`~/Library/LaunchAgents`: `local.liveinterpreter.qwen` (llama.cpp `llama-server`, Qwen 2.5 7B Q4_K_M, 127.0.0.1:12437)
and `local.liveinterpreter.bridge` (the Ollama-compatible bridge from `~/Projects/llm-webservice`, 127.0.0.1:11435).
launchd restarts them if they crash; logs go to `logs/qwen.log` and `logs/bridge.log`. Point the interpreter at the
bridge in `.env` (`LOCAL_LLM_BASE=http://127.0.0.1:11435`, `LOCAL_LLM_MODEL=qwen2.5:7b-instruct`). Qwen keeps about
5 GB of memory in use; `bash scripts/mac/install_autostart.sh --uninstall` stops and removes both.

Needs `uv` and the Python launcher (`py`) or `python` on the PATH. The extension has a fixed ID through the public
`key` in `chrome-extension/manifest.json`: **`ngfaaeflagppjhidbcijijmpffaiohll`** (the private key was not kept, it is
only needed to publish in the Chrome Web Store). After pulling this change, reload the unpacked extension in
`chrome://extensions` once (the ID changes from the old path-based one to the fixed one). If the host is not installed,
the panel shows the install command and the manual start command, each with a Copy button.

**Suggested replies.** When the client asks a question or makes a request, the panel shows 2 to 3 suggested English
replies, each with its German in the chosen register (Sie or du). **Say this** sends it through the same path as a typed
reply (translated and spoken to the other side); **Edit first** puts it in the reply box. `POST /api/suggest`
(`{text, source_text, formality}` -> `{suggestions: [{en, de}], provider, intent}`) uses an offline intent bank
(deadline, request, availability, status, confirm, clarify, opinion) with neutral replies that never invent facts or
dates; it takes about 20 ms. Statements get no suggestions. WebSocket turns of the client carry the same
`suggestions` field. If you enabled cloud mode (HTTPS LLM from `LLM_API_BASE`/`LLM_API_KEY`), the model may propose the
replies instead (label `llm:<model>`); its output is treated as untrusted text (sanitized, length-limited, links and markup
rejected) and any failure falls back to the bank.

Tests: `uv run pytest` (Python) and `node --test tests_js/sidepanel_logic.test.js` (side panel logic, no npm packages).

## Briefings: answer German calls yourself, reading from the screen

For calls where you speak German yourself (job interviews, client calls), pick a **briefing** before the call. During
the call the side panel shows, for every question the other side asks, an answer in **simple German** (B1: short
sentences, common words, your Sie/du choice), its English meaning, and 2 to 4 key points to say in your own words.

![Read-aloud view with a made-up briefing](docs/screenshots/sidepanel-readaloud-light-400.png)

1. **Start the server** as usual (`uv run --extra local-ml --extra local-mt python -m live_interpreter`), or let the side
   panel start it.
2. **Create a briefing** in the side panel (*Briefing → New*) or on the web page (`/#briefings`): type (Job interview or
   Client call), title, pasted text (job ad, CV facts, project notes, agenda) and/or files (.txt, .md, .pdf; text is
   read locally with `pypdf`). The server pulls out a fact sheet (one fact per line, no headings, no links, no lines
   that look like prompt injection). **Check and edit the facts**, optionally press *Suggest facts with the local model*,
   then *Use for this call*. Pick *No briefing* for the old behaviour.
3. **Join the call** and press *Capture meeting tab*. When a question arrives, the **read-aloud view** pins it at the
   top (German + English) and shows the answer one clause per line in large text. ← → or J K switch between answers,
   1 to 3 pick one; the view moves on when the next question arrives (statements do not replace it). *Say this* speaks
   the German answer (into the call when *WebRTC mic* is on). Read-aloud is on by default while a briefing is active;
   the *DE* button switches the labels to German.

**What the answer is built from.** The server picks the briefing facts that match the question (keyword overlap plus
cue words; salary, start date, languages and "questions for us" use only facts clearly about that topic) and answers
at once (under 1 ms) with those facts, translated to German by the local translator. If the local model is running, it
then rewrites the same facts into short B1 sentences, streamed to the panel. Every model sentence passes a guard:
numbers, organisation and person names, skills, weekdays/months and language levels must appear in the facts or the
question, German is never claimed above B1 and English never above C1 (configurable via `OWNER_GERMAN_LEVEL` /
`OWNER_ENGLISH_LEVEL`), and the Sie/du form must match; repeated lines are dropped. If the briefing does not cover the
question you get the honest reply bank ("Ich prüfe das und melde mich …"); for salary without a fact, a polite
deferral. Interview questions recognised: introduce yourself, why this company, strengths, weaknesses, salary, start
date, your questions for them, languages.

**Privacy.** Briefings are JSON files in `data/briefings/` (gitignored, file mode 0600), never sent to any cloud service.
The local model URL must be a loopback address (`127.0.0.1`, `localhost`, `::1`), otherwise it is refused. While a
briefing is active **cloud mode is off** in code: no cloud translation, no cloud suggestions, and switching to EU cloud
returns 409.

**Local model.** Any Ollama-compatible API on this computer (`LOCAL_LLM_BASE`, default `http://127.0.0.1:11434`).
`LOCAL_LLM_MODEL` empty picks `qwen2.5:7b-instruct` if installed, else the first chat model. First-token timeout 4 s,
total 15 s; any failure keeps the instant facts answer. Measured with `scripts/bench_answers.py` (5 made-up interview
questions, 2 rounds, `spark-x2.5-1.7b` on this Mac): median first token 97 ms, first streamed German text 77 ms,
full guarded answer 784 ms. The 1.7B model makes word mistakes; a 7B model is recommended (with Ollama:
`ollama pull qwen2.5:7b-instruct`).

API: `GET/POST /api/briefings`, `GET/PUT/DELETE /api/briefings/{id}`, `POST /api/briefings/{id}/text`,
`POST /api/briefings/{id}/files`, `POST /api/briefings/{id}/facts/model`, `GET/POST /api/briefings/active`,
`POST /api/answer` (`{text, source_text, formality, use_model}`), `GET /api/local-llm/status`. WebSocket client turns
carry `answer` while a briefing is active, followed by `answer_draft` and `answer` frames from the local model.

Tests: `uv run pytest`, `node --test tests_js/*.test.js`, `cd web && npm test`.

## Test it in a real meeting

The app has the same guide with live checks: open http://127.0.0.1:8765/#meeting (nav: **Test in a meeting**).

**Chrome (Google Meet or Teams in the browser), works today**
1. Start the server: `uv run --extra local-ml --extra local-mt python -m live_interpreter` (first start downloads the local speech and translation models, one-time download, into the gitignored `models/` folder).
2. Download the extension from the guide (or GET /api/extension/download), unzip it, open `chrome://extensions`, switch on Developer mode, **Load unpacked**, choose the folder, pin it.
3. If the server is not on port 8765, open the side panel, expand **Server address**, enter e.g. `127.0.0.1:8766` and Save.
4. Start a meeting alone (https://meet.google.com/new or Teams "Meet now"), open the side panel and press **Capture Meeting Tab**. The dot turns green and the call audio bar moves when someone speaks.
5. Rehearsal without a second person: on the guide page press **Capture Meeting Tab** on that tab and play the German sample sentence (tab capture hears the tab's own audio). Or join the same meeting from your phone and speak German into it.
6. Turn on **WebRTC Mic: On** and hold the big button to answer in English; the other side hears German.

**Teams desktop app**: install VB-Cable (<https://vb-audio.com/Cable/>, restart the PC), start the server with `--extra desktop-audio`, set the Teams microphone to *CABLE Output* and the speaker to your headphones, then press **Start bridge** in the guide. Needs the virtual cable and `sounddevice`; the guide shows which of these are detected.

Troubleshooting (no subtitles, wrong server address, echo, slow, mic blocked) is in the guide.

## Translation quality

Local-only mode now uses a local neural model (Helsinki-NLP opus-mt de-en / en-de, CTranslate2 int8 on CPU, install with `--extra local-mt`). Glossary terms are protected with placeholders, the curated phrase bank still wins for exact known sentences, formal/casual German is applied to the output (best effort), and the old rule translator is the fallback when the models are not available. Compare both with `scripts/bench_translation.py`.
## Quick Start

### 1. Run the Local Interpreter Bridge + Web Companion

```bash
uv sync --dev
uv run pytest -v
uv run python -m live_interpreter
```

In a second terminal, launch the React companion HUD (or build static assets served by FastAPI):

```bash
cd web
npm install
npm run dev
```

### 2. Load the Chrome Extension (Teams Web / Google Meet)

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select `chrome-extension/`.
3. Join a meeting on Google Meet or Teams Web and click **Live Interpreter** (or `Alt+Shift+I`).

### 3. Microsoft Teams Desktop Setup (Windows)

1. Install **VB-Audio Virtual Cable** (free driver) and wear headphones.
2. In **Teams Settings -> Devices**, set **Microphone** to `CABLE Output (VB-Audio Virtual Cable)` and keep **Speaker** on your headphones.
3. Check detected audio routing under **Desktop Teams Audio Setup** (`GET /api/devices`).
