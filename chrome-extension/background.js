const OFFSCREEN_PATH = "offscreen.html";
// Server address is configurable in the side panel (default 127.0.0.1:8765).
let BRIDGE_HTTP = "http://127.0.0.1:8765";
chrome.storage.local.get("bridgeHost").then((r) => {
  if (r.bridgeHost) BRIDGE_HTTP = `http://${r.bridgeHost}`;
}).catch(() => {});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.bridgeHost?.newValue) BRIDGE_HTTP = `http://${changes.bridgeHost.newValue}`;
});
const MEETING_URL_PATTERNS = [
  "https://meet.google.com/*",
  "https://teams.microsoft.com/*",
  "https://teams.live.com/*",
  "https://teams.cloud.microsoft/*"
];

const DEFAULT_STATE = {
  formality: "sie",
  shimEnabled: false,
  captionsEnabled: true,
  speakOut: true,
  bridgeOnline: false
};

const OFFLINE_BACKCHANNELS = {
  ack: { label: "Understood", de_sie: "Alles klar, ich habe das verstanden.", de_du: "Alles klar, habe ich verstanden." },
  moment: { label: "One moment", de_sie: "Einen kurzen Moment bitte.", de_du: "Einen kurzen Moment bitte." },
  repeat: { label: "Please repeat", de_sie: "Könnten Sie das bitte kurz wiederholen?", de_du: "Kannst du das bitte kurz wiederholen?" },
  followup: { label: "Quick question", de_sie: "Kurze Rückfrage dazu.", de_du: "Kurze Rückfrage dazu." },
  agree: { label: "I will take care of it", de_sie: "Gerne, ich kümmere mich darum.", de_du: "Klar, ich kümmere mich darum." }
};

const OFFLINE_WORDS_DE_EN = {
  abnahme: "sign-off",
  freigabe: "approval",
  fachbereich: "business department",
  lastenheft: "requirements spec",
  pflichtenheft: "functional spec",
  wartung: "maintenance",
  einsatz: "deployment",
  deployen: "deploy",
  rückfrage: "follow-up question",
  zusammen: "everyone",
  guten: "good",
  morgen: "morning",
  danke: "thanks",
  bitte: "please",
  heute: "today",
  wann: "when",
  ist: "is",
  die: "the",
  der: "the",
  das: "the",
  wir: "we",
  können: "can",
  brauchen: "need",
  geplant: "scheduled"
};

const OFFLINE_WORDS_EN_DE = {
  approval: "Freigabe",
  department: "Fachbereich",
  requirements: "Lastenheft",
  maintenance: "Wartung",
  signoff: "Abnahme",
  deploy: "deployen",
  meeting: "Termin",
  thanks: "Danke",
  please: "bitte",
  today: "heute",
  tomorrow: "morgen",
  we: "wir",
  need: "brauchen",
  can: "können"
};

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

async function getState() {
  const saved = await chrome.storage.local.get(DEFAULT_STATE);
  return { ...DEFAULT_STATE, ...saved };
}

async function updateState(patch) {
  const next = { ...(await getState()), ...patch };
  await chrome.storage.local.set(next);
  await broadcastToMeetingTabs({ type: "STATE_SYNC", state: next });
  chrome.runtime.sendMessage({ type: "STATE_SYNC", state: next }).catch(() => {});
  return next;
}

async function ensureOffscreenDocument() {
  const existing = await chrome.offscreen.hasDocument();
  if (!existing) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["USER_MEDIA"],
      justification: "Capture active meeting tab audio for live DE<->EN interpretation."
    });
  }
}

async function broadcastToMeetingTabs(payload, specificTabId = null) {
  if (typeof specificTabId === "number") {
    chrome.tabs.sendMessage(specificTabId, payload).catch(() => {});
    return;
  }
  const tabs = await chrome.tabs.query({ url: MEETING_URL_PATTERNS });
  for (const tab of tabs) {
    if (typeof tab.id === "number") {
      chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
    }
  }
}

async function findActiveMeetingTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.id) return activeTab;
  const meetTabs = await chrome.tabs.query({ url: MEETING_URL_PATTERNS });
  return meetTabs[0] || null;
}

function offlineInterpret(text, speaker, formality) {
  const trimmed = text.trim();
  const isGerman = /[äöüß]|(\b(und|der|die|das|wir|ich|bitte|danke|wann|ist|vom|abnahme|fachbereich|freigabe)\b)/i.test(trimmed);
  const sourceLang = isGerman ? "de" : "en";
  const targetLang = sourceLang === "de" ? "en" : "de";
  const dict = sourceLang === "de" ? OFFLINE_WORDS_DE_EN : OFFLINE_WORDS_EN_DE;
  const translated = trimmed.replace(/\b[A-Za-zÄÖÜäöüß-]+\b/g, (tok) => dict[tok.toLowerCase()] || tok);
  return {
    turn_id: `ext-${Date.now()}`,
    speaker: speaker === "user" ? "user" : "client",
    source_lang: sourceLang,
    target_lang: targetLang,
    source_text: trimmed,
    translated_text: translated,
    formality: formality || "sie",
    latency_ms: 4,
    glossary_applied: [],
    suppressed: false,
    provider: "ext-offline-fallback"
  };
}

