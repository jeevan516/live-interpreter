const NATIVE_HOST = "com.live_interpreter.host";
const Logic = window.LiveLogic;
let BRIDGE_HOST = Logic.DEFAULT_HOST;
const bridgeWsUrl = () => `ws://${BRIDGE_HOST}/ws/interpret`;
const { downsampleTo16kInt16, int16ChunksToB64, speakTurnAudio } = window.LiveAudioUtils;

let ws = null;
let formality = "sie";
let shimEnabled = false;
let captionsEnabled = true;
let recognition = null;
let tabCapturing = false;
const renderedIds = new Set();
const conn = { phase: "connecting", startedAt: 0, autoStarts: 0, error: "", detail: "", everConnected: false };
let startTimer = null;
let lastClient = null; // { turn } of the newest client turn, used to refresh suggestions when Sie/du changes
let uiLang = "en";
// Briefings live on the local server (data/briefings, gitignored). Read-aloud choice is remembered per briefing.
const briefing = { list: [], activeId: null, editingId: null, readAloud: false, choices: {}, model: "" };
// What the read-aloud view shows: the latest client question and its answers.
const ra = { turnId: null, turn: null, data: null, index: 0, navigated: false };

const el = (id) => document.getElementById(id);

const QUICK_PHRASES = [
  { id: "ack", label: "Alles klar" },
  { id: "moment", label: "Kurzer Moment" },
  { id: "repeat", label: "Bitte wiederholen" },
  { id: "followup", label: "Kurze Rückfrage" },
  { id: "agree", label: "Kümmere mich" }
];

function showAlert(msg) {
  const box = el("sp-alert");
  if (!box) return;
  if (!msg) {
    box.hidden = true;
    box.textContent = "";
    return;
  }
  box.hidden = false;
  box.textContent = msg;
}

function syncUiFromState(state) {
  if (!state) return;
  formality = state.formality || "sie";
  shimEnabled = Boolean(state.shimEnabled);
  captionsEnabled = state.captionsEnabled !== false;

  el("btn-sie")?.classList.toggle("active", formality === "sie");
  el("btn-du")?.classList.toggle("active", formality === "du");
  el("btn-sie")?.setAttribute("aria-pressed", String(formality === "sie"));
  el("btn-du")?.setAttribute("aria-pressed", String(formality === "du"));
  if (lastClient && lastClient.formality !== formality) {
    void refreshSuggestions();
    if (briefing.activeId && ra.turn) void refreshAnswer(ra.turn);
  }

  const shimBtn = el("btn-shim-toggle");
  if (shimBtn) {
    shimBtn.setAttribute("aria-pressed", String(shimEnabled));
    shimBtn.textContent = shimEnabled ? "WebRTC mic: on" : "WebRTC mic: off";
  }

  const capBtn = el("btn-captions-toggle");
  if (capBtn) {
    capBtn.setAttribute("aria-pressed", String(captionsEnabled));
    capBtn.textContent = captionsEnabled ? "Captions: auto" : "Captions: off";
  }

  const chkSpeak = el("chk-speak");
  if (chkSpeak && typeof state.speakOut === "boolean") {
    chkSpeak.checked = state.speakOut;
  }
}

function showHelpPanel(show) {
  el("help").hidden = !show;
}

function renderConnection() {
  const elapsedMs = conn.phase === "starting" ? Date.now() - conn.startedAt : 0;
  const v = Logic.connectionView({ phase: conn.phase, host: BRIDGE_HOST, elapsedMs, error: conn.error, detail: conn.detail });
  const box = el("status");
  box.dataset.tone = v.tone;
  el("status-icon").textContent = v.icon;
  el("status-label").textContent = v.label;
  el("status-detail").textContent = v.detail;
  el("btn-retry").hidden = !v.showRetry;
  const bar = el("start-progress");
  bar.hidden = v.progress === null;
  if (v.progress !== null) {
    el("start-progress-fill").style.width = `${v.progress}%`;
    bar.setAttribute("aria-valuenow", String(v.progress));
  }
  showHelpPanel(v.showHelp);
  el("lnk-live").href = `http://${BRIDGE_HOST}/#live`;
}

function setPhase(phase, extra = {}) {
  conn.phase = phase;
  Object.assign(conn, extra);
  renderConnection();
  chrome.runtime.sendMessage({ type: "SET_STATE", patch: { bridgeOnline: phase === "connected" } }).catch(() => {});
}

async function serverUp() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const resp = await fetch(`http://${BRIDGE_HOST}/health`, { signal: ctl.signal });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function nativeSend(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, message, (res) => {
        const err = chrome.runtime.lastError;
        if (err) resolve({ ok: false, kind: Logic.classifyNativeError(err.message), error: err.message });
        else resolve(res || { ok: false, kind: "failed", error: "Empty answer from the native host" });
      });
    } catch (e) {
      resolve({ ok: false, kind: "failed", error: String(e) });
    }
  });
}

