"""Instant pre-cached meeting backchannel phrases in Sie and Du register."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class BackchannelPhrase:
    id: str
    label_en: str
    de_sie: str
    de_du: str
    intent: str


BACKCHANNELS: list[BackchannelPhrase] = [
    BackchannelPhrase(
        id="ack",
        label_en="Got it, understood.",
        de_sie="Alles klar, ich habe das verstanden.",
        de_du="Alles klar, hab ich verstanden.",
        intent="acknowledgement",
    ),
    BackchannelPhrase(
        id="moment",
        label_en="One moment please.",
        de_sie="Einen kurzen Moment bitte.",
        de_du="Kurzer Moment bitte.",
        intent="pause",
    ),
    BackchannelPhrase(
        id="repeat",
        label_en="Could you repeat that briefly?",
        de_sie="Könnten Sie den letzten Punkt bitte kurz wiederholen?",
        de_du="Kannst du den letzten Punkt bitte kurz wiederholen?",
        intent="clarification",
    ),
    BackchannelPhrase(
        id="followup",
        label_en="I have a quick follow-up question.",
        de_sie="Dazu habe ich eine kurze Rückfrage.",
        de_du="Dazu hab ich eine kurze Rückfrage.",
        intent="question",
    ),
    BackchannelPhrase(
        id="agree",
        label_en="Sounds good, I will take care of it.",
        de_sie="Das klingt gut, ich kümmere mich darum.",
        de_du="Klingt gut, ich kümmere mich drum.",
        intent="ownership",
    ),
    BackchannelPhrase(
        id="translate_note",
        label_en="I am translating live—please speak at normal pace.",
        de_sie="Ich nutze gerade einen Live-Übersetzer, Sie können gerne normal weitersprechen.",
        de_du="Ich nutz gerade einen Live-Übersetzer, sprich gern ganz normal weiter.",
        intent="meta",
    ),
]


def get_backchannel_text(phrase_id: str, formality: Literal["sie", "du"]) -> BackchannelPhrase | None:
    """Look up a backchannel phrase by ID."""
    for item in BACKCHANNELS:
        if item.id == phrase_id:
            return item
    return None