async function callBackendJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const resp = await fetch(`${BRIDGE_HTTP}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    await updateState({ bridgeOnline: true });
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function interpretText(payload, senderTabId = null) {
  const state = await getState();
  const formality = payload.formality || state.formality || "sie";
  const speaker = payload.speaker || "client";
  let turn;
  try {
    turn = await callBackendJson("/api/interpret/text", {
      text: payload.text,
      speaker,
      formality,
      include_audio_cue: true
    });
  } catch {
    turn = offlineInterpret(payload.text, speaker, formality);
  }
  const event = {
    type: "TURN_RESULT",
    turn,
    author: payload.author || (speaker === "client" ? "Meeting Speaker" : "You"),
    origin: payload.origin || "extension"
  };
  await broadcastToMeetingTabs(event, senderTabId);
  chrome.runtime.sendMessage(event).catch(() => {});
  return { ok: true, turn };
}

async function interpretAudio(payload, senderTabId = null) {
  const state = await getState();
  const formality = payload.formality || state.formality || "sie";
  const speaker = payload.speaker || "user";
  const turn = await callBackendJson("/api/interpret/audio", {
    audio_b64: payload.audioB64,
    sample_rate: payload.sampleRate || 16000,
    encoding: payload.encoding || "pcm_s16le",
    speaker,
    formality
  });
  const event = {
    type: "TURN_RESULT",
    turn,
    author: payload.author || (speaker === "client" ? "Meeting Speaker" : "You (Mic)"),
    origin: "mic-whisper"
  };
  await broadcastToMeetingTabs(event, senderTabId);
  chrome.runtime.sendMessage(event).catch(() => {});
  return { ok: true, turn };
}

async function fireBackchannel(phraseId, formalityOverride, senderTabId = null) {
  const state = await getState();
  const formality = formalityOverride || state.formality || "sie";
  let turn;
  try {
    turn = await callBackendJson("/api/backchannel", { phrase_id: phraseId, formality });
  } catch {
    const item = OFFLINE_BACKCHANNELS[phraseId] || OFFLINE_BACKCHANNELS.ack;
    const deText = formality === "du" ? item.de_du : item.de_sie;
    turn = {
      turn_id: `bc-${Date.now()}`,
      speaker: "user",
      source_lang: "en",
      target_lang: "de",
      source_text: item.label,
      translated_text: deText,
      formality,
      latency_ms: 1,
      glossary_applied: [],
      suppressed: false,
      provider: "ext-offline-backchannel"
    };
  }
  const event = { type: "TURN_RESULT", turn, author: "You (Backchannel)", origin: "backchannel" };
  await broadcastToMeetingTabs(event, senderTabId);
  chrome.runtime.sendMessage(event).catch(() => {});
  return { ok: true, turn };
}

chrome.runtime.onInstalled.addListener(() => {
  void getState();
});

async function refreshBridgeHealth() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 700);
  try {
    const resp = await fetch(`${BRIDGE_HTTP}/health`, { signal: controller.signal });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const senderTabId = sender?.tab?.id ?? null;

  if (message?.type === "GET_STATE") {
    (async () => {
      const online = await refreshBridgeHealth();
      const state = await getState();
      if (state.bridgeOnline !== online) {
        const next = { ...state, bridgeOnline: online };
        await chrome.storage.local.set(next);
        sendResponse({ ok: true, state: next });
      } else {
        sendResponse({ ok: true, state });
      }
    })();
    return true;
  }

  if (message?.type === "SET_STATE") {
    updateState(message.patch || {}).then((state) => sendResponse({ ok: true, state }));
    return true;
  }

  if (message?.type === "SET_SHIM") {
    const enabled = Boolean(message.enabled);
    updateState({ shimEnabled: enabled }).then(async (state) => {
      await broadcastToMeetingTabs({ type: "SET_SHIM", enabled });
      sendResponse({ ok: true, state });
    });
    return true;
  }

  if (message?.type === "INTERPRET_TEXT") {
    interpretText(message, senderTabId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message?.type === "INTERPRET_AUDIO") {
    interpretAudio(message, senderTabId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message?.type === "FIRE_BACKCHANNEL") {
    fireBackchannel(message.phraseId, message.formality, senderTabId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message?.type === "OPEN_MIC_SETUP") {
    chrome.tabs.create({ url: chrome.runtime.getURL("mic_setup.html") });
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "START_TAB_CAPTURE") {
    (async () => {
      try {
        const tab = await findActiveMeetingTab();
        if (!tab?.id) {
          sendResponse({ ok: false, error: "Open a Google Meet, MS Teams, or audio tab first." });
          return;
        }
        await ensureOffscreenDocument();
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        chrome.runtime.sendMessage({ type: "OFFSCREEN_START", streamId }).catch(() => {});
        sendResponse({ ok: true, tabTitle: tab.title || "Meeting Tab" });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (message?.type === "STOP_TAB_CAPTURE") {
    chrome.runtime.sendMessage({ type: "OFFSCREEN_STOP" }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "INJECT_CALL_AUDIO") {
    (async () => {
      const targetTab = await findActiveMeetingTab();
      if (!targetTab?.id) {
        sendResponse({ ok: false, error: "No active Meet or Teams tab found" });
        return;
      }
      await broadcastToMeetingTabs(
        { type: "INJECT_CALL_AUDIO", wavB64: message.wavB64 },
        targetTab.id
      );
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});
