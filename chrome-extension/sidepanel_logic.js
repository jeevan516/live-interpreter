/* Pure helpers for the side panel (no DOM, no chrome.* calls) so they can be tested with `node --test`. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LiveLogic = api;
})(typeof self !== "undefined" ? self : this, function () {
  const DEFAULT_HOST = "127.0.0.1:8765";
  const EXPECTED_START_MS = 25000; // first start loads the speech and translation models
  const GIVE_UP_MS = 120000;
  const MAX_AUTO_STARTS = 1;
  const HOST_RE = /^(127\.0\.0\.1|localhost):(\d{2,5})$/;

  const INSTALL_COMMAND = 'powershell -ExecutionPolicy Bypass -File ".\\scripts\\install_native_host.ps1"';

  /** "127.0.0.1:8767", "http://localhost:8767/x" -> "localhost:8767"; anything else -> null. */
  function parseHost(input) {
    const v = String(input || "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const m = HOST_RE.exec(v);
    if (!m) return null;
    const port = Number(m[2]);
    return port >= 1024 && port <= 65535 ? v : null;
  }

  function portOf(host) {
    const m = HOST_RE.exec(host || "");
    return m ? Number(m[2]) : 8765;
  }

  function manualCommand() {
    return "uv run --extra local-ml --extra local-mt python -m live_interpreter";
  }

  /** Progress 0..95 that moves quickly at first and never reaches 100 before the server really answers. */
  function startProgress(elapsedMs, expectedMs = EXPECTED_START_MS) {
    const t = Math.max(0, elapsedMs) / expectedMs;
    return Math.min(95, Math.round(95 * (1 - Math.exp(-2.2 * t))));
  }

  /** Map chrome.runtime.lastError text to what the panel should do. */
  function classifyNativeError(message) {
    const m = String(message || "").toLowerCase();
    if (m.includes("not found") || m.includes("forbidden")) return "missing";
    if (m.includes("exited") || m.includes("disconnected")) return "exited";
    return "failed";
  }

  /** After the server was not reachable: ask the native host once, never loop silently. */
  function decideAfterFailure({ autoStarts }) {
    return autoStarts < MAX_AUTO_STARTS ? "start-native" : "give-up";
  }

  /** What the status strip shows. Always text, never colour alone. */
  function connectionView(c) {
    const host = c.host || DEFAULT_HOST;
    switch (c.phase) {
      case "connected":
        return { tone: "ok", icon: "●", label: "Connected", detail: c.detail || `Local server ${host}`, progress: null, showHelp: false, showRetry: false };
      case "starting": {
        const secs = Math.round((c.elapsedMs || 0) / 1000);
        return {
          tone: "busy", icon: "◐", label: "Starting the interpreter…",
          detail: `First start loads the speech models, about 20 s (${secs} s so far)`,
          progress: startProgress(c.elapsedMs || 0), showHelp: false, showRetry: false
        };
      }
      case "needs-install":
        return { tone: "warn", icon: "▲", label: "Server is off", detail: "One-time setup lets this panel start it for you.", progress: null, showHelp: true, showRetry: true };
      case "start-failed":
        return { tone: "bad", icon: "■", label: "Could not start the server", detail: c.error || "See logs/native-host-server.log in the project folder.", progress: null, showHelp: true, showRetry: true };
      case "offline":
        return { tone: "bad", icon: "○", label: "Offline", detail: `No server at ${host}.`, progress: null, showHelp: true, showRetry: true };
      default:
        return { tone: "busy", icon: "◐", label: "Connecting…", detail: host, progress: null, showHelp: false, showRetry: false };
    }
  }

  /** Suggestions only for a visible client turn that carries at least one reply. */
  function normalizeSuggestions(payload) {
    if (!payload || !Array.isArray(payload.suggestions)) return null;
    const items = payload.suggestions
      .filter((s) => s && typeof s.en === "string" && typeof s.de === "string" && s.en.trim())
      .slice(0, 3)
      .map((s) => ({ en: s.en.trim(), de: s.de.trim() }));
    if (!items.length) return null;
    return { items, provider: String(payload.provider || ""), intent: payload.intent || null };
  }

  function wantsSuggestions(turn) {
    return Boolean(turn && turn.speaker === "client" && !turn.suppressed && turn.translated_text);
  }

  function providerLabel(provider) {
    if (!provider || provider === "intent-bank") return "Offline reply bank";
    if (provider.startsWith("llm:")) return `Cloud model (${provider.slice(4)})`;
    return provider;
  }

  /** Short readable label for the turn header. */
  function directionLabel(turn) {
    const who = turn.speaker === "client" ? "Client" : "You";
    return `${who} · ${String(turn.source_lang).toUpperCase()} → ${String(turn.target_lang).toUpperCase()}`;
  }

  /** Newest turn goes first. Returns the new list capped to `max` items. */
  function pushNewest(list, item, max = 60) {
    return [item, ...list].slice(0, max);
  }


  // ---------------------------------------------------------------- briefings + read-aloud answers

  const UI_TEXT = {
    en: {
      briefing: "Briefing", noBriefing: "No briefing (general replies)", newBriefing: "New", editBriefing: "Edit",
      jobInterview: "Job interview", clientCall: "Client call", type: "Type", title: "Title",
      pasteLabel: "Paste text (job ad, CV facts, project notes, agenda)", filesLabel: "Add files (.txt, .md, .pdf)",
      saveExtract: "Save and extract facts", facts: "Fact sheet (one fact per line, edit before the call)",
      modelFacts: "Suggest facts with the local model", saveFacts: "Save facts", useForCall: "Use for this call",
      close: "Close", deleteBriefing: "Delete", readAloud: "Read-aloud", question: "They asked",
      answer: "Say in German", meaning: "Meaning", keyPoints: "Key points (say them in your own words)",
      prev: "Previous", next: "Next", sayThis: "Say this", waiting: "Waiting for the next question…",
      drafting: "Local model is writing…", notCovered: "Not in your briefing: honest reply",
      fromBriefing: "From your briefing", localModel: "Local model", keysHint: "Keys: ← → or J K to switch, 1 to 3 to pick",
      activeNone: "No briefing: general reply suggestions.", activeLocal: "Answers from your briefing, on this computer only.",
      privacy: "Saved on this computer only (data/briefings). Never sent to a cloud service."
    },
    de: {
      briefing: "Briefing", noBriefing: "Kein Briefing (allgemeine Antworten)", newBriefing: "Neu", editBriefing: "Bearbeiten",
      jobInterview: "Vorstellungsgespräch", clientCall: "Kundengespräch", type: "Art", title: "Titel",
      pasteLabel: "Text einfügen (Stellenanzeige, Lebenslauf, Projektnotizen, Agenda)", filesLabel: "Dateien hinzufügen (.txt, .md, .pdf)",
      saveExtract: "Speichern und Fakten auslesen", facts: "Faktenblatt (ein Fakt pro Zeile, vor dem Gespräch prüfen)",
      modelFacts: "Fakten mit dem lokalen Modell vorschlagen", saveFacts: "Fakten speichern", useForCall: "Für dieses Gespräch nutzen",
      close: "Schließen", deleteBriefing: "Löschen", readAloud: "Vorlesen", question: "Gefragt wurde",
      answer: "Auf Deutsch sagen", meaning: "Bedeutung", keyPoints: "Kernpunkte (in eigenen Worten sagen)",
      prev: "Zurück", next: "Weiter", sayThis: "Vorsprechen", waiting: "Warte auf die nächste Frage…",
      drafting: "Lokales Modell schreibt…", notCovered: "Nicht im Briefing: ehrliche Antwort",
      fromBriefing: "Aus Ihrem Briefing", localModel: "Lokales Modell", keysHint: "Tasten: ← → oder J K wechseln, 1 bis 3 wählen",
      activeNone: "Kein Briefing: allgemeine Antwortvorschläge.", activeLocal: "Antworten aus Ihrem Briefing, nur auf diesem Computer.",
      privacy: "Nur auf diesem Computer gespeichert (data/briefings). Nie an einen Cloud-Dienst gesendet."
    }
  };

  function t(lang, key) {
    const table = UI_TEXT[lang] || UI_TEXT.en;
    return table[key] || UI_TEXT.en[key] || key;
  }

  /** One short clause per line (same rule as the server's split_clauses). */
  function splitClauses(text) {
    const s = String(text || "").trim();
    if (!s) return [];
    const parts = s
      .split(/(?<=[.!?;:])\s+|,\s+(?=(?:und|aber|weil|dass|wenn|denn|oder|sodass|damit|als|bis)\b)/)
      .map((p) => (p || "").trim())
      .filter(Boolean);
    return parts.length ? parts : [s];
  }

  function cleanStr(v, max = 400) {
    return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
  }

  function answerProviderLabel(provider, lang = "en") {
    const p = String(provider || "");
    if (p === "briefing-facts") return t(lang, "fromBriefing");
    if (p.startsWith("local:")) return `${t(lang, "localModel")} (${p.slice(6)})`;
    return t(lang, "notCovered");
  }

  /** Server answer payload -> what the read-aloud view shows, or null when there is nothing to show. */
  function normalizeAnswer(payload, lang = "en") {
    if (!payload || !Array.isArray(payload.answers)) return null;
    const items = payload.answers
      .filter((a) => a && typeof a.de === "string" && a.de.trim())
      .slice(0, 3)
      .map((a) => {
        const lines = Array.isArray(a.lines) && a.lines.length ? a.lines.map((l) => cleanStr(l, 200)).filter(Boolean) : splitClauses(a.de);
        return {
          de: cleanStr(a.de),
          en: cleanStr(a.en),
          lines: lines.slice(0, 8),
          keyPoints: (Array.isArray(a.key_points) ? a.key_points : []).map((k) => cleanStr(k, 120)).filter(Boolean).slice(0, 4),
          source: a.source === "model" || a.source === "facts" ? a.source : "bank",
          grounded: Boolean(a.grounded)
        };
      });
    if (!items.length) return null;
    const q = payload.question || {};
    return {
      question: { de: cleanStr(q.de), en: cleanStr(q.en) },
      items,
      provider: String(payload.provider || ""),
      providerLabel: answerProviderLabel(payload.provider, lang),
      kindLabel: payload.interview_label ? String(payload.interview_label) : "",
      grounded: Boolean(payload.grounded)
    };
  }

  function cycleIndex(index, delta, count) {
    if (!count) return 0;
    return (((index + delta) % count) + count) % count;
  }

  const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

  /** Keyboard shortcut for the read-aloud view, or null. Never steals keys while the user types. */
  function readAloudKey(e) {
    if (!e || e.altKey || e.ctrlKey || e.metaKey || TYPING_TAGS.has(e.targetTag) || e.targetEditable) return null;
    const k = e.key;
    if (k === "ArrowRight" || k === "ArrowDown" || k === "j" || k === "J") return "next";
    if (k === "ArrowLeft" || k === "ArrowUp" || k === "k" || k === "K") return "prev";
    if (k === "1" || k === "2" || k === "3") return `pick:${Number(k) - 1}`;
    return null;
  }

  /** Read-aloud is the default while a briefing is active, unless the user switched it off for that briefing. */
  function readAloudDefault(briefingActive, userChoice) {
    if (!briefingActive) return false;
    return userChoice === false ? false : true;
  }

  /** Auto-advance: a new client question replaces the view; frames for an older question are ignored. */
  function acceptAnswerFrame(currentTurnId, frameTurnId) {
    return Boolean(currentTurnId) && currentTurnId === frameTurnId;
  }

  const ALLOWED_FILE = /\.(txt|md|pdf)$/i;
  const MAX_FILE_BYTES = 4 * 1024 * 1024;

  function fileProblem(name, size) {
    if (!ALLOWED_FILE.test(String(name || ""))) return "Use a .txt, .md or .pdf file";
    if (!(size > 0)) return "The file is empty";
    if (size > MAX_FILE_BYTES) return "The file is larger than 4 MB";
    return null;
  }

  function validateBriefingForm(f) {
    const errors = [];
    if (f.kind !== "interview" && f.kind !== "client") errors.push("Pick a type");
    if (String(f.title || "").trim().length > 120) errors.push("Title is too long");
    const hasText = String(f.text || "").trim().length > 0;
    const files = Array.isArray(f.files) ? f.files : [];
    if (!hasText && !files.length) errors.push("Paste some text or add a file");
    for (const file of files) {
      const p = fileProblem(file.name, file.size);
      if (p) errors.push(`${file.name}: ${p}`);
    }
    return errors;
  }

  function factsFromText(text) {
    const seen = new Set();
    const out = [];
    for (const raw of String(text || "").split(/\r?\n/)) {
      const line = raw.replace(/^\s*(?:[-*•]+|\d{1,2}[.)])\s+/, "").replace(/\s+/g, " ").trim();
      if (!line || seen.has(line.toLowerCase())) continue;
      seen.add(line.toLowerCase());
      out.push(line.slice(0, 200));
      if (out.length >= 60) break;
    }
    return out;
  }

  return {
    UI_TEXT, t, splitClauses, normalizeAnswer, answerProviderLabel, cycleIndex, readAloudKey, readAloudDefault,
    acceptAnswerFrame, fileProblem, validateBriefingForm, factsFromText,
    DEFAULT_HOST, EXPECTED_START_MS, GIVE_UP_MS, INSTALL_COMMAND,
    parseHost, portOf, manualCommand, startProgress, classifyNativeError, decideAfterFailure,
    connectionView, normalizeSuggestions, wantsSuggestions, providerLabel, directionLabel, pushNewest
  };
});
