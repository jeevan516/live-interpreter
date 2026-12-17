import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  Keyboard,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  Send,
  ServerCrash,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import {
  deleteFeedback,
  fetchFeedback,
  interpretAudioLive,
  interpretTextLive,
  promoteFeedbackToGlossary,
  saveFeedback,
  synthesizeSpeech,
  type FeedbackEntry,
  type FeedbackInput,
  type FeedbackRating,
  type Formality,
  type GlossaryEntry,
  type InputMode,
  type InterpretationTurn,
  type LangCode,
  type PrivacyMode,
} from '../api';
import { floatToPcm16Base64, openMic, TARGET_RATE, type MicSession } from '../audio';
import { simulateLocalInterpretation } from '../localFallback';
import {
  addLocalFeedback,
  deleteLocalFeedback,
  loadLocalFeedback,
  markLocalGlossary,
  SAMPLES,
} from '../liveTest';
import { Hint } from './ui';

type Direction = 'auto' | 'de' | 'en';
type MicState = 'idle' | 'asking' | 'ready' | 'blocked' | 'unsupported';

interface Props {
  online: boolean;
  hosted: boolean;
  privacyMode: PrivacyMode;
  asrBackend: string;
  ttsBackend: string;
  mtBackend: string;
  onMeetingTest: () => void;
  formality: Formality;
  setFormality: (f: Formality) => void;
  glossary: GlossaryEntry[];
  onRecheck: () => void;
  onGlossaryChanged: () => void;
}

const LANG_NAME: Record<LangCode, string> = { de: 'German', en: 'English' };
const START_CMD = 'uv run --extra local-ml python -m live_interpreter';

const STAGES: { key: string; label: string }[] = [
  { key: 'asr_ms', label: 'Speech to text' },
  { key: 'mt_ms', label: 'Translation' },
  { key: 'tts_ms', label: 'Spoken voice' },
];

function providerLabel(provider: string): string {
  if (provider.includes('your-correction')) return 'your saved correction';
  if (provider.includes('browser-demo-engine')) return 'browser demo (small phrase list)';
  if (provider.includes('local-mt')) return 'local neural model (opus-mt)';
  if (provider.includes('offline-glossary')) return 'built-in word list (offline)';
  if (provider.includes('openai-compat') || provider.includes('llm')) return 'EU cloud language model';
  return provider;
}

function isPlaceholderAsr(turn: InterpretationTurn): boolean {
  return turn.provider.includes('local-vad-fallback');
}

