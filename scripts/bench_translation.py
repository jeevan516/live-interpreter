"""Compare the rule translator with local neural MT on sample and meeting sentences (quality by eye, latency in ms).

    OMP_NUM_THREADS=2 uv run --extra local-mt python scripts/bench_translation.py [sie|du]
"""

from __future__ import annotations

import sys
import time

from live_interpreter.glossary import GlossaryStore
from live_interpreter.language_detect import LanguageTracker
from live_interpreter.local_mt import LocalMtTranslator
from live_interpreter.pipeline import OfflineRuleTranslator

SAMPLES = [
    "Können wir das Ticket heute noch im Sprint deployen?",
    "Wann ist die Abnahme geplant?",
    "Wir brauchen noch die Freigabe vom Fachbereich.",
    "Das Release ist fertig, aber das Deployment läuft noch.",
    "Could you please repeat that?",
    "I will check this and get back to you.",
    "We are deploying the Kubernetes release today.",
]

MEETING = [
    "Guten Morgen zusammen, können Sie mich gut hören?",
    "Der Kunde hat gestern eine unklare Rechnung geschickt.",
    "Wir müssen die Schnittstelle bis Freitag mit dem Fachbereich abstimmen.",
    "Leider ist die Störung im Produktivsystem noch nicht behoben.",
    "Ich teile kurz meinen Bildschirm, damit Sie das Dashboard sehen können.",
    "Das Lastenheft ist noch nicht vollständig, wir brauchen Ihre Rückmeldung.",
    "Please send me the meeting notes after the call.",
    "I think we should move the release to next week because the tests are still failing.",
    "Can you see my screen, or should I share it again?",
    "The client wants a short summary of the sprint results by tomorrow afternoon.",
    "Sorry, I did not understand the last point about the data protection requirements.",
    "Let's schedule a follow-up call to discuss the open issues with the works council.",
]


def main() -> None:
    formality = sys.argv[1] if len(sys.argv) > 1 else "sie"
    glossary = GlossaryStore()
    tracker = LanguageTracker()
    rules = OfflineRuleTranslator()
    mt = LocalMtTranslator("models")
    mt.warm_up()
    print(f"backend: {mt.backend_name()}  formality: {formality}\n")
    print("| # | Source | Rules (ms) | Rules output | Neural MT (ms) | Neural MT output |")
    print("|---|---|---|---|---|---|")
    totals = {"rules": 0.0, "mt": 0.0}
    sentences = SAMPLES + MEETING
    for i, text in enumerate(sentences, 1):
        src = tracker.classify_turn(text, explicit_hint=None).language
        tgt = "en" if src == "de" else "de"
        matches = glossary.find_matches(text, src)
        t = time.perf_counter()
        r = rules.translate(text, src, tgt, formality, matches)  # type: ignore[arg-type]
        t_r = (time.perf_counter() - t) * 1000
        t = time.perf_counter()
        m = mt.translate(text, src, tgt, formality, matches)
        t_m = (time.perf_counter() - t) * 1000
        totals["rules"] += t_r
        totals["mt"] += t_m
        print(f"| {i} | {src.upper()}: {text} | {t_r:.1f} | {r} | {t_m:.0f} | {m} |")
    n = len(sentences)
    print(f"\nmean rules {totals['rules'] / n:.1f} ms, mean neural MT {totals['mt'] / n:.0f} ms over {n} sentences")


if __name__ == "__main__":
    main()
