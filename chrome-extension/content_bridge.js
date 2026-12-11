// Isolated-world bridge for Google Meet & Microsoft Teams Web.
// 1. Observes live meeting captions and translates remote German/English speech in real time.
// 2. Renders an isolated Shadow DOM Floating Subtitle HUD + Push-to-Speak controls inside the call.
// 3. Relays WebRTC Virtual Mic toggles & TTS audio cleanly to MAIN-world `content_webrtc_mic.js`.
(() => {
  if (window.__liveInterpreterContentLoaded) return;
  window.__liveInterpreterContentLoaded = true;

  const MSG_SOURCE = "live-interpreter-ext";
  const HOST_ID = "live-interpreter-hud-host";
  const QUICK_PHRASES = [
    { id: "ack", label: "Alles klar" },
    { id: "moment", label: "Kurzer Moment" },
    { id: "repeat", label: "Wiederholen" },
    { id: "followup", label: "Rückfrage" },
    { id: "agree", label: "Kümmere mich" }
  ];

  const isTeams = location.hostname.includes("teams.");
  const platformLabel = isTeams ? "MS Teams" : "Google Meet";

  let state = {
    formality: "sie",
    shimEnabled: false,
    captionsEnabled: true,
    speakOut: true,
    bridgeOnline: false
  };
  let shimHooked = false;
  let collapsed = false;
  let recognition = null;
  let listening = false;
  let lastCaptionAuthor = "Client";
  let pendingCaption = "";
  let captionCommitTimer = null;
  const committedSet = new Set();
  const committedOrder = [];
  let root = null;
  const ui = {};

  function postToMain(type, extra = {}) {
    window.postMessage({ source: MSG_SOURCE, from: "isolated", type, ...extra }, "*");
  }

  function rememberCaption(norm) {
    committedSet.add(norm);
    committedOrder.push(norm);
    if (committedOrder.length > 50) {
      const oldest = committedOrder.shift();
      if (oldest) committedSet.delete(oldest);
    }
  }

  function speakInTab(text, langCode, wavB64, provider) {
    if (!state.speakOut || !text) return;
    const isRealSpokenWav =
      Boolean(wavB64) &&
      (provider?.includes("windows-sapi") || provider?.includes("piper-local"));
    if (isRealSpokenWav || (wavB64 && text.startsWith("[PCM "))) {
      try {
        new Audio(`data:audio/wav;base64,${wavB64}`).play().catch(() => {});
        return;
      } catch {
        // Ignore audio policy block before user gesture
      }
    }
    if (!("speechSynthesis" in window)) {
      if (wavB64) {
        try { new Audio(`data:audio/wav;base64,${wavB64}`).play().catch(() => {}); } catch {}
      }
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = langCode === "de" ? "de-DE" : "en-US";
    utter.rate = 1.05;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
  }

  function renderTurn(turn, authorLabel) {
    if (!turn || turn.suppressed || !ui.subTarget || !ui.subSource || !ui.subMeta) return;
    const who = authorLabel || (turn.speaker === "client" ? "Client" : "You");
    ui.subMeta.textContent = `${who} · ${turn.source_lang.toUpperCase()}→${turn.target_lang.toUpperCase()} · ${turn.latency_ms}ms · ${turn.formality}`;
    ui.subSource.textContent = turn.source_text;
    ui.subTarget.textContent = turn.translated_text;

    if (ui.subTags) {
      ui.subTags.replaceChildren();
      for (const g of turn.glossary_applied || []) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = `${g.de} → ${g.en}`;
        ui.subTags.appendChild(tag);
      }
      if (turn.provider) {
        const prov = document.createElement("span");
        prov.className = "tag";
        prov.textContent = turn.provider;
        ui.subTags.appendChild(prov);
      }
    }

    speakInTab(turn.translated_text, turn.target_lang, turn.tts_wav_b64, turn.provider);

    if (state.shimEnabled && turn.target_lang === "de" && turn.tts_wav_b64) {
      postToMain("PLAY_WAV", { wavB64: turn.tts_wav_b64 });
    }
  }

  function syncUi() {
    if (!root) return;
    if (ui.btnSie && ui.btnDu) {
      ui.btnSie.classList.toggle("active", state.formality === "sie");
      ui.btnDu.classList.toggle("active", state.formality === "du");
    }
    if (ui.btnCaptions) {
      ui.btnCaptions.setAttribute("aria-pressed", String(state.captionsEnabled));
      ui.btnCaptions.textContent = state.captionsEnabled ? "Captions: Auto" : "Captions: Off";
    }
    if (ui.btnShim) {
      ui.btnShim.setAttribute("aria-pressed", String(state.shimEnabled));
      ui.btnShim.textContent = state.shimEnabled
        ? shimHooked
          ? "WebRTC Mic: Live"
          : "WebRTC Mic: Armed"
        : "WebRTC Mic: Off";
    }
    if (ui.chkSpeak) ui.chkSpeak.checked = Boolean(state.speakOut);
    if (ui.dot) ui.dot.classList.toggle("ok", Boolean(state.bridgeOnline));
    if (ui.statusText) {
      ui.statusText.textContent = `${platformLabel} · ${state.bridgeOnline ? "Bridge :8765" : "Built-in Fallback"}`;
    }
  }

  function buildHud() {
    if (document.getElementById(HOST_ID)) return;
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;bottom:84px;left:18px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
    root = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      * { box-sizing: border-box; }
      .hud {
        width: 372px;
        max-width: calc(100vw - 24px);
        background: rgba(11, 19, 32, 0.94);
        backdrop-filter: blur(12px);
        color: #eef3fb;
        border: 1px solid #2a3a5c;
        border-radius: 14px;
        box-shadow: 0 18px 42px rgba(0, 0, 0, 0.48);
        overflow: hidden;
        font-size: 12px;
      }
      .hdr {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 12px;
        background: #131e33;
        border-bottom: 1px solid #2a3a5c;
        cursor: move;
        user-select: none;
      }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #f2a541; flex-shrink: 0; }
      .dot.ok { background: #22c55e; }
      .title { font-weight: 700; font-size: 12px; }
      .subhdr { margin-left: auto; font-size: 10px; color: #98a9c4; }
      .min-btn {
        background: #1a2742; color: #eef3fb; border: 1px solid #2a3a5c;
        border-radius: 6px; padding: 2px 7px; font-size: 11px; cursor: pointer;
      }
      .body { padding: 10px 12px; display: grid; gap: 9px; }
      .hud.collapsed .body { display: none; }
      .subtitle-box {
        background: #131e33; border: 1px solid #263654; border-radius: 10px;
        padding: 9px 10px; display: grid; gap: 4px;
      }
      .sub-meta { font-size: 10px; color: #98a9c4; }
      .sub-src { font-size: 11px; color: #cbd5e1; }
      .sub-dst { font-size: 14px; font-weight: 700; color: #2dd4bf; line-height: 1.35; }
      .tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
      .tag {
        font-size: 10px; padding: 1px 6px; border-radius: 999px;
        background: #1c2c4a; color: #98a9c4; font-family: ui-monospace, monospace;
      }
      .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
      .btn {
        cursor: pointer; border: 1px solid #2a3a5c; border-radius: 8px;
        padding: 5px 8px; font-size: 11px; font-weight: 600;
        background: #1a2742; color: #eef3fb;
      }
      .btn[aria-pressed="true"] { border-color: #2dd4bf; color: #2dd4bf; }
      .seg { display: inline-flex; border: 1px solid #2a3a5c; border-radius: 8px; overflow: hidden; }
      .seg button {
        background: transparent; color: #98a9c4; border: 0; padding: 4px 8px;
        font-size: 11px; cursor: pointer;
      }
      .seg button.active { background: #1a2742; color: #f2a541; font-weight: 700; }
      .chk { margin-left: auto; display: flex; align-items: center; gap: 4px; font-size: 11px; color: #98a9c4; }
      .bc-row { display: flex; flex-wrap: wrap; gap: 5px; }
      .bc-pill {
        background: #16233b; border: 1px solid #2a3a5c; color: #eef3fb;
        border-radius: 999px; padding: 3px 8px; font-size: 10px; cursor: pointer;
      }
      .bc-pill:hover { border-color: #f2a541; }
      .ptt {
        width: 100%; border: 0; border-radius: 9px; padding: 8px;
        font-weight: 700; font-size: 12px; cursor: pointer;
        background: #f2a541; color: #141414;
      }
      .ptt.active { background: #ef4444; color: #ffffff; }
      .form-row { display: flex; gap: 6px; }
      .form-row input {
        flex: 1; min-width: 0; background: #0b1320; color: #eef3fb;
        border: 1px solid #2a3a5c; border-radius: 8px; padding: 6px 8px; font-size: 11px;
      }
      .hint { font-size: 10px; color: #98a9c4; line-height: 1.35; }
    `;

    const card = document.createElement("section");
    card.className = "hud";

    const hdr = document.createElement("div");
    hdr.className = "hdr";
    const dot = document.createElement("span");
    dot.className = "dot";
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = "Live Interpreter";
    const statusText = document.createElement("span");
    statusText.className = "subhdr";
    statusText.textContent = platformLabel;
    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.className = "min-btn";
    minBtn.textContent = "–";
    minBtn.addEventListener("click", () => {
      collapsed = !collapsed;
      card.classList.toggle("collapsed", collapsed);
      minBtn.textContent = collapsed ? "+" : "–";
    });
    hdr.append(dot, title, statusText, minBtn);

    // Draggable HUD positioning
    let dragStart = null;
    hdr.addEventListener("mousedown", (e) => {
      if (e.target === minBtn) return;
      const rect = host.getBoundingClientRect();
      dragStart = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragStart) return;
      host.style.left = `${Math.max(8, Math.min(window.innerWidth - 120, e.clientX - dragStart.dx))}px`;
      host.style.top = `${Math.max(8, Math.min(window.innerHeight - 60, e.clientY - dragStart.dy))}px`;
      host.style.bottom = "auto";
    });
    window.addEventListener("mouseup", () => { dragStart = null; });

    const body = document.createElement("div");
    body.className = "body";

    const subBox = document.createElement("div");
    subBox.className = "subtitle-box";
    const subMeta = document.createElement("div");
    subMeta.className = "sub-meta";
    subMeta.textContent = "Waiting for live captions or speech…";
    const subSource = document.createElement("div");
    subSource.className = "sub-src";
    subSource.textContent = "Enable CC captions in Meet/Teams to auto-translate client speech.";
    const subTarget = document.createElement("div");
    subTarget.className = "sub-dst";
    subTarget.textContent = "Ready · DE ↔ EN";
    const subTags = document.createElement("div");
    subTags.className = "tags";
    subBox.append(subMeta, subSource, subTarget, subTags);

    const row = document.createElement("div");
    row.className = "row";
    const btnCaptions = document.createElement("button");
    btnCaptions.type = "button";
    btnCaptions.className = "btn";
    btnCaptions.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "SET_STATE", patch: { captionsEnabled: !state.captionsEnabled } });
    });

    const btnShim = document.createElement("button");
    btnShim.type = "button";
    btnShim.className = "btn";
    btnShim.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "SET_SHIM", enabled: !state.shimEnabled });
    });

    const seg = document.createElement("div");
    seg.className = "seg";
    const btnSie = document.createElement("button");
    btnSie.type = "button";
    btnSie.textContent = "Sie";
    btnSie.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "SET_STATE", patch: { formality: "sie" } });
    });
    const btnDu = document.createElement("button");
    btnDu.type = "button";
    btnDu.textContent = "Du";
    btnDu.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "SET_STATE", patch: { formality: "du" } });
    });
    seg.append(btnSie, btnDu);

    const chkLabel = document.createElement("label");
    chkLabel.className = "chk";
    const chkSpeak = document.createElement("input");
    chkSpeak.type = "checkbox";
    chkSpeak.checked = true;
    chkSpeak.addEventListener("change", () => {
      chrome.runtime.sendMessage({ type: "SET_STATE", patch: { speakOut: chkSpeak.checked } });
    });
    const chkSpan = document.createElement("span");
    chkSpan.textContent = "Voice";
    chkLabel.append(chkSpeak, chkSpan);

    row.append(btnCaptions, btnShim, seg, chkLabel);

    const bcRow = document.createElement("div");
    bcRow.className = "bc-row";
    for (const item of QUICK_PHRASES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "bc-pill";
      b.textContent = item.label;
      b.addEventListener("click", () => {
        chrome.runtime.sendMessage({ type: "FIRE_BACKCHANNEL", phraseId: item.id, formality: state.formality });
      });
      bcRow.appendChild(b);
    }

    const ptt = document.createElement("button");
    ptt.type = "button";
    ptt.className = "ptt";
    ptt.textContent = "Click to Speak English → Client Hears German";
    ptt.addEventListener("click", () => toggleSpeechRecognition());

    const form = document.createElement("form");
    form.className = "form-row";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Quick test (EN or DE sentence)…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn";
    sendBtn.textContent = "Go";
    form.append(input, sendBtn);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      chrome.runtime.sendMessage({ type: "INTERPRET_TEXT", text, speaker: "user", formality: state.formality });
    });

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = isTeams
      ? "Tip: Turn on Live Captions (More → Language & speech) in Teams so client speech translates live."
      : "Tip: Turn on Captions (CC button or C) in Meet so client speech translates live.";

    body.append(subBox, row, bcRow, ptt, form, hint);
    card.append(hdr, body);
    root.append(style, card);
    document.documentElement.appendChild(host);

    Object.assign(ui, {
      dot, statusText, subMeta, subSource, subTarget, subTags,
      btnCaptions, btnShim, btnSie, btnDu, chkSpeak, ptt, hint
    });
    syncUi();
  }

  let micRec = { stream: null, ctx: null, proc: null, chunks: [] };

  function int16ChunksToB64(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const merged = new Int16Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    const bytes = new Uint8Array(merged.buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  async function toggleMicWhisperCapture() {
    if (listening && micRec.proc) {
      listening = false;
      micRec.proc.disconnect();
      micRec.proc.onaudioprocess = null;
      micRec.proc = null;
      if (micRec.stream) for (const t of micRec.stream.getTracks()) t.stop();
      if (micRec.ctx) micRec.ctx.close().catch(() => {});
      const captured = micRec.chunks;
      micRec = { stream: null, ctx: null, proc: null, chunks: [] };
      if (ui.ptt) {
        ui.ptt.classList.remove("active");
        ui.ptt.textContent = "Click to Speak English → Client Hears German";
      }
      if (captured.length > 0) {
        if (ui.subMeta) ui.subMeta.textContent = "Transcribing your English speech via Whisper…";
        chrome.runtime.sendMessage({
          type: "INTERPRET_AUDIO",
          audioB64: int16ChunksToB64(captured),
          sampleRate: 16000,
          encoding: "pcm_s16le",
          speaker: "user",
          formality: state.formality
        });
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      const zero = ctx.createGain();
      zero.gain.value = 0;
      const chunks = [];
      proc.onaudioprocess = (evt) => {
        const input = evt.inputBuffer.getChannelData(0);
        const ratio = ctx.sampleRate / 16000;
        const n = Math.floor(input.length / ratio);
        const out = new Int16Array(n);
        for (let i = 0; i < n; i += 1) {
          const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0));
          out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        chunks.push(out);
      };
      src.connect(proc);
      proc.connect(zero);
      zero.connect(ctx.destination);
      micRec = { stream, ctx, proc, chunks };
      listening = true;
      if (ui.ptt) {
        ui.ptt.classList.add("active");
        ui.ptt.textContent = "Recording English Mic… (Click to Translate)";
      }
    } catch (err) {
      if (ui.subMeta) ui.subMeta.textContent = `Mic capture unavailable: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  function toggleSpeechRecognition() {
    if (micRec.proc || listening && !recognition) {
      void toggleMicWhisperCapture();
      return;
    }
    if (state.bridgeOnline) {
      void toggleMicWhisperCapture();
      return;
    }
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      void toggleMicWhisperCapture();
      return;
    }
    if (listening && recognition) {
      listening = false;
      try { recognition.stop(); } catch {}
      if (ui.ptt) {
        ui.ptt.classList.remove("active");
        ui.ptt.textContent = "Click to Speak English → Client Hears German";
      }
      return;
    }

    recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (evt) => {
      for (let i = evt.resultIndex; i < evt.results.length; i += 1) {
        if (evt.results[i].isFinal) {
          const transcript = evt.results[i][0]?.transcript?.trim();
          if (transcript) {
            chrome.runtime.sendMessage({
              type: "INTERPRET_TEXT",
              text: transcript,
              speaker: "user",
              formality: state.formality,
              author: "You (Mic)"
            });
          }
        }
      }
    };
    recognition.onerror = (evt) => {
      listening = false;
      if (ui.ptt) {
        ui.ptt.classList.remove("active");
        ui.ptt.textContent = "Click to Speak English → Client Hears German";
      }
      if (ui.subMeta) ui.subMeta.textContent = `Mic speech error: ${evt.error || "unavailable"}`;
    };
    recognition.onend = () => {
      if (listening) {
        try { recognition.start(); } catch {}
      }
    };

    try {
      listening = true;
      recognition.start();
      if (ui.ptt) {
        ui.ptt.classList.add("active");
        ui.ptt.textContent = "Listening English Mic… (Click to Stop)";
      }
    } catch {
      listening = false;
    }
  }

  function extractLatestCaption() {
    if (!state.captionsEnabled) return;

    let text = "";
    let author = "Client";

    if (isTeams) {
      const nodes = document.querySelectorAll(
        '[data-tid="closed-caption-text"], [data-tid="closed-caption-v2-text"], [data-tid="closed-captions-renderer"] [dir="auto"]'
      );
      if (nodes.length > 0) {
        const lastNode = nodes[nodes.length - 1];
        text = (lastNode.textContent || "").trim();
        const authorNode = lastNode.closest('[data-tid="closed-caption-renderer"]')?.querySelector('[data-tid="author"]');
        if (authorNode?.textContent) author = authorNode.textContent.trim();
      }
    } else {
      // Google Meet caption lines
      const region =
        document.querySelector('[role="region"][aria-label*="Caption" i]') ||
        document.querySelector(".a4cQT");
      if (region) {
        const blocks = region.querySelectorAll('[jsname="tgaKEf"], .iTTPOb, .VbkSUe');
        const target = blocks.length > 0 ? blocks[blocks.length - 1] : region;
        text = (target.textContent || "").trim();
        const speakerEl = target.parentElement?.querySelector(".zs7s8d, [jsname='r4nke']");
        if (speakerEl?.textContent) author = speakerEl.textContent.trim();
      }
    }

    if (!text || text.length < 4 || text.length > 600) return;
    if (text === pendingCaption) return;
    pendingCaption = text;
    lastCaptionAuthor = author;

    if (captionCommitTimer) clearTimeout(captionCommitTimer);
    const immediate = /[.?!]$/.test(text) && text.length >= 16;
    captionCommitTimer = setTimeout(() => commitCaption(pendingCaption, lastCaptionAuthor), immediate ? 220 : 950);
  }

  function commitCaption(rawText, author) {
    const clean = rawText.replace(/\s+/g, " ").trim();
    const norm = clean.toLowerCase();
    if (!clean || committedSet.has(norm)) return;
    rememberCaption(norm);
    chrome.runtime.sendMessage({
      type: "INTERPRET_TEXT",
      text: clean,
      speaker: "client",
      formality: state.formality,
      author
    });
  }

  function startCaptionObserver() {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
        if (targetEl?.closest(`#${HOST_ID}`)) continue;
        extractLatestCaption();
        break;
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE) return;
    if (event.data.from !== "main") return;
    if (event.data.type === "SHIM_STATUS") {
      shimHooked = Boolean(event.data.streamHooked);
      syncUi();
    } else if (event.data.type === "SHIM_AUDIO_RESULT" && !event.data.played && event.data.reason && ui.subMeta) {
      ui.subMeta.textContent = event.data.reason;
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "STATE_SYNC" && msg.state) {
      state = { ...state, ...msg.state };
      postToMain("SET_SHIM", { enabled: state.shimEnabled });
      syncUi();
    } else if (msg?.type === "SET_SHIM") {
      state.shimEnabled = Boolean(msg.enabled);
      postToMain("SET_SHIM", { enabled: state.shimEnabled });
      syncUi();
    } else if (msg?.type === "INJECT_CALL_AUDIO" && msg.wavB64) {
      postToMain("PLAY_WAV", { wavB64: msg.wavB64 });
    } else if (msg?.type === "TURN_RESULT" && msg.turn) {
      renderTurn(msg.turn, msg.author);
    }
  });

  function init() {
    buildHud();
    startCaptionObserver();
    chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
      if (res?.ok && res.state) {
        state = { ...state, ...res.state };
        postToMain("SET_SHIM", { enabled: state.shimEnabled });
        syncUi();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
