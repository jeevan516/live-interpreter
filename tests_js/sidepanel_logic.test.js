const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../chrome-extension/sidepanel_logic.js");

test("parseHost accepts only local addresses with a valid port", () => {
  assert.equal(L.parseHost("127.0.0.1:8767"), "127.0.0.1:8767");
  assert.equal(L.parseHost("http://localhost:8765/health"), "localhost:8765");
  assert.equal(L.parseHost(" 127.0.0.1:8765 "), "127.0.0.1:8765");
  for (const bad of ["evil.com:8765", "127.0.0.1", "127.0.0.1:80", "127.0.0.1:99999", "", null, "10.0.0.5:8765", "127.0.0.1.evil.com:8765"]) {
    assert.equal(L.parseHost(bad), null, String(bad));
  }
});

test("portOf falls back to 8765", () => {
  assert.equal(L.portOf("127.0.0.1:8767"), 8767);
  assert.equal(L.portOf("nonsense"), 8765);
});

test("startProgress grows, is monotonic and never reaches 100", () => {
  let prev = -1;
  for (const ms of [0, 1000, 5000, 10000, 25000, 60000, 600000]) {
    const p = L.startProgress(ms);
    assert.ok(p >= prev);
    assert.ok(p <= 95);
    prev = p;
  }
  assert.equal(L.startProgress(0), 0);
  assert.ok(L.startProgress(25000) > 80);
  assert.equal(L.startProgress(-5), 0);
});

test("classifyNativeError", () => {
  assert.equal(L.classifyNativeError("Specified native messaging host not found."), "missing");
  assert.equal(L.classifyNativeError("Access to the specified native messaging host is forbidden."), "missing");
  assert.equal(L.classifyNativeError("Native host has exited."), "exited");
  assert.equal(L.classifyNativeError("boom"), "failed");
});

test("decideAfterFailure starts once and then gives up (no endless loop)", () => {
  assert.equal(L.decideAfterFailure({ autoStarts: 0 }), "start-native");
  assert.equal(L.decideAfterFailure({ autoStarts: 1 }), "give-up");
  assert.equal(L.decideAfterFailure({ autoStarts: 5 }), "give-up");
});

test("connectionView always carries text, and help only when the user must act", () => {
  const phases = ["connecting", "starting", "connected", "offline", "needs-install", "start-failed"];
  for (const phase of phases) {
    const v = L.connectionView({ phase, host: "127.0.0.1:8765", elapsedMs: 4000 });
    assert.ok(v.label.length > 3, phase);
    assert.ok(v.icon, phase);
    assert.ok(["ok", "busy", "warn", "bad"].includes(v.tone));
  }
  const starting = L.connectionView({ phase: "starting", elapsedMs: 4000 });
  assert.match(starting.label, /Starting the interpreter/);
  assert.match(starting.detail, /20 s/);
  assert.ok(starting.progress > 0 && starting.progress < 100);
  assert.equal(L.connectionView({ phase: "connected" }).progress, null);
  assert.equal(L.connectionView({ phase: "needs-install" }).showHelp, true);
  assert.equal(L.connectionView({ phase: "connected" }).showHelp, false);
  assert.equal(L.connectionView({ phase: "start-failed", error: "uv was not found" }).detail, "uv was not found");
});

test("install and manual commands", () => {
  assert.match(L.INSTALL_COMMAND, /install_native_host\.ps1/);
  assert.match(L.manualCommand(), /python -m live_interpreter/);
});

test("normalizeSuggestions keeps at most 3 valid pairs", () => {
  assert.equal(L.normalizeSuggestions(null), null);
  assert.equal(L.normalizeSuggestions({ suggestions: [] }), null);
  assert.equal(L.normalizeSuggestions({ suggestions: [{ en: "", de: "x" }, { en: 4, de: "y" }] }), null);
  const out = L.normalizeSuggestions({
    suggestions: [1, 2, 3, 4].map((n) => ({ en: ` Yes ${n} `, de: `Ja ${n}` })),
    provider: "intent-bank", intent: "request"
  });
  assert.equal(out.items.length, 3);
  assert.equal(out.items[0].en, "Yes 1");
  assert.equal(out.intent, "request");
});

test("wantsSuggestions only for visible client turns", () => {
  assert.equal(L.wantsSuggestions({ speaker: "client", translated_text: "When?" }), true);
  assert.equal(L.wantsSuggestions({ speaker: "user", translated_text: "Wann?" }), false);
  assert.equal(L.wantsSuggestions({ speaker: "client", suppressed: true, translated_text: "" }), false);
  assert.equal(L.wantsSuggestions(null), false);
});

test("providerLabel and directionLabel", () => {
  assert.equal(L.providerLabel("intent-bank"), "Offline reply bank");
  assert.equal(L.providerLabel("llm:m1"), "Cloud model (m1)");
  assert.equal(L.directionLabel({ speaker: "client", source_lang: "de", target_lang: "en" }), "Client · DE → EN");
  assert.equal(L.directionLabel({ speaker: "user", source_lang: "en", target_lang: "de" }), "You · EN → DE");
});

test("pushNewest puts the newest first and caps the list", () => {
  assert.deepEqual(L.pushNewest([1, 2], 3), [3, 1, 2]);
  assert.equal(L.pushNewest(Array.from({ length: 70 }, (_, i) => i), 99).length, 60);
});
