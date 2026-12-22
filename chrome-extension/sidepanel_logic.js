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

  return {
    DEFAULT_HOST, EXPECTED_START_MS, GIVE_UP_MS, INSTALL_COMMAND,
    parseHost, portOf, manualCommand, startProgress, classifyNativeError, decideAfterFailure,
    connectionView, normalizeSuggestions, wantsSuggestions, providerLabel, directionLabel, pushNewest
  };
});