function stopStartTimer() {
  if (startTimer) clearInterval(startTimer);
  startTimer = null;
}

/** The server is not reachable: ask the native host once (never an endless silent loop). */
async function handleUnreachable() {
  if (Logic.decideAfterFailure({ autoStarts: conn.autoStarts }) === "give-up") {
    setPhase("offline");
    return;
  }
  conn.autoStarts += 1;
  setPhase("starting", { startedAt: Date.now(), error: "" });
  const res = await nativeSend({ cmd: "start", port: Logic.portOf(BRIDGE_HOST) });
  if (!res.ok) {
    stopStartTimer();
    if (res.kind === "missing") setPhase("needs-install");
    else setPhase("start-failed", { error: res.error || "The native host failed." });
    return;
  }
  stopStartTimer();
  startTimer = setInterval(async () => {
    renderConnection();
    if (Date.now() - conn.startedAt > Logic.GIVE_UP_MS) {
      stopStartTimer();
      setPhase("start-failed", { error: "The server did not answer within 2 minutes. See logs/native-host-server.log." });
      return;
    }
    if (await serverUp()) {
      stopStartTimer();
      setPhase("connecting");
      openSocket();
    }
  }, 1000);
}

function openSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const sock = new WebSocket(bridgeWsUrl());
  ws = sock;
  let opened = false;
  sock.onopen = () => {
    opened = true;
    conn.everConnected = true;
    conn.autoStarts = 0;
    setPhase("connected", { detail: `Local server ${BRIDGE_HOST}` });
    void loadBriefings();
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    if (conn.phase === "starting") return; // the start poll is running and will reconnect
    if (opened) {
      // server went away: one quiet attempt to bring it back
      setPhase("connecting");
      void handleUnreachable();
    } else {
      void handleUnreachable();
    }
  };
  sock.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.type === "hello") {
        conn.detail = `Speech: ${msg.asr_backend || "ready"} · ${msg.privacy_mode || "local-only"}`;
        renderConnection();
      } else if (msg.type === "turn" && msg.turn) {
        appendTurn(msg.turn, msg.suggestions, msg.answer);
      } else if (msg.type === "answer_draft") {
        onAnswerDraft(msg);
      } else if (msg.type === "answer") {
        onAnswerFinal(msg);
      }
    } catch {
      // Ignore malformed frame
    }
  };
}

function connectWs() {
  setPhase("connecting");
  openSocket();
}

// ---------------------------------------------------------------- feed + suggestions

function feedIsScrolledAway() {
  return el("feed").scrollTop > 80;
}

function clearOldSuggestions() {
  for (const node of document.querySelectorAll(".suggest")) node.remove();
}

