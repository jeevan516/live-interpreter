const BRIDGE_WS_URL = "ws://127.0.0.1:8765/ws/interpret";
const BRIDGE_HTTP = "http://127.0.0.1:8765";

let ws = null;
let formality = "sie";
let shimEnabled = false;
let recognition = null;
let tabCapturing = false;

const el = (id) => document.getElementById(id);

const QUICK_PHRASES = [
  { id: "ack", label: "Alles klar" },
  { id: "moment", label: "Kurzer Moment" },
  { id: "repeat", label: "Bitte wiederholen" },
  { id: "followup", label: "Kurze Rückfrage" },
  { id: "agree", label: "Kümmere mich" }
];

function playWavBase64(b64) {
  if (!b64) return;
  try {
    const audio = new Audio(`data:audio/wav;base64,${b64}`);
    audio.play().catch(() => {});
  } catch {
    // Ignore autoplay constraints before user gesture
  }
}

function speakBrowser(text, langCode, wavB64) {
  if (!el("chk-speak")?.checked) return;
  if (wavB64 && text.startsWith("[PCM ")) {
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
  if (turn.suppressed) return;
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

  speakBrowser(turn.translated_text, turn.target_lang, turn.tts_wav_b64);

  if (shimEnabled && turn.target_lang === "de" && turn.tts_wav_b64) {
    chrome.runtime.sendMessage({ type: "INJECT_CALL_AUDIO", wavB64: turn.tts_wav_b64 }).catch(() => {});
  }
}

function connectWs() {
  if (ws && ws.readyState === WebSocket.OPEN) return;
  ws = new WebSocket(BRIDGE_WS_URL);
  ws.onopen = () => {
    el("ws-dot").classList.add("ok");
    el("ws-status").textContent = "Connected · Local DSGVO Bridge (127.0.0.1:8765)";
  };
  ws.onclose = () => {
    el("ws-dot").classList.remove("ok");
    el("ws-status").textContent = "Disconnected · Retrying… (start `uv run python -m live_interpreter`)";
    setTimeout(connectWs, 2500);
  };
  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.type === "turn" && msg.turn) appendTurn(msg.turn);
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
  const resp = await fetch(`${BRIDGE_HTTP}/api/interpret/text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, speaker, formality, include_audio_cue: true })
  });
  if (resp.ok) appendTurn(await resp.json());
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
      }
    });
    grid.appendChild(b);
  }
}

function setupPtt() {
  const btn = el("btn-ptt");
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  const startHold = () => {
    btn.classList.add("holding");
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ptt", active: true }));
    }
    if (SpeechRec) {
      recognition = new SpeechRec();
      recognition.lang = "en-US";
      recognition.interimResults = false;
      recognition.onresult = (e) => {
        const spoken = e.results?.[0]?.[0]?.transcript;
        if (spoken) sendTextTurn(spoken, "user");
      };
      try { recognition.start(); } catch {}
    }
  };

  const stopHold = () => {
    btn.classList.remove("holding");
    if (recognition) {
      try { recognition.stop(); } catch {}
      recognition = null;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ptt", active: false }));
    }
  };

  btn.addEventListener("mousedown", startHold);
  btn.addEventListener("mouseup", stopHold);
  btn.addEventListener("mouseleave", stopHold);
  btn.addEventListener("touchstart", startHold);
  btn.addEventListener("touchend", stopHold);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "TAB_AUDIO_LEVEL") {
    el("tab-meter-fill").style.width = `${Math.min(100, msg.level)}%`;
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
  connectWs();

  el("btn-sie").addEventListener("click", () => {
    formality = "sie";
    el("btn-sie").classList.add("active");
    el("btn-du").classList.remove("active");
  });
  el("btn-du").addEventListener("click", () => {
    formality = "du";
    el("btn-du").classList.add("active");
    el("btn-sie").classList.remove("active");
  });

  el("btn-tab-capture").addEventListener("click", () => {
    if (!tabCapturing) {
      chrome.runtime.sendMessage({ type: "START_TAB_CAPTURE" }, (res) => {
        if (res?.ok) {
          tabCapturing = true;
          el("btn-tab-capture").textContent = "Stop Tab Capture";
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
    shimEnabled = !shimEnabled;
    el("btn-shim-toggle").setAttribute("aria-pressed", String(shimEnabled));
    el("btn-shim-toggle").textContent = shimEnabled ? "WebRTC Mic: On" : "WebRTC Mic: Off";
  });

  el("text-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = el("text-input");
    const speaker = el("speaker-select").value;
    const text = input.value;
    input.value = "";
    sendTextTurn(text, speaker);
  });
});
