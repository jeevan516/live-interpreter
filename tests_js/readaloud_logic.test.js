const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../chrome-extension/sidepanel_logic.js");

// Made-up answer payload (fake person and employer).
const PAYLOAD = {
  question: { de: "Stellen Sie sich bitte kurz vor.", en: "Please introduce yourself briefly." },
  interview_kind: "intro",
  interview_label: "Introduce yourself",
  provider: "local:fake-chat",
  grounded: true,
  answers: [
    {
      de: "Ich heiße Alex Beispiel. Ich arbeite als Data Analyst, weil ich gern mit Zahlen arbeite.",
      en: "My name is Alex Beispiel. I work as a data analyst because I like numbers.",
      lines: ["Ich heiße Alex Beispiel.", "Ich arbeite als Data Analyst,", "weil ich gern mit Zahlen arbeite."],
      key_points: ["Name: Alex Beispiel", "4 years as Data Analyst at Musterfirma GmbH", "a", "b", "too many"],
      grounded: true,
      source: "model"
    },
    { de: "Ich prüfe das und melde mich bis morgen bei Ihnen.", en: "Let me check.", key_points: [], source: "bank" },
    { de: "   ", en: "empty is dropped" },
    { de: "Vierte Antwort wird abgeschnitten?", en: "cut" },
    { de: "Fünfte", en: "cut" }
  ]
};

test("UI labels exist in English and German for every key", () => {
  for (const key of Object.keys(L.UI_TEXT.en)) {
    assert.ok(L.UI_TEXT.de[key], `missing German label: ${key}`);
  }
  assert.equal(L.t("de", "sayThis"), "Vorsprechen");
  assert.equal(L.t("xx", "sayThis"), "Say this");
  assert.equal(L.t("de", "unknown-key"), "unknown-key");
});

test("splitClauses gives one clause per line", () => {
  assert.deepEqual(L.splitClauses("Ich arbeite gern im Team, weil ich gern lerne. Das passt gut."), [
    "Ich arbeite gern im Team",
    "weil ich gern lerne.",
    "Das passt gut."
  ]);
  assert.deepEqual(L.splitClauses("Ja."), ["Ja."]);
  assert.deepEqual(L.splitClauses(""), []);
  assert.deepEqual(L.splitClauses("Rot, grün und blau"), ["Rot, grün und blau"]);
});

test("normalizeAnswer keeps at most 3 answers and 4 key points", () => {
  const a = L.normalizeAnswer(PAYLOAD, "en");
  assert.equal(a.items.length, 3);
  assert.equal(a.items[0].lines.length, 3);
  assert.equal(a.items[0].keyPoints.length, 4);
  assert.equal(a.items[0].source, "model");
  assert.equal(a.items[1].source, "bank");
  assert.deepEqual(a.items[2].lines, ["Vierte Antwort wird abgeschnitten?"]);
  assert.equal(a.question.de, "Stellen Sie sich bitte kurz vor.");
  assert.equal(a.providerLabel, "Local model (fake-chat)");
  assert.equal(a.kindLabel, "Introduce yourself");
  assert.equal(L.normalizeAnswer(null), null);
  assert.equal(L.normalizeAnswer({ answers: [{ de: "" }] }), null);
  assert.equal(L.normalizeAnswer({ answers: [{ de: 5 }] }), null);
});

test("answerProviderLabel is honest about where the answer came from", () => {
  assert.equal(L.answerProviderLabel("briefing-facts"), "From your briefing");
  assert.equal(L.answerProviderLabel("intent-bank"), "Not in your briefing: honest reply");
  assert.equal(L.answerProviderLabel("intent-bank", "de"), "Nicht im Briefing: ehrliche Antwort");
  assert.equal(L.answerProviderLabel("local:qwen2.5:7b-instruct"), "Local model (qwen2.5:7b-instruct)");
});

test("cycleIndex wraps both ways", () => {
  assert.equal(L.cycleIndex(0, 1, 3), 1);
  assert.equal(L.cycleIndex(2, 1, 3), 0);
  assert.equal(L.cycleIndex(0, -1, 3), 2);
  assert.equal(L.cycleIndex(0, 1, 0), 0);
});

test("readAloudKey maps arrows, J/K and 1-3 but never while typing", () => {
  assert.equal(L.readAloudKey({ key: "ArrowRight" }), "next");
  assert.equal(L.readAloudKey({ key: "j" }), "next");
  assert.equal(L.readAloudKey({ key: "ArrowLeft" }), "prev");
  assert.equal(L.readAloudKey({ key: "K" }), "prev");
  assert.equal(L.readAloudKey({ key: "2" }), "pick:1");
  assert.equal(L.readAloudKey({ key: "4" }), null);
  assert.equal(L.readAloudKey({ key: " " }), null); // space stays push-to-talk
  assert.equal(L.readAloudKey({ key: "j", targetTag: "INPUT" }), null);
  assert.equal(L.readAloudKey({ key: "j", targetTag: "TEXTAREA" }), null);
  assert.equal(L.readAloudKey({ key: "ArrowRight", altKey: true }), null);
  assert.equal(L.readAloudKey(null), null);
});

test("read-aloud is the default only while a briefing is active", () => {
  assert.equal(L.readAloudDefault(true, undefined), true);
  assert.equal(L.readAloudDefault(true, false), false);
  assert.equal(L.readAloudDefault(false, true), false);
});

test("acceptAnswerFrame ignores frames for an older question (auto-advance)", () => {
  assert.equal(L.acceptAnswerFrame("t2", "t2"), true);
  assert.equal(L.acceptAnswerFrame("t2", "t1"), false);
  assert.equal(L.acceptAnswerFrame(null, "t1"), false);
});

test("briefing form checks type, content and files", () => {
  assert.deepEqual(L.validateBriefingForm({ kind: "interview", title: "Beispiel AG", text: "Job ad text" }), []);
  assert.deepEqual(L.validateBriefingForm({ kind: "client", title: "", text: "", files: [{ name: "notes.md", size: 10 }] }), []);
  assert.ok(L.validateBriefingForm({ kind: "x", text: "a" }).includes("Pick a type"));
  assert.ok(L.validateBriefingForm({ kind: "client", text: " " }).includes("Paste some text or add a file"));
  const bad = L.validateBriefingForm({ kind: "client", files: [{ name: "cv.docx", size: 10 }, { name: "big.pdf", size: 5e6 }] });
  assert.equal(bad.length, 2);
  assert.equal(L.fileProblem("a.PDF", 100), null);
  assert.equal(L.fileProblem("a.txt", 0), "The file is empty");
});

test("factsFromText trims bullets, drops blanks and duplicates", () => {
  assert.deepEqual(L.factsFromText("- Fact one\n\n* Fact two\nfact one\n1. Fact three  "), ["Fact one", "Fact two", "Fact three"]);
  assert.equal(L.factsFromText(Array.from({ length: 80 }, (_, i) => `Fact ${i}`).join("\n")).length, 60);
});