export function LiveTestPage(props: Props) {
  const { online, hosted, privacyMode, asrBackend, formality, setFormality, glossary } = props;

  const serverUsable = online && !hosted;
  const [direction, setDirection] = useState<Direction>('auto');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<null | 'text' | 'audio'>(null);
  const [error, setError] = useState('');
  const [turn, setTurn] = useState<InterpretationTurn | null>(null);
  const [inputMode, setInputMode] = useState<InputMode>('text');
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [playNote, setPlayNote] = useState('');
  const [speaking, setSpeaking] = useState(false);

  const [micState, setMicState] = useState<MicState>('idle');
  const [micLevel, setMicLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [toggleMode, setToggleMode] = useState(false);
  const micRef = useRef<MicSession | null>(null);
  const recTimer = useRef<number | null>(null);

  const [rating, setRating] = useState<FeedbackRating | null>(null);
  const [correction, setCorrection] = useState('');
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(false);
  const [history, setHistory] = useState<FeedbackEntry[]>([]);
  const [glossaryFor, setGlossaryFor] = useState<string | null>(null);
  const [gDe, setGDe] = useState('');
  const [gEn, setGEn] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const placeholderAsr = asrBackend === 'local-vad-fallback';

  const reloadHistory = useCallback(async () => {
    if (serverUsable) {
      try {
        setHistory(await fetchFeedback());
        return;
      } catch {
        // fall back to the browser copy
      }
    }
    setHistory(loadLocalFeedback());
  }, [serverUsable]);

  useEffect(() => {
    void reloadHistory();
  }, [reloadHistory]);

  useEffect(
    () => () => {
      micRef.current?.close();
      if (recTimer.current) window.clearInterval(recTimer.current);
    },
    [],
  );

  const speak = useCallback(async (t: InterpretationTurn) => {
    setPlayNote('');
    if (!t.translated_text.trim()) return;
    setSpeaking(true);
    try {
      // The voice is generated on demand so that it does not slow down the translation itself.
      const out = await synthesizeSpeech(t.translated_text, t.target_lang);
      setTurn((cur) =>
        cur && cur.turn_id === t.turn_id
          ? {
              ...cur,
              tts_wav_b64: out.audio_b64,
              tts_provider: out.tts_provider,
              stage_latencies: { ...(cur.stage_latencies ?? {}), tts_ms: out.tts_ms },
            }
          : cur,
      );
      if (out.tts_provider === 'wav-cue') {
        setPlayNote('No local voice is installed, so only a short confirmation tone plays (not the translation).');
      }
      const audio = new Audio(`data:audio/wav;base64,${out.audio_b64}`);
      await audio.play().catch(() => setPlayNote('The browser blocked audio playback. Press Play again.'));
    } catch {
      setPlayNote('The voice could not be generated. Is the local server still running?');
    } finally {
      setSpeaking(false);
    }
  }, []);

  const finishTurn = useCallback(
    (t: InterpretationTurn, mode: InputMode) => {
      setTurn(t);
      setInputMode(mode);
      setRating(null);
      setCorrection('');
      setNote('');
      setSaved(false);
      setGlossaryFor(null);
      if (autoSpeak && !t.suppressed && serverUsable) void speak(t);
    },
    [autoSpeak, speak, serverUsable],
  );

  const runText = async (value: string, mode: InputMode) => {
    const clean = value.trim();
    if (!clean) return;
    setError('');
    setBusy('text');
    const hint = direction === 'auto' ? null : direction;
    try {
      let t: InterpretationTurn;
      if (serverUsable) {
        t = await interpretTextLive({ text: clean, formality, explicit_source_lang: hint });
      } else {
        t = simulateLocalInterpretation({ text: clean, speaker: 'user', formality, glossary, seq: history.length + 1 });
      }
      finishTurn(t, mode);
    } catch {
      setError('The local server did not answer. Is it still running? Use "Check again" above.');
    } finally {
      setBusy(null);
    }
  };

  const runAudio = async (pcm: Float32Array) => {
    setError('');
    setBusy('audio');
    try {
      const t = await interpretAudioLive({
        audio_b64: floatToPcm16Base64(pcm),
        sample_rate: TARGET_RATE,
        formality,
        explicit_source_lang: direction === 'auto' ? null : direction,
      });
      finishTurn(t, 'mic');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Audio could not be processed.');
    } finally {
      setBusy(null);
    }
  };

  const allowMic = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicState('unsupported');
      return;
    }
    setMicState('asking');
    try {
      micRef.current = await openMic(setMicLevel);
      setMicState('ready');
    } catch {
      setMicState('blocked');
    }
  };

  const startRec = () => {
    if (!micRef.current || recording || busy) return;
    micRef.current.start();
    setRecording(true);
    setRecSeconds(0);
    recTimer.current = window.setInterval(() => setRecSeconds((s) => s + 0.1), 100);
  };

  const stopRec = () => {
    if (!micRef.current || !recording) return;
    setRecording(false);
    if (recTimer.current) window.clearInterval(recTimer.current);
    const clip = micRef.current.stop();
    if (!clip || clip.seconds < 0.4) {
      setError('That was too short. Hold the button while you speak, then let go.');
      return;
    }
    void runAudio(clip.pcm);
  };

  const submitFeedback = async () => {
    if (!turn || saved) return;
    const finalRating: FeedbackRating = rating ?? 'down';
    const input: FeedbackInput = {
      rating: finalRating,
      source_text: turn.source_text,
      translated_text: turn.translated_text,
      source_lang: turn.source_lang,
      target_lang: turn.target_lang,
      correction: correction.trim() === turn.translated_text.trim() ? '' : correction.trim(),
      note: note.trim(),
      provider: turn.provider,
      latency_ms: turn.latency_ms,
      stage_latencies: turn.stage_latencies ?? null,
      input_mode: inputMode,
    };
    try {
      if (serverUsable) await saveFeedback(input);
      else addLocalFeedback(input);
      setSaved(true);
      setStatusMsg('Feedback saved.');
      await reloadHistory();
    } catch {
      setError('Feedback could not be saved.');
    }
  };

  const removeEntry = async (id: string) => {
    try {
      if (serverUsable) await deleteFeedback(id);
      else deleteLocalFeedback(id);
      await reloadHistory();
    } catch {
      setError('Could not delete that entry.');
    }
  };

  const promote = async (entry: FeedbackEntry) => {
    if (!gDe.trim() || !gEn.trim()) return;
    try {
      if (serverUsable) {
        await promoteFeedbackToGlossary(entry.id, gDe.trim(), gEn.trim());
        props.onGlossaryChanged();
      } else {
        markLocalGlossary(entry.id);
      }
      setGlossaryFor(null);
      setStatusMsg(`Added "${gDe.trim()}" = "${gEn.trim()}" to the word list.`);
      await reloadHistory();
    } catch {
      setError('Could not add the term to the glossary.');
    }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(history, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'live-interpreter-feedback.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // Space bar anywhere on the page (outside text fields) = push to talk
  useEffect(() => {
    if (micState !== 'ready' || toggleMode) return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const el = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName)) return;
      e.preventDefault();
      startRec();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') stopRec();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [micState, toggleMode, recording, busy]);

  const detected = turn && !turn.suppressed ? `${LANG_NAME[turn.source_lang]} → ${LANG_NAME[turn.target_lang]}` : null;
  const totalMs = turn
    ? Math.max(turn.latency_ms, Object.values(turn.stage_latencies ?? {}).reduce((a, b) => a + b, 0))
    : 0;
  const maxStage = turn
    ? Math.max(1, totalMs, ...Object.values(turn.stage_latencies ?? {}))
    : 1;

  return (
    <div className="live-page">
      <section className="page-head">
        <h2>Try it live</h2>
        <p>
          Say or type one sentence. You will see the transcript, the translation, which of your glossary words were
          used, and how long each step took. Then tell the interpreter if it got it right. Ready for more?{' '}
          <button type="button" className="link-btn" onClick={props.onMeetingTest}>Test it in a real meeting</button>.
        </p>
      </section>

      {/* STATUS */}
      <section className="status-strip" aria-label="Status" aria-live="polite">
        <StatusCell
          ok={serverUsable}
          label="Local server"
          value={serverUsable ? 'Connected (127.0.0.1:8765)' : hosted ? 'Not available on this web page' : 'Not running'}
        />
        <StatusCell
          ok={serverUsable && !placeholderAsr}
          warn={serverUsable && placeholderAsr}
          label="Speech recognition"
          value={serverUsable ? (placeholderAsr ? 'No speech model installed' : asrBackend) : 'Needs the local server'}
        />
        <StatusCell
          ok={serverUsable && props.mtBackend.startsWith('opus-mt')}
          warn={serverUsable && !props.mtBackend.startsWith('opus-mt')}
          label="Translation"
          value={
            serverUsable
              ? props.mtBackend.startsWith('opus-mt')
                ? 'Local neural model'
                : 'Basic rules (add --extra local-mt)'
              : 'Needs the local server'
          }
        />
        <StatusCell
          ok={micState === 'ready'}
          idle={micState === 'idle' || micState === 'asking'}
          warn={micState === 'blocked' || micState === 'unsupported'}
          label="Microphone"
          value={
            micState === 'ready'
              ? 'Allowed and listening'
              : micState === 'blocked'
                ? 'Blocked in the browser'
                : micState === 'unsupported'
                  ? 'Not supported here'
                  : micState === 'asking'
                    ? 'Waiting for your answer'
                    : 'Not allowed yet'
          }
        />
        <StatusCell
          ok
          label="Direction"
          value={
            detected
              ? `${detected} (detected)`
              : direction === 'auto'
                ? 'Automatic: German or English'
                : direction === 'de'
                  ? 'German → English'
                  : 'English → German'
          }
        />
        <StatusCell
          ok={privacyMode === 'local-only'}
          warn={privacyMode !== 'local-only'}
          label="Privacy"
          value={privacyMode === 'local-only' ? 'Private: audio stays here' : 'EU cloud mode is on'}
          hint="localOnly"
        />
      </section>

      {!serverUsable && (
        <section className="notice notice-warn" role="status">
          <ServerCrash size={20} aria-hidden="true" />
          <div>
            <h3>{hosted ? 'Live mode needs the local server' : 'The local server is not running'}</h3>
            <p>
              {hosted
                ? 'This page is the static web demo, so it cannot hear you or run the real interpreter. '
                : 'Start the interpreter on this computer to use your microphone and the real pipeline. '}
              Download the project, open a terminal in it and run:
            </p>
            <code className="cmd">{START_CMD}</code>
            <p>
              Then open <a href="http://127.0.0.1:8765/#live">http://127.0.0.1:8765/#live</a>.
              {' '}
              Until then you can still try typed sentences below. They use a small <strong>browser demo</strong> (a short
              list of known phrases plus your word list), not the real speech and translation engines.
            </p>
            {!hosted && (
              <button type="button" className="btn" onClick={props.onRecheck}>
                <RefreshCw size={15} aria-hidden="true" /> Check again
              </button>
            )}
          </div>
        </section>
      )}

      <div className="live-grid">
        <div className="live-col">
          {/* 1 SETTINGS */}
          <section className="card" aria-labelledby="lt-set">
            <h3 className="card-title" id="lt-set">
              <span className="step-no">1</span> Choose how to test
            </h3>
            <div className="field">
              <span className="field-label" id="dir-label">Language you will speak</span>
              <div className="seg" role="radiogroup" aria-labelledby="dir-label">
                {(
                  [
                    ['auto', 'Detect it'],
                    ['de', 'German'],
                    ['en', 'English'],
                  ] as [Direction, string][]
                ).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={direction === v}
                    className={`seg-btn ${direction === v ? 'active' : ''}`}
                    onClick={() => setDirection(v)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span className="field-label" id="reg-label">
                <Hint term="register">German style for the output</Hint>
              </span>
              <div className="seg" role="radiogroup" aria-labelledby="reg-label">
                <button
                  type="button"
                  role="radio"
                  aria-checked={formality === 'sie'}
                  className={`seg-btn ${formality === 'sie' ? 'active' : ''}`}
                  onClick={() => setFormality('sie')}
                >
                  Formal (Sie)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={formality === 'du'}
                  className={`seg-btn ${formality === 'du' ? 'active' : ''}`}
                  onClick={() => setFormality('du')}
                >
                  Casual (du)
                </button>
              </div>
            </div>
          </section>

          {/* 2 MIC */}
          <section className="card" aria-labelledby="lt-mic">
            <h3 className="card-title" id="lt-mic">
              <span className="step-no">2</span> Speak
            </h3>
            {!serverUsable ? (
              <p className="muted">
                The microphone test needs the local server, because speech recognition runs there and your audio is
                never sent to a cloud service.
              </p>
            ) : micState !== 'ready' ? (
              <>
                <p className="muted">
                  Your browser will ask for permission. Audio is sent only to the server on this computer.
                </p>
                <button
                  type="button"
                  className="btn btn-accent btn-lg"
                  onClick={() => void allowMic()}
                  disabled={micState === 'asking'}
                >
                  <Mic size={18} aria-hidden="true" /> Allow microphone
                </button>
                {micState === 'blocked' && (
                  <p className="inline-error" role="alert">
                    <MicOff size={15} aria-hidden="true" /> The browser blocked the microphone. Click the lock icon in
                    the address bar, allow the microphone and press the button again.
                  </p>
                )}
                {micState === 'unsupported' && (
                  <p className="inline-error" role="alert">
                    This browser or page cannot access a microphone. Use localhost or HTTPS, or type a sentence instead.
                  </p>
                )}
              </>
            ) : (
              <>
                {placeholderAsr && (
                  <p className="inline-error" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" /> No local speech model is installed, so the
                    transcript will be a placeholder. Restart with <code>{START_CMD}</code>.
                  </p>
                )}
                <div className="talk-row">
                  <button
                    type="button"
                    className={`talk-btn ${recording ? 'rec' : ''}`}
                    aria-pressed={recording}
                    disabled={busy !== null}
                    onPointerDown={(e) => {
                      if (toggleMode) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      startRec();
                    }}
                    onPointerUp={() => !toggleMode && stopRec()}
                    onPointerCancel={() => !toggleMode && stopRec()}
                    onClick={() => (toggleMode ? (recording ? stopRec() : startRec()) : undefined)}
                    onKeyDown={(e) => {
                      if (!toggleMode && (e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                        e.preventDefault();
                        startRec();
                      }
                    }}
                    onKeyUp={(e) => {
                      if (!toggleMode && (e.key === ' ' || e.key === 'Enter')) stopRec();
                    }}
                  >
                    <Mic size={26} aria-hidden="true" />
                    <span>
                      {busy === 'audio'
                        ? 'Working…'
                        : recording
                          ? toggleMode
                            ? `Recording ${recSeconds.toFixed(1)} s. Click to stop`
                            : `Recording ${recSeconds.toFixed(1)} s. Let go to translate`
                          : toggleMode
                            ? 'Click to start talking'
                            : 'Hold to talk'}
                    </span>
                  </button>
                  <div className="meter-col">
                    <div
                      className="meter-track"
                      role="meter"
                      aria-label="Microphone level"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(micLevel * 100)}
                    >
                      <div className="meter-fill" style={{ width: `${Math.round(micLevel * 100)}%` }} />
                    </div>
                    <span className="muted">Speak and watch the bar move. If it stays empty, the wrong microphone may be selected.</span>
                  </div>
                </div>
                <label className="check">
                  <input type="checkbox" checked={toggleMode} onChange={(e) => setToggleMode(e.target.checked)} />
                  Click once to start and once to stop (instead of holding)
                </label>
                {!toggleMode && (
                  <p className="muted">
                    <Keyboard size={13} aria-hidden="true" /> Tip: you can also hold the space bar.
                  </p>
                )}
              </>
            )}
          </section>

          {/* TYPE */}
          <section className="card" aria-labelledby="lt-type">
            <h3 className="card-title" id="lt-type">
              <span className="step-no">{serverUsable ? '3' : '2'}</span> Or type a sentence
            </h3>
            <form
              className="form-bar"
              onSubmit={(e) => {
                e.preventDefault();
                void runText(text, 'text');
              }}
            >
              <label className="sr-only" htmlFor="lt-text">Sentence to translate</label>
              <input
                id="lt-text"
                className="grow"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Type German or English, e.g. Wann ist die Abnahme geplant?"
                maxLength={500}
              />
              <button type="submit" className="btn btn-teal" disabled={busy !== null || !text.trim()}>
                <Send size={15} aria-hidden="true" /> Translate
              </button>
            </form>
            <div className="sample-label muted">Or pick a sample sentence:</div>
            <div className="chip-row">
              {SAMPLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="chip-btn"
                  disabled={busy !== null}
                  onClick={() => {
                    setText(s.text);
                    void runText(s.text, 'sample');
                  }}
                >
                  <span className={`lang-dot ${s.lang}`} aria-hidden="true">{s.lang.toUpperCase()}</span>
                  {s.text}
                  {s.note && <em>{s.note}</em>}
                </button>
              ))}
            </div>
          </section>
        </div>

        <div className="live-col">
          {/* RESULT */}
          <section className="card result-card" aria-labelledby="lt-res" aria-live="polite">
            <h3 className="card-title" id="lt-res">Result</h3>
            {error && (
              <p className="inline-error" role="alert">
                <AlertTriangle size={15} aria-hidden="true" /> {error}
              </p>
            )}
            {busy && <p className="muted">Translating…</p>}
            {!turn && !busy && (
              <div className="empty-state">
                <div className="wave" aria-hidden="true">
                  {Array.from({ length: 9 }).map((_, i) => (
                    <span key={i} style={{ animationDelay: `${i * 90}ms` }} />
                  ))}
                </div>
                <p>Nothing yet. Press and hold the talk button, or pick a sample sentence.</p>
              </div>
            )}
            {turn && turn.suppressed && (
              <p className="inline-error" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                {turn.suppression_reason === 'empty_speech'
                  ? ' No speech was heard. Move closer to the microphone and try again.'
                  : turn.suppression_reason === 'asr_loading'
                  ? ' Speech recognition is still loading. Wait a few seconds and try again.'
                  : ` This was ignored on purpose (${turn.suppression_reason}).`}
              </p>
            )}
            {turn && !turn.suppressed && (
              <>
                {isPlaceholderAsr(turn) && (
                  <p className="inline-error" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" /> This transcript is a placeholder, not what you said:
                    no speech model is installed.
                  </p>
                )}
                <div className="subtitle-pair">
                  <div className="subtitle src" lang={turn.source_lang}>
                    <span className="subtitle-tag">{LANG_NAME[turn.source_lang]} (heard)</span>
                    <p>{turn.source_text}</p>
                  </div>
                  <div className="subtitle dst" lang={turn.target_lang}>
                    <span className="subtitle-tag">{LANG_NAME[turn.target_lang]} (translation)</span>
                    <p>{turn.translated_text}</p>
                  </div>
                </div>

                {turn.translation_quality === 'rough' && (
                  <p className="notice-inline" role="note">
                    <AlertTriangle size={15} aria-hidden="true" /> Rough translation: the built-in offline engine only
                    knows common office phrases and your word list, so it translates word by word here. Correct it
                    below and it will remember, or use the EU cloud mode for full sentences.
                  </p>
                )}
                {turn.translation_quality === 'correction' && (
                  <p className="notice-inline ok" role="note">
                    <Check size={15} aria-hidden="true" /> This is the correction you saved earlier for this sentence.
                  </p>
                )}
                <div className="chip-row">
                  <span className="pill teal">
                    {detected} · {Math.round(turn.detection_confidence * 100)}% sure
                  </span>
                  {turn.is_mixed_denglisch && (
                    <span className="pill warn">
                      <Hint term="denglisch">Mixed German-English</Hint>
                    </span>
                  )}
                  <span className="pill">Engine: {providerLabel(turn.provider)}</span>
                </div>

                <div className="sub-block">
                  <h4>
                    <Hint term="glossary">Word list matches</Hint>
                  </h4>
                  {turn.glossary_applied.length ? (
                    <div className="chip-row">
                      {turn.glossary_applied.map((g) => (
                        <span key={g.de} className="tag">
                          {g.de} → {g.en}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="muted">None of your glossary words were in this sentence.</p>
                  )}
                </div>

                <div className="sub-block">
                  <h4>How long each step took</h4>
                  {turn.stage_latencies ? (
                    <ul className="latency-list">
                      {STAGES.filter((s) => turn.stage_latencies && s.key in turn.stage_latencies).map((s) => {
                        const v = turn.stage_latencies![s.key];
                        return (
                          <li key={s.key}>
                            <span className="lat-name">{s.label}</span>
                            <span
                              className="lat-bar"
                              role="img"
                              aria-label={`${s.label}: ${Math.round(v)} milliseconds`}
                            >
                              <span style={{ width: `${Math.max(2, (v / maxStage) * 100)}%` }} />
                            </span>
                            <span className="lat-val">{Math.round(v)} ms</span>
                          </li>
                        );
                      })}
                      {!('tts_ms' in turn.stage_latencies) && serverUsable && (
                        <li className="lat-pending">
                          <span className="lat-name">Spoken voice</span>
                          <span className="muted">created when you press Play</span>
                          <span />
                        </li>
                      )}
                      <li className="lat-total">
                        <span className="lat-name">Total</span>
                        <span className="lat-bar" aria-hidden="true">
                          <span style={{ width: '100%' }} />
                        </span>
                        <span className="lat-val">{Math.round(totalMs)} ms</span>
                      </li>
                    </ul>
                  ) : (
                    <p className="muted">
                      The browser demo does not measure real timings. Start the local server to see speech, translation
                      and voice timings.
                    </p>
                  )}
                </div>

                <div className="pill-row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void speak(turn)}
                    disabled={!serverUsable || speaking}
                  >
                    <Play size={15} aria-hidden="true" /> {speaking ? 'Creating voice…' : 'Play spoken translation'}
                  </button>
                  <label className="check">
                    <input type="checkbox" checked={autoSpeak} onChange={(e) => setAutoSpeak(e.target.checked)} />
                    Play automatically
                  </label>
                </div>
                {!serverUsable && (
                  <p className="muted">Spoken output needs the local server (the voice runs on this computer).</p>
                )}
                {playNote && <p className="muted">{playNote}</p>}
              </>
            )}
          </section>

          {/* FEEDBACK */}
          {turn && !turn.suppressed && (
            <section className="card" aria-labelledby="lt-fb">
              <h3 className="card-title" id="lt-fb">Was this translation right?</h3>
              <div className="pill-row">
                <button
                  type="button"
                  className={`btn ${rating === 'up' ? 'btn-teal' : ''}`}
                  aria-pressed={rating === 'up'}
                  onClick={() => setRating('up')}
                  disabled={saved}
                >
                  <ThumbsUp size={16} aria-hidden="true" /> Good
                </button>
                <button
                  type="button"
                  className={`btn ${rating === 'down' ? 'btn-danger-solid' : ''}`}
                  aria-pressed={rating === 'down'}
                  onClick={() => setRating('down')}
                  disabled={saved}
                >
                  <ThumbsDown size={16} aria-hidden="true" /> Needs work
                </button>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="lt-corr">Better translation (optional)</label>
                <textarea
                  id="lt-corr"
                  rows={2}
                  value={correction}
                  onChange={(e) => setCorrection(e.target.value)}
                  placeholder={turn.translated_text}
                  disabled={saved}
                />
                <span className="muted">
                  If you write one, the interpreter will use it next time you say exactly this sentence.
                </span>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="lt-note">Note to yourself (optional)</label>
                <input
                  id="lt-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. too slow, wrong tone, term missing"
                  disabled={saved}
                  maxLength={300}
                />
              </div>
              <button
                type="button"
                className="btn btn-accent"
                onClick={() => void submitFeedback()}
                disabled={saved || (!rating && !correction.trim())}
              >
                {saved ? (
                  <>
                    <Check size={15} aria-hidden="true" /> Saved
                  </>
                ) : (
                  'Save feedback'
                )}
              </button>
              <p className="muted" role="status">
                {statusMsg}
              </p>
            </section>
          )}
        </div>
      </div>

      {/* HISTORY */}
      <section className="card" aria-labelledby="lt-hist">
        <div className="card-hdr">
          <h3 className="card-title" id="lt-hist">Your tries ({history.length})</h3>
          <button type="button" className="btn" onClick={exportJson} disabled={!history.length}>
            <Download size={15} aria-hidden="true" /> Download as JSON
          </button>
        </div>
        <p className="muted">
          {serverUsable
            ? 'Saved on this computer in data/live_test_feedback.jsonl (not committed to git). Use it to improve the word list and corrections.'
            : 'Saved only in this browser (the local server is not connected).'}
        </p>
        {history.length === 0 && <p className="muted">No feedback yet.</p>}
        <ul className="history">
          {history.map((h) => (
            <li key={h.id} className={`hist-item ${h.rating}`}>
              <div className="hist-head">
                <span className={`rate ${h.rating}`} aria-label={h.rating === 'up' ? 'Good' : 'Needs work'}>
                  {h.rating === 'up' ? <ThumbsUp size={14} aria-hidden="true" /> : <ThumbsDown size={14} aria-hidden="true" />}
                </span>
                <span className="muted">
                  {h.source_lang.toUpperCase()} → {h.target_lang.toUpperCase()} · {h.input_mode} · {Math.round(h.latency_ms)} ms ·{' '}
                  {providerLabel(h.provider)}
                </span>
                <span className="grow" />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setGlossaryFor(glossaryFor === h.id ? null : h.id);
                    setGDe('');
                    setGEn('');
                  }}
                  disabled={h.glossary_added}
                >
                  {h.glossary_added ? 'In word list' : 'Add to word list'}
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void removeEntry(h.id)} aria-label="Delete this entry">
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
              <p className="hist-src">{h.source_text}</p>
              <p className="hist-dst">{h.translated_text}</p>
              {h.correction && (
                <p className="hist-fix">
                  <Check size={13} aria-hidden="true" /> Your correction: {h.correction}
                </p>
              )}
              {h.note && <p className="muted">Note: {h.note}</p>}
              {glossaryFor === h.id && (
                <form
                  className="form-bar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void promote(h);
                  }}
                >
                  <label className="sr-only" htmlFor={`g-de-${h.id}`}>German term</label>
                  <input id={`g-de-${h.id}`} placeholder="German word, e.g. Abnahme" value={gDe} onChange={(e) => setGDe(e.target.value)} />
                  <label className="sr-only" htmlFor={`g-en-${h.id}`}>English term</label>
                  <input id={`g-en-${h.id}`} placeholder="English word, e.g. client sign-off" value={gEn} onChange={(e) => setGEn(e.target.value)} />
                  <button type="submit" className="btn btn-teal" disabled={!gDe.trim() || !gEn.trim()}>
                    Add
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function StatusCell(props: {
  ok: boolean;
  warn?: boolean;
  idle?: boolean;
  label: string;
  value: string;
  hint?: 'localOnly';
}) {
  const state = props.warn ? 'warn' : props.ok ? 'ok' : props.idle ? 'idle' : 'off';
  return (
    <div className={`status-cell ${state}`}>
      <span className="status-dot" aria-hidden="true" />
      <div>
        <div className="status-label">
          {props.hint ? <Hint term={props.hint}>{props.label}</Hint> : props.label}
        </div>
        <div className="status-value">
          {props.value}
          <span className="sr-only">{state === 'ok' ? ' (ok)' : state === 'warn' ? ' (needs attention)' : state === 'idle' ? ' (waiting for you)' : ' (not ready)'}</span>
        </div>
      </div>
    </div>
  );
}
