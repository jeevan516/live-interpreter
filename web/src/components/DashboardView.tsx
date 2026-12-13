import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Download,
  FileText,
  Headphones,
  Mic,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Volume2,
} from 'lucide-react';
import {
  fetchSecurityStatus,
  type AudioDiagnostics,
  type BackchannelPhrase,
  type DesktopBridgeStatus,
  type Formality,
  type GlossaryEntry,
  type InterpretationTurn,
  type PrivacyMode,
  type SecurityStatus,
  type SessionAnalytics,
  type SpeakerRole,
} from '../api';
import { downsampleTo16k, floatToPcm16Base64 } from '../audio';

type DashboardTab = 'hud' | 'analytics' | 'routing' | 'glossary';

interface DashboardViewProps {
  online: boolean;
  privacyMode: PrivacyMode;
  onTogglePrivacy: (mode: PrivacyMode) => void;
  formality: Formality;
  setFormality: (f: Formality) => void;
  turns: InterpretationTurn[];
  analytics: SessionAnalytics;
  glossary: GlossaryEntry[];
  backchannels: BackchannelPhrase[];
  devices: AudioDiagnostics;
  bridgeStatus?: DesktopBridgeStatus | null;
  asrBackend?: string;
  ttsBackend?: string;
  summaryMd: string;
  simulating: boolean;
  onSimulateCall: () => void;
  onRunTurn: (text: string, speaker: SpeakerRole) => Promise<InterpretationTurn>;
  onIncomingTurn?: (turn: InterpretationTurn) => void;
  onTriggerEchoTest: () => Promise<void>;
  onStartBridge?: () => Promise<void>;
  onStopBridge?: () => Promise<void>;
  onBackchannel: (phraseId: string) => void;
  onAddGlossary: (de: string, en: string) => Promise<void>;
  onDeleteGlossary: (de: string) => Promise<void>;
  onExportSummary: () => Promise<void>;
  onResetSession: () => Promise<void>;
  onSpeak: (text: string, lang: 'de' | 'en', wavB64?: string | null) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  online,
  privacyMode,
  onTogglePrivacy,
  formality,
  setFormality,
  turns,
  analytics,
  glossary,
  backchannels,
  devices,
  bridgeStatus,
  asrBackend = 'local-vad-fallback',
  ttsBackend = 'wav-cue+browser-neural',
  summaryMd,
  simulating,
  onSimulateCall,
  onRunTurn,
  onIncomingTurn,
  onTriggerEchoTest,
  onStartBridge,
  onStopBridge,
  onBackchannel,
  onAddGlossary,
  onDeleteGlossary,
  onExportSummary,
  onResetSession,
  onSpeak,
}) => {
  const [tab, setTab] = useState<DashboardTab>('hud');
  const [speakVoice, setSpeakVoice] = useState(true);
  const [speaker, setSpeaker] = useState<SpeakerRole>('client');
  const [inputText, setInputText] = useState('');
  const [glossarySearch, setGlossarySearch] = useState('');
  const [newDe, setNewDe] = useState('');
  const [newEn, setNewEn] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [micActive, setMicActive] = useState(false);
  const [micError, setMicError] = useState('');
  const [copiedExtPath, setCopiedExtPath] = useState(false);
  const [liveVoiceActive, setLiveVoiceActive] = useState(false);
  const [liveVoiceLevel, setLiveVoiceLevel] = useState(0);
  const [liveVoiceStatus, setLiveVoiceStatus] = useState('');
  const [firewall, setFirewall] = useState<SecurityStatus | null>(null);
  const micTimerRef = useRef<number | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const liveVoiceRef = useRef<{
    ws: WebSocket | null;
    ctx: AudioContext | null;
    stream: MediaStream | null;
    proc: ScriptProcessorNode | null;
    rec: { stop: () => void } | null;
  }>({ ws: null, ctx: null, stream: null, proc: null, rec: null });

  const stopLiveVoice = () => {
    const cur = liveVoiceRef.current;
    if (cur.proc) {
      cur.proc.disconnect();
      cur.proc.onaudioprocess = null;
      cur.proc = null;
    }
    if (cur.ws && cur.ws.readyState === WebSocket.OPEN) {
      // Flush remaining VAD buffer in Python backend
      cur.ws.send(
        JSON.stringify({
          type: 'audio_chunk',
          audio_b64: 'AAAA',
          sample_rate: 16000,
          encoding: 'pcm_s16le',
          speaker,
          formality,
          commit: true,
        }),
      );
      window.setTimeout(() => {
        cur.ws?.close();
      }, 250);
    } else {
      cur.ws?.close();
    }
    cur.ws = null;
    if (cur.stream) {
      cur.stream.getTracks().forEach((t) => t.stop());
      cur.stream = null;
    }
    if (cur.ctx) {
      void cur.ctx.close();
      cur.ctx = null;
    }
    if (cur.rec) {
      try {
        cur.rec.stop();
      } catch {
        // Ignore
      }
      cur.rec = null;
    }
    setLiveVoiceActive(false);
    setLiveVoiceLevel(0);
  };

  useEffect(() => {
    if (!online) {
      setFirewall(null);
      return;
    }
    fetchSecurityStatus().then(setFirewall).catch(() => {});
  }, [online, privacyMode]);

  useEffect(() => {
    return () => {
      if (micTimerRef.current) window.clearInterval(micTimerRef.current);
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      stopLiveVoice();
    };
  }, []);

  const toggleLiveVoiceInput = async () => {
    if (liveVoiceActive) {
      stopLiveVoice();
      setLiveVoiceStatus('Stopped microphone capture.');
      return;
    }
    setLiveVoiceStatus('');

    if (!online) {
      const win = window as unknown as {
        SpeechRecognition?: new () => {
          lang: string;
          continuous: boolean;
          interimResults: boolean;
          onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
          onerror: ((e: { error?: string }) => void) | null;
          start: () => void;
          stop: () => void;
        };
        webkitSpeechRecognition?: new () => {
          lang: string;
          continuous: boolean;
          interimResults: boolean;
          onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
          onerror: ((e: { error?: string }) => void) | null;
          start: () => void;
          stop: () => void;
        };
      };
      const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (!SpeechRec) {
        setLiveVoiceStatus('Start FastAPI (:8765) for Whisper mic ASR or open in Chrome/Edge.');
        return;
      }
      const rec = new SpeechRec();
      rec.lang = speaker === 'client' ? 'de-DE' : 'en-US';
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i += 1) {
          if (e.results[i].isFinal) {
            const spoken = e.results[i][0]?.transcript?.trim();
            if (spoken) {
              void onRunTurn(spoken, speaker).then((t) => {
                if (!t.suppressed && speakVoice) onSpeak(t.translated_text, t.target_lang, t.tts_wav_b64);
              });
            }
          }
        }
      };
      rec.onerror = (e) => {
        setLiveVoiceStatus(`Speech input error: ${e.error || 'unavailable'}`);
        setLiveVoiceActive(false);
      };
      liveVoiceRef.current.rec = rec;
      rec.start();
      setLiveVoiceActive(true);
      setLiveVoiceStatus('Listening via browser SpeechRecognition…');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/interpret`);
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      const zero = ctx.createGain();
      zero.gain.value = 0;

      liveVoiceRef.current = { ws, ctx, stream, proc, rec: null };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'vad_state') {
            setLiveVoiceLevel(Math.min(100, Math.round((msg.rms || 0) * 650)));
          } else if (msg.type === 'turn' && msg.turn) {
            const turn = msg.turn as InterpretationTurn;
            onIncomingTurn?.(turn);
            if (!turn.suppressed && speakVoice) {
              onSpeak(turn.translated_text, turn.target_lang, turn.tts_wav_b64);
            }
          }
        } catch {
          // Ignore malformed websocket frames
        }
      };

      let acc: Float32Array[] = [];
      let lastFlush = performance.now();
      proc.onaudioprocess = (evt) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        acc.push(downsampleTo16k(new Float32Array(evt.inputBuffer.getChannelData(0)), ctx.sampleRate));
        const now = performance.now();
        if (now - lastFlush >= 220) {
          let total = 0;
          for (const c of acc) total += c.length;
          const merged = new Float32Array(total);
          let off = 0;
          for (const c of acc) {
            merged.set(c, off);
            off += c.length;
          }
          acc = [];
          lastFlush = now;
          ws.send(
            JSON.stringify({
              type: 'audio_chunk',
              audio_b64: floatToPcm16Base64(merged),
              sample_rate: 16000,
              encoding: 'pcm_s16le',
              speaker,
              formality,
            }),
          );
        }
      };

      src.connect(proc);
      proc.connect(zero);
      zero.connect(ctx.destination);
      setLiveVoiceActive(true);
      setLiveVoiceStatus(`Streaming mic → Whisper (${asrBackend})… Speak naturally.`);
    } catch (err) {
      setLiveVoiceStatus(`Microphone failed: ${err instanceof Error ? err.message : String(err)}`);
      stopLiveVoice();
    }
  };

  const toggleMicMeter = async () => {
    if (micActive) {
      if (micTimerRef.current) window.clearInterval(micTimerRef.current);
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
      setMicActive(false);
      setMicLevel(0);
      return;
    }
    setMicError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      setMicActive(true);
      micTimerRef.current = window.setInterval(() => {
        analyser.getByteFrequencyData(buf);
        const avg = buf.reduce((a, b) => a + b, 0) / buf.length;
        setMicLevel(Math.min(100, Math.round((avg / 140) * 100)));
      }, 100);
    } catch {
      setMicError('Microphone permission unavailable in this browser context.');
    }
  };

  const filteredGlossary = glossary.filter(
    (g) =>
      g.de.toLowerCase().includes(glossarySearch.toLowerCase()) ||
      g.en.toLowerCase().includes(glossarySearch.toLowerCase()),
  );

  const maxLatency = Math.max(5, ...analytics.latency_history.map((h) => h.latency_ms));

  const downloadSummaryMd = () => {
    if (!summaryMd) return;
    const blob = new Blob([summaryMd], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'meeting-recap-de-en.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Top Action & Mode Controls */}
      <div className="card-hdr">
        <div className="subtab-bar" role="tablist" aria-label="Dashboard sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'hud'}
            className={`subtab-btn ${tab === 'hud' ? 'active' : ''}`}
            onClick={() => setTab('hud')}
          >
            <Mic size={14} aria-hidden="true" />
            Live Call HUD
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'analytics'}
            className={`subtab-btn ${tab === 'analytics' ? 'active' : ''}`}
            onClick={() => setTab('analytics')}
          >
            <BarChart3 size={14} aria-hidden="true" />
            Latency &amp; Telemetry
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'routing'}
            className={`subtab-btn ${tab === 'routing' ? 'active' : ''}`}
            onClick={() => setTab('routing')}
          >
            <Headphones size={14} aria-hidden="true" />
            Audio &amp; Chrome Bridge
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'glossary'}
            className={`subtab-btn ${tab === 'glossary' ? 'active' : ''}`}
            onClick={() => setTab('glossary')}
          >
            <BookOpen size={14} aria-hidden="true" />
            Glossary &amp; Recap ({glossary.length})
          </button>
        </div>

        <div className="pill-row">
          <button
            type="button"
            className="btn"
            onClick={() => onTogglePrivacy(privacyMode === 'local-only' ? 'eu-cloud' : 'local-only')}
          >
            <ShieldCheck size={14} aria-hidden="true" />
            DSGVO: {privacyMode}
          </button>
          <button type="button" className="btn btn-accent" onClick={onSimulateCall} disabled={simulating}>
            <Play size={14} aria-hidden="true" />
            {simulating ? 'Simulating…' : 'Simulate Client Sprint Call'}
          </button>
          <button type="button" className="btn" onClick={() => void onResetSession()} title="Clear session turns">
            <RotateCcw size={14} aria-hidden="true" />
            Reset
          </button>
        </div>
      </div>

      {/* KPI Telemetry Strip */}
      <div className="kpi-grid" aria-label="Session telemetry KPIs">
        <div className="kpi-card">
          <span className="kpi-label">Translated Turns</span>
          <span className="kpi-val">{analytics.turn_count}</span>
          <span className="kpi-sub">
            {analytics.de_to_en_count} DE→EN · {analytics.en_to_de_count + analytics.backchannel_count} EN→DE
          </span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Avg / P95 Latency</span>
          <span className="kpi-val" style={{ color: 'var(--teal)' }}>
            {analytics.avg_latency_ms} ms
          </span>
          <span className="kpi-sub">p95: {analytics.p95_latency_ms} ms · {online ? 'FastAPI' : 'Browser Demo'}</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Denglisch &amp; Glossary Hits</span>
          <span className="kpi-val" style={{ color: 'var(--accent)' }}>
            {analytics.glossary_hit_count}
          </span>
          <span className="kpi-sub">{analytics.denglisch_count} mixed Denglisch turns parsed</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Echo Loops Prevented</span>
          <span className="kpi-val" style={{ color: 'var(--green)' }}>
            {analytics.suppressed_count}
          </span>
          <span className="kpi-sub">Half-duplex PTT + 450 ms cooldown</span>
        </div>
      </div>

      {/* TAB 1: Live Call HUD */}
      {tab === 'hud' && (
        <section className="card" aria-label="Live bilingual interpreter stream">
          <div className="card-hdr">
            <h3 className="card-title">
              <Activity size={16} aria-hidden="true" />
              Live Call Stream (Click Turn Audio or Type Prompt)
            </h3>
            <div className="pill-row">
              <div className="seg" role="group" aria-label="German formality register">
                <button
                  type="button"
                  className={formality === 'sie' ? 'active' : ''}
                  onClick={() => setFormality('sie')}
                >
                  Sie (Client)
                </button>
                <button
                  type="button"
                  className={formality === 'du' ? 'active' : ''}
                  onClick={() => setFormality('du')}
                >
                  Du (Team)
                </button>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setSpeakVoice((v) => !v)}
                aria-pressed={speakVoice}
              >
                <Volume2 size={14} aria-hidden="true" />
                {speakVoice ? 'Voice On' : 'Text Only'}
              </button>
              <button type="button" className="btn" onClick={() => void onTriggerEchoTest()}>
                Test Echo Suppress
              </button>
            </div>
          </div>

          <div className="bc-wrap" aria-label="Quick German backchannels">
            {backchannels.map((bc) => (
              <button
                key={bc.id}
                type="button"
                className="bc-chip"
                onClick={() => {
                  onBackchannel(bc.id);
                  if (speakVoice) onSpeak(formality === 'du' ? bc.de_du : bc.de_sie, 'de');
                }}
              >
                {formality === 'du' ? bc.de_du : bc.de_sie}
              </button>
            ))}
          </div>

          <div className="feed" aria-live="polite">
            {turns.length === 0 ? (
              <p className="muted">
                No turns recorded yet. Click &ldquo;Simulate Client Sprint Call&rdquo; or submit an utterance below.
              </p>
            ) : (
              turns.map((t, idx) => (
                <article
                  key={`${t.turn_id}-${idx}`}
                  className={`turn ${t.suppressed ? 'suppressed' : t.speaker}`}
                >
                  <div className="turn-top">
                    <span>
                      {t.speaker === 'client' ? 'CLIENT' : 'YOU'} · {t.source_lang.toUpperCase()} →{' '}
                      {t.target_lang.toUpperCase()} ({t.formality})
                    </span>
                    <span>
                      {t.suppressed
                        ? `SUPPRESSED (${t.suppression_reason})`
                        : `${t.latency_ms} ms · ${t.provider}`}
                    </span>
                  </div>
                  <div className="turn-src">{t.source_text}</div>
                  {!t.suppressed && <div className="turn-dst">{t.translated_text}</div>}
                  <div className="tag-row">
                    {!t.suppressed && (
                      <button
                        type="button"
                        className="bc-chip"
                        style={{ padding: '2px 8px', fontSize: '11px' }}
                        onClick={() => onSpeak(t.translated_text, t.target_lang, t.tts_wav_b64)}
                      >
                        Play Voice
                      </button>
                    )}
                    {t.is_mixed_denglisch && <span className="tag">Mixed Denglisch</span>}
                    {t.stage_latencies && (
                      <span className="tag">
                        {Object.entries(t.stage_latencies)
                          .map(([k, v]) => `${k.replace('_ms', '')}:${v}ms`)
                          .join(' · ')}
                      </span>
                    )}
                    {t.glossary_applied.map((g) => (
                      <span key={g.de} className="tag">
                        {g.de} → {g.en}
                      </span>
                    ))}
                  </div>
                </article>
              ))
            )}
          </div>

          <form
            className="form-bar"
            onSubmit={(e) => {
              e.preventDefault();
              const txt = inputText.trim();
              if (!txt) return;
              setInputText('');
              void onRunTurn(txt, speaker).then((t) => {
                if (!t.suppressed && speakVoice) onSpeak(t.translated_text, t.target_lang, t.tts_wav_b64);
              });
            }}
          >
            <select
              aria-label="Speaker role"
              value={speaker}
              onChange={(e) => setSpeaker(e.target.value as SpeakerRole)}
            >
              <option value="client">Client (auto DE/EN)</option>
              <option value="user">You (EN → DE)</option>
            </select>
            <button
              type="button"
              className={`btn ${liveVoiceActive ? 'btn-accent' : ''}`}
              onClick={() => void toggleLiveVoiceInput()}
            >
              <Mic size={14} aria-hidden="true" />
              {liveVoiceActive ? 'Stop & Translate' : 'Speak Mic (Live)'}
            </button>
            <input
              className="grow"
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Or type spoken phrase (e.g. Wann ist die Abnahme geplant?)"
            />
            <button type="submit" className="btn btn-teal">
              Translate Turn
            </button>
          </form>
          {(liveVoiceActive || liveVoiceStatus) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '6px' }}>
              <div className="meter-track" style={{ maxWidth: '180px' }}>
                <div className="meter-fill" style={{ width: `${liveVoiceLevel}%` }} />
              </div>
              <span className="muted">{liveVoiceStatus}</span>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Latency & Telemetry Analytics */}
      {tab === 'analytics' && (
        <div className="two-col">
          <section className="card">
            <h3 className="card-title">
              <BarChart3 size={16} aria-hidden="true" />
              Per-Turn Latency History (ms)
            </h3>
            {analytics.latency_history.length === 0 ? (
              <p className="muted">Run a simulated call or translate turns to inspect latency bars.</p>
            ) : (
              <svg
                viewBox="0 0 460 170"
                role="img"
                aria-label="Turn latency bar chart"
                style={{ width: '100%', height: '180px', background: 'var(--bg-2)', borderRadius: '12px', padding: '8px' }}
              >
                {analytics.latency_history.map((item, i) => {
                  const n = analytics.latency_history.length;
                  const barW = Math.max(10, Math.min(28, Math.floor(420 / n) - 4));
                  const gap = Math.floor(420 / Math.max(n, 1));
                  const h = Math.max(8, Math.round((item.latency_ms / maxLatency) * 125));
                  const x = 18 + i * gap;
                  const y = 140 - h;
                  const fill = item.direction.startsWith('DE') ? 'var(--teal)' : 'var(--accent)';
                  return (
                    <g key={`${item.turn_id}-${i}`}>
                      <rect x={x} y={y} width={barW} height={h} rx="4" style={{ fill }} opacity="0.9" />
                      <title>{`${item.turn_id}: ${item.latency_ms}ms (${item.direction})`}</title>
                    </g>
                  );
                })}
                <line x1="12" y1="142" x2="448" y2="142" style={{ stroke: 'var(--border)' }} strokeWidth="1" />
                <text x="16" y="160" style={{ fill: 'var(--muted)' }} fontSize="10">
                  Teal = DE→EN · Amber = EN→DE
                </text>
                <text x="360" y="160" style={{ fill: 'var(--muted)' }} fontSize="10">
                  peak {maxLatency} ms
                </text>
              </svg>
            )}
          </section>

          <section className="card">
            <h3 className="card-title">
              <Activity size={16} aria-hidden="true" />
              Top Corporate Terms &amp; Channel Split
            </h3>
            <div className="pill-row">
              <span className="pill teal">Client DE→EN: {analytics.de_to_en_count}</span>
              <span className="pill warn">Your EN→DE: {analytics.en_to_de_count}</span>
              <span className="pill ok">Backchannels: {analytics.backchannel_count}</span>
            </div>
            {analytics.top_terms.length === 0 ? (
              <p className="muted">No glossary matches triggered yet in this session.</p>
            ) : (
              <div className="glossary-list">
                {analytics.top_terms.map((t) => (
                  <div key={t.term} className="glossary-item">
                    <strong>{t.term}</strong>
                    <span className="tag">{t.count} {t.count === 1 ? 'hit' : 'hits'}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: Audio & Chrome Bridge */}
      {tab === 'routing' && (
        <div className="two-col">
          <section className="card">
            <h3 className="card-title">
              <Headphones size={16} aria-hidden="true" />
              MS Teams Desktop Virtual Cable &amp; Loopback Diagnostics
            </h3>
            <div className="pill-row">
              <span className={`pill ${devices.virtual_cable_detected ? 'ok' : 'warn'}`}>
                {devices.virtual_cable_detected
                  ? `Virtual Cable Ready: ${devices.virtual_cable_name}`
                  : 'Virtual Cable Not Detected (Browser WebRTC Ready)'}
              </span>
              <span className="pill teal">ASR: {asrBackend}</span>
              <span className="pill">TTS: {ttsBackend}</span>
            </div>
            {(onStartBridge || onStopBridge) && (
              <div className="pill-row">
                <button
                  type="button"
                  className="btn btn-teal"
                  disabled={!online || bridgeStatus?.running}
                  onClick={() => void onStartBridge?.()}
                >
                  Start Teams Audio Loop
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!online || !bridgeStatus?.running}
                  onClick={() => void onStopBridge?.()}
                >
                  Stop Loop
                </button>
                {bridgeStatus?.last_error && (
                  <span className="muted" style={{ color: 'var(--accent)' }}>
                    {bridgeStatus.last_error}
                  </span>
                )}
              </div>
            )}
            <ul className="muted" style={{ paddingLeft: '16px', display: 'grid', gap: '8px' }}>
              {devices.setup_steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '12px', display: 'grid', gap: '8px' }}>
              <div className="card-hdr">
                <span style={{ fontSize: '13px', fontWeight: 600 }}>Browser Microphone Level Test</span>
                <button type="button" className="btn" onClick={() => void toggleMicMeter()}>
                  <Mic size={14} aria-hidden="true" />
                  {micActive ? 'Stop Mic Test' : 'Test Mic Input'}
                </button>
              </div>
              <div className="meter-track">
                <div className="meter-fill" style={{ width: `${micLevel}%` }} />
              </div>
              {micError && <span className="muted" style={{ color: 'var(--rose)' }}>{micError}</span>}
            </div>
          </section>

          <section className="card">
            <div className="card-hdr">
              <h3 className="card-title">
                <ShieldCheck size={16} aria-hidden="true" />
                Chrome MV3 Extension (Google Meet &amp; MS Teams Web)
              </h3>
              <div className="pill-row">
                {online && (
                  <a
                    className="btn btn-accent"
                    href="/api/extension/download"
                    download="live-interpreter-chrome-extension.zip"
                  >
                    <Download size={14} aria-hidden="true" />
                    Download .zip
                  </a>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard?.writeText('C:\\Projects\\live-interpreter\\chrome-extension');
                    setCopiedExtPath(true);
                    window.setTimeout(() => setCopiedExtPath(false), 1800);
                  }}
                >
                  {copiedExtPath ? 'Path Copied' : 'Copy Unpacked Path'}
                </button>
              </div>
            </div>
            <div className="pill-row">
              <span className="pill ok">In-Call Floating HUD</span>
              <span className="pill teal">Live CC Observer (Meet &amp; Teams)</span>
              <span className="pill">WebRTC Virtual Mic + Side Panel</span>
            </div>
            <ol className="muted" style={{ paddingLeft: '16px', display: 'grid', gap: '8px' }}>
              <li>Open <code>chrome://extensions</code> in Chrome and enable <strong>Developer mode</strong> (top right).</li>
              <li>Click <strong>Load unpacked</strong> and select <code>chrome-extension/</code> (or unzip the downloaded bundle first).</li>
              <li>Join a call on <code>meet.google.com</code>, <code>teams.microsoft.com</code>, or <code>teams.live.com</code> — the floating Live Interpreter HUD appears automatically inside the meeting.</li>
              <li>Turn on <strong>Captions (CC)</strong> in Meet or Teams to translate client German live, and use <strong>Click to Speak EN→DE</strong> + <strong>WebRTC Mic: Live</strong> (or press <code>Alt+Shift+I</code> for the full Side Panel + Tab Capture).</li>
            </ol>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '12px', display: 'grid', gap: '8px' }}>
              <div className="card-hdr">
                <span style={{ fontSize: '13px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <ShieldCheck size={15} aria-hidden="true" />
                  Application Firewall &amp; DSGVO Guards
                </span>
                <span className={`pill ${firewall?.firewall_active ? 'ok' : 'teal'}`}>
                  {firewall?.firewall_active ? 'Firewall Active' : 'Browser Sandbox'}
                </span>
              </div>
              <div className="pill-row">
                <span className="pill ok">CSP &amp; X-Frame-Options: DENY</span>
                <span className="pill ok">WebSocket Origin Guard</span>
                <span className="pill ok">SSRF IP Blocklist</span>
                <span className="pill teal">Rate Limiter + 4MB Cap</span>
              </div>
              {firewall && (
                <p className="muted">
                  Blocked probes: {firewall.stats.blocked_requests} · Rate-limited: {firewall.stats.rate_limited} ·
                  Oversized rejected: {firewall.stats.oversized_blocked} · WS rejected: {firewall.stats.ws_rejected}
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: Corporate Glossary & Meeting Recap */}
      {tab === 'glossary' && (
        <div className="two-col">
          <section className="card">
            <h3 className="card-title">
              <BookOpen size={16} aria-hidden="true" />
              Corporate Denglisch Glossary ({filteredGlossary.length})
            </h3>
            <input
              type="text"
              value={glossarySearch}
              onChange={(e) => setGlossarySearch(e.target.value)}
              placeholder="Search German or English term…"
            />
            <form
              className="form-bar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newDe.trim() || !newEn.trim()) return;
                const de = newDe.trim();
                const en = newEn.trim();
                setNewDe('');
                setNewEn('');
                void onAddGlossary(de, en);
              }}
            >
              <input
                type="text"
                value={newDe}
                onChange={(e) => setNewDe(e.target.value)}
                placeholder="German (e.g. Kostenstelle)"
                style={{ width: '160px' }}
              />
              <input
                type="text"
                value={newEn}
                onChange={(e) => setNewEn(e.target.value)}
                placeholder="English (e.g. cost center)"
                className="grow"
              />
              <button type="submit" className="btn btn-teal">
                Save
              </button>
            </form>
            <div className="glossary-list">
              {filteredGlossary.map((g) => (
                <div key={g.de} className="glossary-item">
                  <span>
                    <strong>{g.de}</strong> → {g.en} <span className="muted">({g.category})</span>
                  </span>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '4px 8px' }}
                    aria-label={`Delete glossary term ${g.de}`}
                    onClick={() => void onDeleteGlossary(g.de)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-hdr">
              <h3 className="card-title">
                <FileText size={16} aria-hidden="true" />
                Bilingual Call Recap
              </h3>
              <div className="pill-row">
                <button type="button" className="btn" onClick={() => void onExportSummary()}>
                  Refresh Recap
                </button>
                <button type="button" className="btn btn-accent" onClick={downloadSummaryMd} disabled={!summaryMd}>
                  <Download size={14} aria-hidden="true" />
                  Download .md
                </button>
              </div>
            </div>
            {summaryMd ? (
              <pre className="summary-box">{summaryMd}</pre>
            ) : (
              <p className="muted">Click &ldquo;Refresh Recap&rdquo; after translating turns to generate bilingual Markdown notes.</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