function renderSuggestions(card, payload) {
  const data = Logic.normalizeSuggestions(payload);
  card.querySelector(".suggest")?.remove();
  if (!data) return;
  const box = document.createElement("section");
  box.className = "suggest";
  box.setAttribute("aria-label", "Suggested replies");
  const head = document.createElement("div");
  head.className = "suggest-head";
  const h = document.createElement("strong");
  h.textContent = "Suggested replies";
  const src = document.createElement("span");
  src.textContent = Logic.providerLabel(data.provider);
  head.append(h, src);
  box.appendChild(head);
  for (const item of data.items) {
    const chip = document.createElement("div");
    chip.className = "chip";
    const en = document.createElement("div");
    en.className = "chip-en";
    en.textContent = item.en;
    const de = document.createElement("div");
    de.className = "chip-de";
    de.lang = "de";
    de.textContent = item.de;
    const actions = document.createElement("div");
    actions.className = "chip-actions";
    const say = document.createElement("button");
    say.type = "button";
    say.className = "btn chip-say";
    say.textContent = "Say this";
    say.setAttribute("aria-label", `Say this reply: ${item.en}`);
    say.addEventListener("click", () => {
      void sendTextTurn(item.en, "user");
      chip.classList.add("sent");
      say.textContent = "Sent";
      say.disabled = true;
    });
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "btn";
    edit.textContent = "Edit first";
    edit.setAttribute("aria-label", `Edit this reply first: ${item.en}`);
    edit.addEventListener("click", () => {
      el("speaker-select").value = "user";
      const input = el("text-input");
      input.value = item.en;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    actions.append(say, edit);
    chip.append(en, de, actions);
    box.appendChild(chip);
  }
  card.appendChild(box);
}

async function fetchSuggestions(turn) {
  try {
    const resp = await fetch(`http://${BRIDGE_HOST}/api/suggest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: turn.translated_text, source_text: turn.source_text, formality })
    });
    return resp.ok ? await resp.json() : null;
  } catch {
    return null;
  }
}

async function refreshSuggestions() {
  if (!lastClient) return;
  const { turn, card } = lastClient;
  lastClient.formality = formality;
  const payload = await fetchSuggestions(turn);
  if (lastClient && lastClient.turn === turn && card.isConnected) renderSuggestions(card, payload);
}

function appendTurn(turn, suggestionsPayload, answerPayload) {
  if (!turn || turn.suppressed) return;
  if (turn.turn_id && renderedIds.has(turn.turn_id)) return;
  if (turn.turn_id) renderedIds.add(turn.turn_id);

  el("empty")?.remove();
  const card = document.createElement("article");
  card.className = `turn ${turn.speaker}`;

  const meta = document.createElement("div");
  meta.className = "turn-meta";
  const who = document.createElement("span");
  who.className = "turn-who";
  who.textContent = Logic.directionLabel(turn);
  const lat = document.createElement("span");
  lat.textContent = `${Math.round(turn.latency_ms)} ms · ${turn.formality === "du" ? "du" : "Sie"}`;
  meta.append(who, lat);

  const src = document.createElement("div");
  src.className = "turn-src";
  src.lang = turn.source_lang;
  src.textContent = turn.source_text;

  const dst = document.createElement("div");
  dst.className = "turn-dst";
  dst.lang = turn.target_lang;
  dst.textContent = turn.translated_text;

  card.append(meta, src, dst);
  const away = feedIsScrolledAway();
  const feed = el("feed");
  feed.prepend(card); // newest on top
  if (away) el("btn-newest").hidden = false;
  else feed.scrollTop = 0;

  if (Logic.wantsSuggestions(turn)) {
    clearOldSuggestions();
    lastClient = { turn, card, formality };
    if (briefing.activeId) {
      if (answerPayload !== undefined) showAnswer(turn, answerPayload, card);
      else void refreshAnswer(turn, card);
    } else if (Logic.normalizeSuggestions(suggestionsPayload)) renderSuggestions(card, suggestionsPayload);
    else void fetchSuggestions(turn).then((p) => card.isConnected && lastClient?.turn === turn && renderSuggestions(card, p));
  }

  speakTurnAudio({
    text: turn.translated_text,
    lang: turn.target_lang,
    wavB64: turn.tts_wav_b64,
    provider: turn.provider,
    enabled: Boolean(el("chk-speak")?.checked)
  });

  if (shimEnabled && turn.target_lang === "de" && turn.tts_wav_b64) {
    chrome.runtime.sendMessage({ type: "INJECT_CALL_AUDIO", wavB64: turn.tts_wav_b64 }).catch(() => {});
  }
}

async function sendTextTurn(text, speaker) {
  if (!text.trim()) return;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "text", text, speaker, formality, include_audio_cue: true }));
    return;
  }
  chrome.runtime.sendMessage({ type: "INTERPRET_TEXT", text, speaker, formality }, (res) => {
    if (res?.ok && res.turn) appendTurn(res.turn);
  });
}

function setupBackchannels() {
  const grid = el("bc-grid");
  for (const item of QUICK_PHRASES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "bc-pill";
    b.textContent = item.label;
    b.addEventListener("click", () => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "backchannel", phrase_id: item.id, formality }));
      } else {
        chrome.runtime.sendMessage({ type: "FIRE_BACKCHANNEL", phraseId: item.id, formality }, (res) => {
          if (res?.ok && res.turn) appendTurn(res.turn);
        });
      }
    });
    grid.appendChild(b);
  }
}

function setupPtt() {
  const btn = el("btn-ptt");
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let micStream = null;
  let micCtx = null;
  let micProc = null;
  let pcmAcc = [];
  let lastFlush = 0;

  const startHold = async () => {
    showAlert("");
    btn.classList.add("holding");
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ptt", active: true }));
      try {
        micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        micCtx = new AudioContext();
        const src = micCtx.createMediaStreamSource(micStream);
        micProc = micCtx.createScriptProcessor(2048, 1, 1);
        const zero = micCtx.createGain();
        zero.gain.value = 0;
        pcmAcc = [];
        lastFlush = performance.now();
        micProc.onaudioprocess = (evt) => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          pcmAcc.push(downsampleTo16kInt16(evt.inputBuffer.getChannelData(0), micCtx.sampleRate));
          const now = performance.now();
          if (now - lastFlush >= 220) {
            const audioB64 = int16ChunksToB64(pcmAcc);
            pcmAcc = [];
            lastFlush = now;
            ws.send(JSON.stringify({
              type: "audio_chunk",
              audio_b64: audioB64,
              sample_rate: 16000,
              encoding: "pcm_s16le",
              speaker: "user",
              formality
            }));
          }
        };
        src.connect(micProc);
        micProc.connect(zero);
        zero.connect(micCtx.destination);
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("denied") || msg.toLowerCase().includes("allowed")) {
          showAlert("Mic blocked in Side Panel — open Settings and press 'Mic setup' once to grant permission.");
        }
      }
    }

    if (!SpeechRec) {
      showAlert("SpeechRecognition unavailable here. Start backend (:8765) or use the Meet/Teams overlay button.");
      return;
    }
    recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.onresult = (e) => {
      const spoken = e.results?.[0]?.[0]?.transcript;
      if (spoken) void sendTextTurn(spoken, "user");
    };
    recognition.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        showAlert("Mic blocked in Side Panel — open Settings > 'Mic setup' or use the Meet/Teams overlay button.");
      } else {
        showAlert(`Speech error: ${e.error}`);
      }
    };
    try { recognition.start(); } catch {}
  };

  const stopHold = () => {
    if (!btn.classList.contains("holding")) return;
    btn.classList.remove("holding");
    if (micProc) {
      micProc.disconnect();
      micProc.onaudioprocess = null;
      micProc = null;
    }
    if (pcmAcc.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "audio_chunk",
        audio_b64: int16ChunksToB64(pcmAcc),
        sample_rate: 16000,
        encoding: "pcm_s16le",
        speaker: "user",
        formality,
        commit: true
      }));
    }
    pcmAcc = [];
    if (micStream) {
      for (const t of micStream.getTracks()) t.stop();
      micStream = null;
    }
    if (micCtx) {
      micCtx.close().catch(() => {});
      micCtx = null;
    }
    if (recognition) {
      try { recognition.stop(); } catch {}
      recognition = null;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ptt", active: false, formality }));
    }
  };

  btn.addEventListener("mousedown", () => { void startHold(); });
  btn.addEventListener("mouseup", stopHold);
  btn.addEventListener("mouseleave", () => { if (btn.classList.contains("holding")) stopHold(); });
  btn.addEventListener("touchstart", (e) => { e.preventDefault(); void startHold(); }, { passive: false });
  btn.addEventListener("touchend", stopHold);
  // Space bar works like the button while the focus is not in a text field or on another control.
  let spaceDown = false;
  const typing = (t) => t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.tagName === "BUTTON" || t.tagName === "SUMMARY");
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat || spaceDown || typing(e.target)) return;
    e.preventDefault();
    spaceDown = true;
    void startHold();
  });
  document.addEventListener("keyup", (e) => {
    if (e.code !== "Space" || !spaceDown) return;
    spaceDown = false;
    stopHold();
  });
  btn.addEventListener("keydown", (e) => {
    if ((e.code === "Enter" || e.code === "Space") && !e.repeat) { e.preventDefault(); void startHold(); }
  });
  btn.addEventListener("keyup", (e) => {
    if (e.code === "Enter" || e.code === "Space") { e.preventDefault(); stopHold(); }
  });
}


// ---------------------------------------------------------------- UI language (EN/DE labels)

function applyUiLang() {
  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = Logic.t(uiLang, node.dataset.i18n);
  }
  const btn = el("btn-ui-lang");
  btn.textContent = uiLang === "en" ? "DE" : "EN";
  btn.setAttribute("aria-label", uiLang === "en" ? "Switch labels to German / Deutsch" : "Beschriftung auf Englisch / English");
  document.documentElement.lang = uiLang;
  renderBriefingStatus();
  if (ra.data && ra.turn) renderReadAloud();
}

// ---------------------------------------------------------------- briefings (local server only)

async function api(path, options = {}) {
  const resp = await fetch(`http://${BRIDGE_HOST}${path}`, options);
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(typeof body.detail === "string" ? body.detail : `HTTP ${resp.status}`);
  return body;
}

const jsonBody = (method, data) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

function briefingNote(text) {
  el("briefing-note").textContent = text || "";
}

async function loadBriefings() {
  try {
    const res = await api("/api/briefings");
    briefing.list = res.briefings || [];
    briefing.activeId = res.active_id || null;
  } catch {
    return;
  }
  try {
    const st = await api("/api/local-llm/status");
    briefing.model = st.available ? st.model : "";
  } catch {
    briefing.model = "";
  }
  renderBriefingSelect();
  setReadAloud(Logic.readAloudDefault(Boolean(briefing.activeId), briefing.choices[briefing.activeId]));
}

function renderBriefingSelect() {
  const sel = el("briefing-select");
  sel.replaceChildren();
  const none = document.createElement("option");
  none.value = "";
  none.dataset.i18n = "noBriefing";
  none.textContent = Logic.t(uiLang, "noBriefing");
  sel.appendChild(none);
  for (const b of briefing.list) {
    const opt = document.createElement("option");
    opt.value = b.id;
    const kind = b.kind === "interview" ? Logic.t(uiLang, "jobInterview") : Logic.t(uiLang, "clientCall");
    opt.textContent = `${b.title} · ${kind} · ${b.facts_count}`;
    sel.appendChild(opt);
  }
  sel.value = briefing.activeId || "";
  el("btn-briefing-edit").hidden = !briefing.activeId;
  renderBriefingStatus();
}

function renderBriefingStatus() {
  const bar = document.querySelector(".briefing-bar");
  bar.dataset.active = String(Boolean(briefing.activeId));
  const status = el("briefing-status");
  if (!briefing.activeId) {
    status.textContent = Logic.t(uiLang, "activeNone");
    return;
  }
  const model = briefing.model ? `${Logic.t(uiLang, "localModel")}: ${briefing.model}` : `${Logic.t(uiLang, "localModel")}: –`;
  status.textContent = `${Logic.t(uiLang, "activeLocal")} ${model}`;
}

async function selectBriefing(id) {
  try {
    const res = await api("/api/briefings/active", jsonBody("POST", { id: id || null }));
    briefing.activeId = res.active_id || null;
  } catch (e) {
    showAlert(`Briefing: ${e.message}`);
    return;
  }
  ra.turnId = null;
  ra.turn = null;
  ra.data = null;
  renderBriefingSelect();
  setReadAloud(Logic.readAloudDefault(Boolean(briefing.activeId), briefing.choices[briefing.activeId]));
}

function editorKind() {
  return document.querySelector('input[name="briefing-kind"]:checked')?.value || "interview";
}

function openEditor(b) {
  briefing.editingId = b ? b.id : null;
  el("briefing-editor").hidden = false;
  el("briefing-title").value = b ? b.title : "";
  el("briefing-text").value = "";
  el("briefing-files").value = "";
  for (const r of document.querySelectorAll('input[name="briefing-kind"]')) r.checked = r.value === (b ? b.kind : "interview");
  el("briefing-facts-box").hidden = !b;
  el("briefing-facts").value = b ? (b.facts || []).join("\n") : "";
  briefingNote("");
  el("briefing-title").focus();
}

function closeEditor() {
  el("briefing-editor").hidden = true;
  briefing.editingId = null;
}

async function submitBriefingForm(e) {
  e.preventDefault();
  const files = Array.from(el("briefing-files").files || []);
  const form = { kind: editorKind(), title: el("briefing-title").value, text: el("briefing-text").value, files };
  const errors = Logic.validateBriefingForm(briefing.editingId ? { ...form, text: form.text || " x", files } : form);
  if (errors.length) {
    briefingNote(errors.join(" · "));
    return;
  }
  try {
    let b;
    if (!briefing.editingId) {
      b = (await api("/api/briefings", jsonBody("POST", { kind: form.kind, title: form.title, text: form.text }))).briefing;
      briefing.editingId = b.id;
    } else {
      b = (await api(`/api/briefings/${briefing.editingId}`, jsonBody("PUT", { kind: form.kind, title: form.title }))).briefing;
      if (form.text.trim()) {
        b = (await api(`/api/briefings/${b.id}/text`, jsonBody("POST", { text: form.text, name: "Pasted text" }))).briefing;
      }
    }
    for (const file of files) {
      const data = new FormData();
      data.append("file", file, file.name);
      b = (await api(`/api/briefings/${b.id}/files`, { method: "POST", body: data })).briefing;
    }
    el("briefing-text").value = "";
    el("briefing-files").value = "";
    el("briefing-facts-box").hidden = false;
    el("briefing-facts").value = (b.facts || []).join("\n");
    briefingNote(`${b.facts.length} facts. Check them, then press "${Logic.t(uiLang, "useForCall")}".`);
    await loadBriefings();
  } catch (err) {
    briefingNote(err.message);
  }
}

async function saveFacts() {
  if (!briefing.editingId) return null;
  const facts = Logic.factsFromText(el("briefing-facts").value);
  const res = await api(`/api/briefings/${briefing.editingId}`, jsonBody("PUT", { facts, title: el("briefing-title").value, kind: editorKind() }));
  el("briefing-facts").value = res.briefing.facts.join("\n");
  return res.briefing;
}

// ---------------------------------------------------------------- read-aloud view

function setReadAloud(on) {
  briefing.readAloud = Boolean(on);
  const btn = el("btn-readaloud");
  btn.setAttribute("aria-pressed", String(briefing.readAloud));
  btn.hidden = !briefing.activeId;
  document.body.classList.toggle("readaloud-on", briefing.readAloud);
  el("readaloud").hidden = !briefing.readAloud;
  renderReadAloud();
}

function questionSides(turn) {
  return turn.source_lang === "de"
    ? { text: turn.translated_text, source_text: turn.source_text }
    : { text: turn.source_text, source_text: turn.translated_text };
}

function showAnswer(turn, payload, card) {
  const data = Logic.normalizeAnswer(payload, uiLang);
  if (!data) return; // a statement: keep showing the last question
  ra.turnId = turn.turn_id;
  ra.turn = turn;
  ra.data = data;
  ra.index = 0;
  ra.navigated = false;
  el("ra-draft").hidden = true;
  renderReadAloud();
  if (card) renderAnswerInFeed(card, data);
}

async function refreshAnswer(turn, card) {
  const sides = questionSides(turn);
  try {
    const instant = await api("/api/answer", jsonBody("POST", { ...sides, formality, use_model: false }));
    if (lastClient?.turn !== turn) return;
    showAnswer(turn, instant.answer, card);
    if (!instant.answer || !instant.answer.facts_used?.length) return;
    const full = await api("/api/answer", jsonBody("POST", { ...sides, formality, use_model: true }));
    if (Logic.acceptAnswerFrame(ra.turnId, turn.turn_id)) onAnswerFinal({ turn_id: turn.turn_id, answer: full.answer });
  } catch {
    // no answer: the feed still shows the translation
  }
}

function onAnswerDraft(msg) {
  if (!Logic.acceptAnswerFrame(ra.turnId, msg.turn_id) || ra.navigated) return;
  const lines = Array.isArray(msg.lines) ? msg.lines.filter((l) => typeof l === "string") : [];
  const box = el("ra-draft");
  box.hidden = !lines.length;
  box.textContent = lines.length ? `${Logic.t(uiLang, "drafting")} ${lines.join(" ")}` : "";
}

function onAnswerFinal(msg) {
  if (!Logic.acceptAnswerFrame(ra.turnId, msg.turn_id)) return;
  const data = Logic.normalizeAnswer(msg.answer, uiLang);
  el("ra-draft").hidden = true;
  if (!data) return;
  const keep = ra.navigated ? ra.data?.items[ra.index]?.de : null;
  ra.data = data;
  const found = keep ? data.items.findIndex((it) => it.de === keep) : -1;
  ra.index = found >= 0 ? found : 0;
  renderReadAloud();
  const card = lastClient?.turn?.turn_id === msg.turn_id ? lastClient.card : null;
  if (card?.isConnected) renderAnswerInFeed(card, data);
}

function renderReadAloud() {
  const has = Boolean(ra.data);
  el("ra-waiting").hidden = has;
  for (const sel of [".ra-question", ".ra-answer"]) document.querySelector(sel).hidden = !has;
  if (!has) return;
  const data = ra.data;
  const item = data.items[ra.index] || data.items[0];
  el("ra-q-de").textContent = data.question.de || data.question.en;
  el("ra-q-en").textContent = data.question.de ? data.question.en : "";
  el("ra-kind").hidden = !data.kindLabel;
  el("ra-kind").textContent = data.kindLabel;
  const source = item.source === "model" ? data.providerLabel : item.source === "facts" ? Logic.t(uiLang, "fromBriefing") : Logic.t(uiLang, "notCovered");
  el("ra-source").textContent = source;
  document.querySelector(".ra-answer").dataset.source = item.source;
  const list = el("ra-lines");
  list.replaceChildren();
  for (const line of item.lines.length ? item.lines : Logic.splitClauses(item.de)) {
    const li = document.createElement("li");
    li.textContent = line;
    list.appendChild(li);
  }
  el("ra-en").textContent = item.en;
  const points = el("ra-points");
  points.replaceChildren();
  for (const p of item.keyPoints) {
    const li = document.createElement("li");
    li.textContent = p;
    points.appendChild(li);
  }
  el("ra-points-wrap").hidden = !item.keyPoints.length;
  el("ra-count").textContent = `${ra.index + 1} / ${data.items.length}`;
  el("ra-prev").disabled = data.items.length < 2;
  el("ra-next").disabled = data.items.length < 2;
}

function moveAnswer(action) {
  if (!ra.data) return;
  const n = ra.data.items.length;
  if (action === "next") ra.index = Logic.cycleIndex(ra.index, 1, n);
  else if (action === "prev") ra.index = Logic.cycleIndex(ra.index, -1, n);
  else if (action.startsWith("pick:")) {
    const i = Number(action.slice(5));
    if (i >= n) return;
    ra.index = i;
  }
  ra.navigated = true;
  renderReadAloud();
}

/** Speak the German answer: into the call when the WebRTC mic is on, otherwise only for you to hear. */
async function sayGerman(text) {
  if (!text) return;
  try {
    const res = await api("/api/tts", jsonBody("POST", { text, lang: "de" }));
    if (shimEnabled && res.audio_b64) {
      chrome.runtime.sendMessage({ type: "INJECT_CALL_AUDIO", wavB64: res.audio_b64 }).catch(() => {});
      return;
    }
    speakTurnAudio({ text, lang: "de", wavB64: res.audio_b64, provider: res.tts_provider, enabled: true });
  } catch {
    speakTurnAudio({ text, lang: "de", wavB64: null, provider: "", enabled: true });
  }
}

/** With read-aloud off, the answers show in the conversation like suggested replies. */
function renderAnswerInFeed(card, data) {
  card.querySelector(".suggest")?.remove();
  const box = document.createElement("section");
  box.className = "suggest";
  box.setAttribute("aria-label", "Suggested answers from your briefing");
  const head = document.createElement("div");
  head.className = "suggest-head";
  const h = document.createElement("strong");
  h.textContent = Logic.t(uiLang, "answer");
  const src = document.createElement("span");
  src.textContent = data.providerLabel;
  head.append(h, src);
  box.appendChild(head);
  for (const item of data.items) {
    const chip = document.createElement("div");
    chip.className = "chip";
    const de = document.createElement("div");
    de.className = "chip-en";
    de.lang = "de";
    de.textContent = item.de;
    const en = document.createElement("div");
    en.className = "chip-de";
    en.lang = "en";
    en.textContent = item.en;
    const say = document.createElement("button");
    say.type = "button";
    say.className = "btn chip-say";
    say.textContent = Logic.t(uiLang, "sayThis");
    say.setAttribute("aria-label", `${Logic.t(uiLang, "sayThis")}: ${item.de}`);
    say.addEventListener("click", () => void sayGerman(item.de));
    const actions = document.createElement("div");
    actions.className = "chip-actions";
    actions.appendChild(say);
    chip.append(de, en, actions);
    box.appendChild(chip);
  }
  card.appendChild(box);
}

function setupBriefingUi() {
  el("briefing-select").addEventListener("change", (e) => void selectBriefing(e.target.value));
  el("btn-briefing-new").addEventListener("click", () => openEditor(null));
  el("btn-briefing-edit").addEventListener("click", async () => {
    if (!briefing.activeId) return;
    try {
      openEditor((await api(`/api/briefings/${briefing.activeId}`)).briefing);
    } catch (e) {
      showAlert(e.message);
    }
  });
  el("btn-briefing-close").addEventListener("click", closeEditor);
  el("briefing-form").addEventListener("submit", (e) => void submitBriefingForm(e));
  el("btn-facts-save").addEventListener("click", async () => {
    try {
      const b = await saveFacts();
      if (b) briefingNote(`${b.facts.length} facts saved.`);
      await loadBriefings();
    } catch (e) {
      briefingNote(e.message);
    }
  });
  el("btn-facts-model").addEventListener("click", async () => {
    if (!briefing.editingId) return;
    briefingNote(Logic.t(uiLang, "drafting"));
    try {
      const res = await api(`/api/briefings/${briefing.editingId}/facts/model`, { method: "POST" });
      const merged = Logic.factsFromText(`${el("briefing-facts").value}\n${(res.facts || []).join("\n")}`);
      el("briefing-facts").value = merged.join("\n");
      briefingNote(`${(res.facts || []).length} facts suggested (${res.provider}). Check them, then save.`);
    } catch (e) {
      briefingNote(e.message);
    }
  });
  el("btn-briefing-use").addEventListener("click", async () => {
    try {
      const b = await saveFacts();
      if (!b) return;
      await loadBriefings();
      await selectBriefing(b.id);
      closeEditor();
    } catch (e) {
      briefingNote(e.message);
    }
  });
  el("btn-briefing-delete").addEventListener("click", async () => {
    if (!briefing.editingId || !confirm("Delete this briefing from this computer?")) return;
    try {
      await api(`/api/briefings/${briefing.editingId}`, { method: "DELETE" });
      closeEditor();
      await loadBriefings();
    } catch (e) {
      briefingNote(e.message);
    }
  });
  el("btn-readaloud").addEventListener("click", () => {
    const on = !briefing.readAloud;
    if (briefing.activeId) {
      briefing.choices[briefing.activeId] = on;
      chrome.storage.local.set({ readAloudChoices: briefing.choices });
    }
    setReadAloud(on);
  });
  el("btn-ui-lang").addEventListener("click", () => {
    uiLang = uiLang === "en" ? "de" : "en";
    chrome.storage.local.set({ uiLang });
    applyUiLang();
  });
  el("ra-prev").addEventListener("click", () => moveAnswer("prev"));
  el("ra-next").addEventListener("click", () => moveAnswer("next"));
  el("ra-say").addEventListener("click", () => {
    const item = ra.data?.items[ra.index];
    if (item) void sayGerman(item.de);
  });
  document.addEventListener("keydown", (e) => {
    if (!briefing.readAloud || !ra.data) return;
    const action = Logic.readAloudKey({
      key: e.key, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
      targetTag: e.target?.tagName, targetEditable: Boolean(e.target?.isContentEditable)
    });
    if (!action) return;
    e.preventDefault();
    moveAnswer(action);
  });
  chrome.storage.local.get(["uiLang", "readAloudChoices"]).then((r) => {
    if (r.uiLang === "de" || r.uiLang === "en") uiLang = r.uiLang;
    if (r.readAloudChoices && typeof r.readAloudChoices === "object") briefing.choices = r.readAloudChoices;
    applyUiLang();
  }).catch(() => applyUiLang());
  setReadAloud(false);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_SYNC" && msg.state) {
    syncUiFromState(msg.state);
  } else if (msg?.type === "TURN_RESULT" && msg.turn) {
    appendTurn(msg.turn);
  } else if (msg?.type === "TAB_AUDIO_LEVEL") {
    const level = Math.min(100, msg.level);
    el("tab-meter-fill").style.width = `${level}%`;
    el("meter").setAttribute("aria-valuenow", String(Math.round(level)));
  } else if (msg?.type === "TAB_CAPTURE_ERROR" && msg.error) {
    tabCapturing = false;
    el("btn-tab-capture").textContent = "Capture meeting tab";
    showAlert(`Tab capture failed: ${msg.error}`);
  } else if (msg?.type === "TAB_PCM_CHUNK" && msg.audioB64) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "audio_chunk",
        audio_b64: msg.audioB64,
        sample_rate: msg.sampleRate || 16000,
        encoding: "pcm_s16le",
        speaker: "client",
        formality
      }));
    }
  }
});

