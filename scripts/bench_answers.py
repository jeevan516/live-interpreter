"""Measure briefing-answer latency with the local model on 5 made-up interview questions.

Uses a fake briefing (fake person, fake employer). Prints, per question: instant answer time (no model), time to
the model's first token, time to the first streamed German line, full answer time, and how many model lines
survived the guard.

    uv run python scripts/bench_answers.py                    # model from LOCAL_LLM_MODEL or auto
    uv run python scripts/bench_answers.py --model qwen2.5:7b-instruct --base http://127.0.0.1:11434
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import time

from live_interpreter.answers import answer_question, build_messages, stream_model_answer
from live_interpreter.config import Settings
from live_interpreter.local_llm import LocalLlm

FACTS = [
    "Name: Alex Beispiel",
    "4 years as Data Analyst at Musterfirma GmbH",
    "Skills: Python, SQL, Power BI",
    "Built a sales dashboard used by 30 people",
    "Strength: explaining numbers to non-technical teams",
    "Weakness: I sometimes plan too much; I now use short sprints",
    "Languages: German B1 (DTZ), English C1",
    "Notice period: 1 month",
    "Beispiel AG builds software for logistics companies",
]

QUESTIONS = [
    ("Stellen Sie sich bitte kurz vor.", "Please introduce yourself briefly."),
    ("Welche Erfahrung haben Sie mit SQL?", "What experience do you have with SQL?"),
    ("Was sind Ihre Stärken?", "What are your strengths?"),
    ("Was sind Ihre Schwächen?", "What are your weaknesses?"),
    ("Wann können Sie anfangen?", "When can you start?"),
]


async def main() -> None:
    cfg = Settings()
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=cfg.local_llm_base)
    ap.add_argument("--model", default=cfg.local_llm_model)
    ap.add_argument("--rounds", type=int, default=1)
    args = ap.parse_args()

    llm = LocalLlm(args.base, args.model, first_token_timeout_s=10, total_timeout_s=60)
    st = await llm.status()
    if not st.available:
        raise SystemExit(f"Local model not available at {args.base}: {st.detail} (installed: {st.models})")
    print(f"model: {st.model} at {st.base_url}\n")
    # warm-up so the first question does not pay for loading the model
    await llm.chat([{"role": "user", "content": "Sag Hallo."}], model=st.model, max_tokens=5)

    rows = []
    for _ in range(args.rounds):
        for de, en in QUESTIONS:
            t0 = time.perf_counter()
            base = await answer_question(en, de, facts=FACTS, briefing_kind="interview", formality="sie")
            instant = (time.perf_counter() - t0) * 1000
            assert base is not None

            # raw first token
            t1 = time.perf_counter()
            first_token = None
            msgs = build_messages(en, de, base.facts_used, "sie", base.interview_kind)
            async for _piece in llm.stream_chat(msgs, model=st.model, max_tokens=200):
                first_token = (time.perf_counter() - t1) * 1000
                break

            # full pipeline: first streamed line and final guarded answer
            t2 = time.perf_counter()
            first_line = None
            final = base
            async for kind, payload in stream_model_answer(base, llm, st.model, "sie"):
                if kind == "draft" and payload and first_line is None:
                    first_line = (time.perf_counter() - t2) * 1000
                elif kind == "final":
                    final = payload  # type: ignore[assignment]
            full = (time.perf_counter() - t2) * 1000
            top = final.answers[0]
            rows.append((de, instant, first_token, first_line, full, top["source"], top["lines"]))

    for de, instant, ft, fl, full, source, lines in rows:
        fl_txt = f"{fl:7.0f}" if fl is not None else "      -"
        print(f"{de:40s} instant {instant:6.1f} ms | first token {ft:6.0f} ms | first line {fl_txt} ms | "
              f"full {full:6.0f} ms | top answer: {source}")
        for line in lines:
            print(f"    {line}")
    print()
    print(f"median first token: {statistics.median(r[2] for r in rows):.0f} ms")
    lines_ok = [r[3] for r in rows if r[3] is not None]
    if lines_ok:
        print(f"median first line:  {statistics.median(lines_ok):.0f} ms")
    print(f"median full answer: {statistics.median(r[4] for r in rows):.0f} ms")
    print(f"max instant answer: {max(r[1] for r in rows):.1f} ms")


if __name__ == "__main__":
    asyncio.run(main())
