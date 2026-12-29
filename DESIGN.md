# Live Interpreter: design notes

Goal: someone who has never seen the tool understands in one sentence what it does, can test it in a minute, and can
read the result from across the room.

## Identity
Warm "interpreter's booth" look: ink-navy surfaces (dark) or warm paper (light), with two signal colours that carry
meaning everywhere: **amber = what you do / the German side you speak**, **teal = translation / the result**.
System font stack only (no web fonts, no third-party requests; the app is privacy-first).

## Tokens (`web/src/styles.css`, `:root` and `:root[data-theme='light']`)
| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` / `--surface` / `--surface-2` | #08101c / #121f35 / #192a46 | #f6f1e7 / #fffdf8 / #f3ecdd | page, cards, chips |
| `--fg` / `--muted` | #eef3fb / #9db0cb | #1a2232 / #50596b | text (both >= 4.5:1 on surface) |
| `--accent` / `--on-accent` | #f2a541 / #11151d | #9a5200 / #fff | primary actions, steps |
| `--teal` / `--on-teal` | #2dd4bf / #08131d | #0b7168 / #fff | translation, secondary action |
| `--green` `--rose` | #4ade80 `#fb7185` | #17703a `#b4123f` | status ok / error |
| `--fs-subtitle` | clamp(22px, 2.4vw + 10px, 44px) | | live subtitles, readable at 2560 px |
| spacing | 8 / 16 / 24 / 32 px | | `--sp-1..4` |

Accent and status colours are used as text colour too, so each theme defines its own darker/lighter value instead of
reusing one hex. The theme follows the OS and can be toggled (stored in `localStorage`).

## Layout
- `Start`: one-sentence promise, big **Try it live** button, system status, 3-step setup (Chrome or Teams desktop
  tabs), plain-language glossary of the jargon.
- `Try it live`: status strip, 1 choose / 2 speak / 3 type, result with large bilingual subtitles, per-stage
  latency bars, feedback, history.
- Content width 1260 px, 1760 px from 1800 px wide, 2100 px from 2300 px; font size scales up at those breakpoints.
  Single column below 980 px; non-sticky header below 720 px. Checked at 390, 1440 and 2560.

## Plain language
Technical terms live in one place (`JARGON` in `components/ui.tsx`): echo protection (half-duplex echo gate), formal or
casual German (register Sie/du), quick replies (backchannels), private mode (local-only/DSGVO), mixed German-English
(Denglisch), word list (glossary). Each has a "?" hint (hover, focus or tap) and an entry on the Start page.

## Accessibility
Skip link, visible 3 px focus ring, labelled inputs, `role=radiogroup` / `tablist` / `meter` / `status` where used,
status never by colour alone (text + sr-only suffix), AA contrast in both themes, targets >= 38 px,
`prefers-reduced-motion` disables every animation (only transform/opacity animate otherwise).

## Chrome side panel (`chrome-extension/sidepanel.*`, 360 to 420 px wide)
Same tokens as above (ink-navy dark / warm paper light, following the OS; amber = what you do, teal = the other side's
translation), system fonts only, no external requests.
- Top to bottom: title and "Try it live", **status strip**, optional start help, toolbar (Capture meeting tab, Sie/du,
  Speak aloud), conversation, quick replies, **Hold to speak English** button (52 px, amber), reply box, collapsed Settings
  (server address, WebRTC mic, captions, mic setup, call audio level).
- Status strip always has an icon shape plus text (Connected / Starting the interpreter / Server is off / Offline /
  Could not start), never colour alone; `role=status`. Starting shows a progress bar that never reaches 100 % before the
  server really answers. The start help (install and manual command with Copy buttons) appears only when the user must act.
- Conversation: newest on top (`role=log`), source in muted small text, translation in 19 px bold; a "jump to newest"
  button appears when the user scrolled away. The latest client question carries the **suggested replies**: amber chips
  (English reply, German below in teal, provider label "Offline reply bank" or the cloud model), **Say this** and
  **Edit first**. Older suggestions disappear when a new client turn arrives; changing Sie/du refreshes them.
- Accessibility: skip link, 3 px focus ring, all targets at least 38 px, labelled inputs, buttons that act on a reply have
  descriptive `aria-label`s, toggle state in `aria-pressed` plus a check mark, `prefers-reduced-motion` removes all motion,
  Space bar acts as push-to-talk when no control has focus.
- Honesty: suggestions are neutral and never state facts, dates or numbers; the label says where they came from.

## Read-aloud view (side panel, while a briefing is active)
- For someone reading German aloud during a call: the question is pinned at the top (German 20 px bold, English below in
  muted text, interview question type in teal), the answer card has an amber border with one clause per line at
  26 px / 750 weight in `--fg` on `--surface` (AA in both themes), the English meaning at 15 px muted, key points as teal
  chips. A dashed border means "not in your briefing: honest reply".
- Controls are at least 40 px (44 px for Previous / Next / Say this); ← → or J K switch, 1 to 3 pick; keys never fire
  while typing, Space stays push-to-talk. The source label always says where the answer came from (local model, your
  briefing, or the honest reply bank). Labels exist in English and German (DE/EN button). `prefers-reduced-motion`
  still removes all motion.
- The briefing bar turns teal while a briefing is active and states "on this computer only".

## Honesty rules for the live test
- No mic path without the local server (audio never goes to a cloud service; no Web Speech API).
- Without the server (GitHub Pages) only typed/sample text works, labelled "browser demo": a short phrase list plus
  the word list, no real timings, no voice.
- A placeholder transcript (no Whisper model) and a rough word-by-word translation are both flagged in the result.
