let BRIDGE_HOST = "127.0.0.1:8765";
const bridgeWsUrl = () => `ws://${BRIDGE_HOST}/ws/interpret`;

let ws = null;
let formality = "sie";
let shimEnabled = false;
let captionsEnabled = true;
let recognition = null;
let tabCapturing = false;
const renderedIds = new Set();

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

  const shimBtn = el("btn-shim-toggle");
  if (shimBtn) {
    shimBtn.setAttribute("aria-pressed", String(shimEnabled));
    shimBtn.textContent = shimEnabled ? "WebRTC Mic: On" : "WebRTC Mic: Off";
  }

  const capBtn = el("btn-captions-toggle");
  if (capBtn) {
    capBtn.setAttribute("aria-pressed", String(captionsEnabled));
    capBtn.textContent = captionsEnabled ? "Captions: Auto" : "Captions: Off";
  }

  const chkSpeak = el("chk-speak");
  if (chkSpeak && typeof state.speakOut === "boolean") {
    chkSpeak.checked = state.speakOut;
  }
}

function playWavBase64(b64) {
  if (!b64) return;
  try {
    const audio = new Audio(`data:audio/wav;base64,${b64}`);
    audio.play().catch(() => {});
  } catch {
    // Ignore autoplay constraints before user gesture
  }
}

function speakBrowser(text, langCode, wavB64, provider) {
  if (!el("chk-speak")?.checked) return;
  const isRealSpokenWav =
    Boolean(wavB64) &&
    (provider?.includes("windows-sapi") || provider?.includes("piper-local"));
  if (isRealSpokenWav || (wavB64 && text.startsWith("[PCM "))) {
    playWavBase64(wavB64);
    return;
  }
  if (!("speechSynthesis" in window)) {
    playWavBase64(wavB64);
    return;
  }
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = langCode === "de" ? "de-DE" : "en-US";
  utter.rate = 1.05;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utter);
}

function appendTurn(turn) {
  if (!turn || turn.suppressed) return;
  if (turn.turn_id && renderedIds.has(turn.turn_id)) return;
  if (turn.turn_id) renderedIds.add(turn.turn_id);

  const card = document.createElement("article");
  card.className = `turn ${turn.speaker}`;

  const meta = document.createElement("div");
  meta.className = "turn-meta";
  const dir = document.createElement("span");
  dir.textContent = `${turn.speaker === "client" ? "CLIENT" : "YOU"} · ${turn.source_lang.toUpperCase()}→${turn.target_lang.toUpperCase()}`;
  const lat = document.createElement("span");
  lat.textContent = `${turn.latency_ms}ms · ${turn.formality}`;
  meta.appendChild(dir);
  meta.appendChild(lat);

  const src = document.createElement("div");
  src.className = "turn-src";
  src.textContent = turn.source_text;

  const dst = document.createElement("div");
  dst.className = "turn-dst";
  dst.textContent = turn.translated_text;

  card.appendChild(meta);
  card.appendChild(src);
  card.appendChild(dst);
  el("feed").appendChild(card);
  el("feed").scrollTop = el("feed").scrollHeight;

  speakBrowser(turn.translated_text, turn.target_lang, turn.tts_wav_b64, turn.provider);

  if (shimEnabled && turn.target_lang === "de" && turn.tts_wav_b64) {
    chrome.runtime.sendMessage({ type: "INJECT_CALL_AUDIO", wavB64: turn.tts_wav_b64 }).catch(() => {});
  }
}

function connectWs() {
  if (ws && ws.readyState === WebSocket.OPEN) return;
  ws = new WebSocket(bridgeWsUrl());
  ws.onopen = () => {
    el("ws-dot").classList.add("ok");
    el("ws-status").textContent = `Connected · Local Bridge (${BRIDGE_HOST})`;
    chrome.runtime.sendMessage({ type: "SET_STATE", patch: { bridgeOnline: true } }).catch(() => {});
  };
  ws.onclose = () => {
    el("ws-dot").classList.remove("ok");
    el("ws-status").textContent = `Server not found at ${BRIDGE_HOST}. Retrying…`;
    chrome.runtime.sendMessage({ type: "SET_STATE", patch: { bridgeOnline: false } }).catch(() => {});
    setTimeout(connectWs, 3000);
  };
  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.type === "hello") {
        el("ws-status").textContent = `Connected · ASR: ${msg.asr_backend || "ready"}`;
      } else if (msg.type === "turn" && msg.turn) {
        appendTurn(msg.turn);
      }
    } catch {
      // Ignore malformed frame
    }
  };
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

  const downsample = (input, sr) => {
    const ratio = sr / 16000;
    const n = Math.floor(input.length / ratio);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i += 1) {
      const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  };

  const toB64 = (chunks) => {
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
  };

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
          pcmAcc.push(downsample(evt.inputBuffer.getChannelData(0), micCtx.sampleRate));
          const now = performance.now();
          if (now - lastFlush >= 220) {
            const audioB64 = toB64(pcmAcc);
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
          showAlert("Mic blocked in Side Panel — click 'Mic Setup' above once to grant permission.");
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
        showAlert("Mic blocked in Side Panel — click 'Mic Setup' above or use the Meet/Teams overlay button.");
      } else {
        showAlert(`Speech error: ${e.error}`);
      }
    };
    try { recognition.start(); } catch {}
  };

  const stopHold = () => {
    btn.classList.remove("holding");
    if (micProc) {
      micProc.disconnect();
      micProc.onaudioprocess = null;
      micProc = null;
    }
    if (pcmAcc.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "audio_chunk",
        audio_b64: toB64(pcmAcc),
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
  btn.addEventListener("mouseleave", stopHold);
  btn.addEventListener("touchstart", () => { void startHold(); });
  btn.addEventListener("touchend", stopHold);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_SYNC" && msg.state) {
    syncUiFromState(msg.state);
  } else if (msg?.type === "TURN_RESULT" && msg.turn) {
    appendTurn(msg.turn);
  } else if (msg?.type === "TAB_AUDIO_LEVEL") {
    el("tab-meter-fill").style.width = `${Math.min(100, msg.level)}%`;
  } else if (msg?.type === "TAB_CAPTURE_ERROR" && msg.error) {
    tabCapturing = false;
    el("btn-tab-capture").textContent = "Capture Meeting Tab";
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
  chrome.storage.local.get("bridgeHost").then((r) => {
    if (r.bridgeHost) BRIDGE_HOST = r.bridgeHost;
    const input = el("server-host");
    if (input) input.value = BRIDGE_HOST;
    connectWs();
  }).catch(() => connectWs());
  el("btn-save-host")?.addEventListener("click", () => {
    const v = (el("server-host").value || "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!/^(127\.0\.0\.1|localhost):\d{2,5}$/.test(v)) {
      showAlert("Use the form 127.0.0.1:8765 (this computer only).");
      return;
    }
    BRIDGE_HOST = v;
    chrome.storage.local.set({ bridgeHost: v });
    if (ws) ws.close();
    showAlert("");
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
          el("btn-tab-capture").textContent = "Stop Tab Capture";
        } else if (res?.error) {
          showAlert(res.error);
        }
      });
    } else {
      chrome.runtime.sendMessage({ type: "STOP_TAB_CAPTURE" }, () => {
        tabCapturing = false;
        el("btn-tab-capture").textContent = "Capture Meeting Tab";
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