document.addEventListener("DOMContentLoaded", () => {
  setupBackchannels();
  setupPtt();
  setupBriefingUi();
  chrome.storage.local.get("bridgeHost").then((r) => {
    if (r.bridgeHost && Logic.parseHost(r.bridgeHost)) BRIDGE_HOST = r.bridgeHost;
    const input = el("server-host");
    if (input) input.value = BRIDGE_HOST;
    connectWs();
  }).catch(() => connectWs());
  el("btn-save-host")?.addEventListener("click", () => {
    const v = Logic.parseHost(el("server-host").value);
    if (!v) {
      showAlert("Use the form 127.0.0.1:8765 (this computer only).");
      return;
    }
    BRIDGE_HOST = v;
    chrome.storage.local.set({ bridgeHost: v });
    showAlert("");
    conn.autoStarts = 0;
    stopStartTimer();
    if (ws) { const old = ws; ws = null; old.close(); }
    connectWs();
  });
  el("btn-retry").addEventListener("click", () => {
    showAlert("");
    conn.autoStarts = 0;
    stopStartTimer();
    if (ws) { const old = ws; ws = null; old.close(); }
    connectWs();
  });
  el("cmd-install").textContent = Logic.INSTALL_COMMAND;
  el("cmd-manual").textContent = Logic.manualCommand();
  for (const b of document.querySelectorAll("[data-copy]")) {
    b.addEventListener("click", async () => {
      const text = el(b.dataset.copy).textContent;
      try {
        await navigator.clipboard.writeText(text);
        el("copy-note").textContent = "Copied. Paste it into a terminal.";
      } catch {
        el("copy-note").textContent = "Copy failed. Select the command and press Ctrl+C.";
      }
    });
  }
  el("btn-newest").addEventListener("click", () => {
    el("feed").scrollTo({ top: 0, behavior: "smooth" });
    el("btn-newest").hidden = true;
  });
  el("feed").addEventListener("scroll", () => {
    if (!feedIsScrolledAway()) el("btn-newest").hidden = true;
  });

  chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
    if (res?.ok && res.state) syncUiFromState(res.state);
  });

  el("btn-sie").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "SET_STATE", patch: { formality: "sie" } });
  });
  el("btn-du").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "SET_STATE", patch: { formality: "du" } });
  });
  el("chk-speak").addEventListener("change", (e) => {
    chrome.runtime.sendMessage({ type: "SET_STATE", patch: { speakOut: Boolean(e.target.checked) } });
  });
  el("btn-captions-toggle").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "SET_STATE", patch: { captionsEnabled: !captionsEnabled } });
  });
  el("btn-mic-setup").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "OPEN_MIC_SETUP" });
  });

  el("btn-tab-capture").addEventListener("click", () => {
    showAlert("");
    if (!tabCapturing) {
      chrome.runtime.sendMessage({ type: "START_TAB_CAPTURE" }, (res) => {
        if (res?.ok) {
          tabCapturing = true;
          el("btn-tab-capture").textContent = "Stop capture";
        } else if (res?.error) {
          showAlert(res.error);
        }
      });
    } else {
      chrome.runtime.sendMessage({ type: "STOP_TAB_CAPTURE" }, () => {
        tabCapturing = false;
        el("btn-tab-capture").textContent = "Capture meeting tab";
        el("tab-meter-fill").style.width = "0%";
      });
    }
  });

  el("btn-shim-toggle").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "SET_SHIM", enabled: !shimEnabled });
  });

  el("text-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = el("text-input");
    const speaker = el("speaker-select").value;
    const text = input.value;
    input.value = "";
    void sendTextTurn(text, speaker);
  });
});
