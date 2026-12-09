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
