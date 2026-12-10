import React, { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Chrome,
  Cpu,
  Headphones,
  Layers,
  Mic,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { Formality, InterpretationTurn, SpeakerRole } from '../api';

interface ArchNode {
  id: string;
  lane: 'chrome' | 'teams';
  title: string;
  metric: string;
  module: string;
  detail: string;
  safety: string;
}

const ARCH_NODES: ArchNode[] = [
  {
    id: 'chrome-tab',
    lane: 'chrome',
    title: 'Chrome tabCapture + Offscreen VAD',
    metric: '150 ms meter · Headphones',
    module: 'chrome-extension/background.js + offscreen.js',
    detail:
      'Captures active Google Meet or MS Teams Web tab audio cleanly in MV3 offscreen document while passing clean audio to headphones.',
    safety: 'Scoped only to explicit meeting hosts + activeTab; zero <all_urls> broad host access.',
  },
  {
    id: 'chrome-webrtc',
    lane: 'chrome',
    title: 'WebRTC Virtual Mic Shim (EN → DE)',
    metric: 'Zero OS drivers needed',
    module: 'chrome-extension/content_webrtc_mic.js',
    detail:
      'Opt-in getUserMedia audio mixer ducks raw English mic input cleanly to 8% during German TTS playback inside Meet/Teams Web.',
    safety: 'Disabled by default until visitor toggles WebRTC Mic On inside Side Panel.',
  },
  {
    id: 'teams-loopback',
    lane: 'teams',
    title: 'MS Teams Desktop + Virtual Cable Bridge',
    metric: 'VB-Cable / BlackHole',
    module: 'src/live_interpreter/audio_devices.py',
    detail:
      'Detects virtual audio drivers (VB-Audio Virtual Cable on Windows, BlackHole on macOS) and headphone isolation setup via GET /api/devices.',
    safety: 'Gracefully degrades to browser demo + Chrome shim when corporate IT locks audio drivers.',
  },
  {
    id: 'core-engine',
    lane: 'teams',
    title: 'Denglisch LangID + Half-Duplex Echo Gate',
    metric: '450 ms cooldown · Sie/Du',
    module: 'src/live_interpreter/pipeline.py + glossary.py',
    detail:
      'Detects DE vs EN on mixed IT German ("das Ticket deployen"), maps corporate terminology (Abnahme, Fachbereich), and suppresses self-loops.',
    safety: 'Runs offline in DSGVO local-only mode on 127.0.0.1:8765 with HTTPS-only optional EU cloud.',
  },
];

const HERO_SAMPLES: { label: string; speaker: SpeakerRole; text: string }[] = [
  {
    label: 'Denglisch Sprint DE → EN',
    speaker: 'client',
    text: 'Können wir das Ticket heute noch im Sprint deployen?',
  },
  {
    label: 'Client Abnahme DE → EN',
    speaker: 'client',
    text: 'Wann ist die Abnahme geplant?',
  },
  {
    label: 'Reply EN → German',
    speaker: 'user',
    text: 'Could you please repeat that?',
  },
  {
    label: 'Department Approval EN → DE',
    speaker: 'user',
    text: 'We need approval from the business department.',
  },
];

interface LandingPageProps {
  formality: Formality;
  setFormality: (f: Formality) => void;
  onRunTurn: (text: string, speaker: SpeakerRole) => Promise<InterpretationTurn>;
  onOpenDashboard: () => void;
  onSpeak: (text: string, lang: 'de' | 'en') => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  formality,
  setFormality,
  onRunTurn,
  onOpenDashboard,
  onSpeak,
}) => {
  const [heroInput, setHeroInput] = useState(HERO_SAMPLES[0].text);
  const [heroSpeaker, setHeroSpeaker] = useState<SpeakerRole>('client');
  const [lastHeroTurn, setLastHeroTurn] = useState<InterpretationTurn | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>(ARCH_NODES[0].id);
  const [echoGateEnabled, setEchoGateEnabled] = useState(true);
  const [pttSimActive, setPttSimActive] = useState(false);

  const selectedNode = ARCH_NODES.find((n) => n.id === selectedNodeId) ?? ARCH_NODES[0];

  const triggerHeroTest = async (text: string, speaker: SpeakerRole) => {
    setHeroInput(text);
    setHeroSpeaker(speaker);
    const turn = await onRunTurn(text, speaker);
    setLastHeroTurn(turn);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Hero Split + Live Interactive Mini-Translator */}
      <section className="hero-grid" aria-label="Product overview and live hero sandbox">
        <div className="hero-copy">
          <div className="eyebrow">
            <Sparkles size={14} aria-hidden="true" />
            Built for International Engineers in German Enterprise Calls
          </div>
          <h2 className="hero-h2">
            Speak Naturally. <span>Client Hears Native German.</span> You Hear Instant English.
          </h2>
          <p className="hero-lead">
            A real-time bidirectional <strong>DE ↔ EN</strong> voice &amp; subtitle interpreter for{' '}
            <strong>Microsoft Teams Desktop</strong> and <strong>Chrome (Meet / Teams Web)</strong>. Handles
            mixed office Denglisch (<em>Abnahme, Fachbereich, Sprint deployen</em>), respects{' '}
            <strong>Sie / Du</strong> formality, and runs offline for strict German DSGVO privacy.
          </p>

          <div className="pill-row">
            <button type="button" className="btn btn-accent" onClick={onOpenDashboard}>
              Launch Operations Dashboard
              <ArrowRight size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void triggerHeroTest('Können wir das Ticket heute noch im Sprint deployen?', 'client')}
            >
              <Volume2 size={15} aria-hidden="true" />
              Test Live Denglisch Translation
            </button>
          </div>

          <div className="pill-row">
            <span className="pill ok">
              <ShieldCheck size={13} aria-hidden="true" /> DSGVO Local Mode (127.0.0.1)
            </span>
            <span className="pill teal">
              <Chrome size={13} aria-hidden="true" /> Chrome MV3 WebRTC Mic Shim
            </span>
            <span className="pill warn">
              <Headphones size={13} aria-hidden="true" /> Teams VB-Cable / Loopback Ready
            </span>
          </div>
        </div>

        {/* Hero Interactive Live Sandbox */}
        <div className="card" aria-label="Interactive hero translator">
          <div className="card-hdr">
            <h3 className="card-title">
              <Cpu size={16} aria-hidden="true" />
              Interactive Translation Pipeline Preview
            </h3>
            <div className="seg" role="group" aria-label="Register preview toggle">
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
          </div>

          <div className="bc-wrap">
            {HERO_SAMPLES.map((s) => (
              <button
                key={s.label}
                type="button"
                className="bc-chip"
                onClick={() => void triggerHeroTest(s.text, s.speaker)}
              >
                {s.label}
              </button>
            ))}
          </div>

          <form
            className="form-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void triggerHeroTest(heroInput, heroSpeaker);
            }}
          >
            <select
              aria-label="Hero test speaker"
              value={heroSpeaker}
              onChange={(e) => setHeroSpeaker(e.target.value as SpeakerRole)}
            >
              <option value="client">Client (DE/EN)</option>
              <option value="user">You (EN → DE)</option>
            </select>
            <input
              className="grow"
              type="text"
              value={heroInput}
              onChange={(e) => setHeroInput(e.target.value)}
              aria-label="Sample utterance"
            />
            <button type="submit" className="btn btn-teal">
              Run
            </button>
          </form>

          {/* Animated Stage Lights */}
          <div className="stage-strip">
            <div className={`stage-node ${lastHeroTurn ? 'lit' : ''}`}>
              <strong>1. Auto LangID</strong>
              <span>{lastHeroTurn ? `${lastHeroTurn.source_lang.toUpperCase()} (${Math.round(lastHeroTurn.detection_confidence * 100)}%)` : 'Waiting'}</span>
            </div>
            <div className={`stage-node ${lastHeroTurn ? 'lit' : ''}`}>
              <strong>2. Echo Gate</strong>
              <span>{lastHeroTurn?.suppressed ? 'Suppressed' : 'Clear / Half-Duplex'}</span>
            </div>
            <div className={`stage-node ${lastHeroTurn ? 'lit' : ''}`}>
              <strong>3. Glossary</strong>
              <span>{lastHeroTurn ? `${lastHeroTurn.glossary_applied.length} terms matched` : 'Denglisch ready'}</span>
            </div>
            <div className={`stage-node ${lastHeroTurn ? 'lit' : ''}`}>
              <strong>4. Voice Out</strong>
              <span>{lastHeroTurn ? `${lastHeroTurn.latency_ms} ms` : 'Headphone / Virtual Mic'}</span>
            </div>
          </div>

          {lastHeroTurn ? (
            <div className={`turn ${lastHeroTurn.speaker}`}>
              <div className="turn-top">
                <span>
                  {lastHeroTurn.source_lang.toUpperCase()} → {lastHeroTurn.target_lang.toUpperCase()} ({lastHeroTurn.formality})
                </span>
                <span>{lastHeroTurn.provider}</span>
              </div>
              <div className="turn-src">{lastHeroTurn.source_text}</div>
              <div className="turn-dst">{lastHeroTurn.translated_text}</div>
              <div className="pill-row" style={{ marginTop: '4px' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onSpeak(lastHeroTurn.translated_text, lastHeroTurn.target_lang)}
                >
                  <Volume2 size={14} aria-hidden="true" />
                  Speak Output
                </button>
                {lastHeroTurn.is_mixed_denglisch && <span className="tag">Mixed Denglisch</span>}
                {lastHeroTurn.glossary_applied.map((g) => (
                  <span key={g.de} className="tag">
                    {g.de} → {g.en}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <p className="muted">
              Click any preset chip above to watch language detection, corporate glossary matching, and{' '}
              <code>Sie / Du</code> output live.
            </p>
          )}
        </div>
      </section>

      {/* Interactive Signal Architecture Explorer */}
      <section className="card" aria-label="Dual platform architecture explorer">
        <div className="card-hdr">
          <h3 className="card-title">
            <Layers size={17} aria-hidden="true" />
            Interactive Dual-Platform Signal Architecture (Click Any Stage to Inspect)
          </h3>
          <span className="pill teal">Chrome MV3 + MS Teams Desktop</span>
        </div>

        <div className="arch-grid">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {ARCH_NODES.map((node) => {
              const selected = node.id === selectedNode.id;
              return (
                <button
                  key={node.id}
                  type="button"
                  className={`node-btn ${selected ? 'selected' : ''}`}
                  onClick={() => setSelectedNodeId(node.id)}
                  aria-pressed={selected}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '13px' }}>{node.title}</div>
                    <div className="node-sub">{node.module}</div>
                  </div>
                  <span className="pill">{node.metric}</span>
                </button>
              );
            })}
          </div>

          <div
            className="turn"
            style={{ justifyContent: 'space-between', padding: '18px', minHeight: '220px' }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <span className="eyebrow">
                <Activity size={13} aria-hidden="true" />
                {selectedNode.lane === 'chrome' ? 'Browser WebRTC & MV3 Lane' : 'Desktop Bridge & Core Lane'}
              </span>
              <h4 style={{ fontSize: '17px', fontWeight: 700 }}>{selectedNode.title}</h4>
              <p style={{ fontSize: '13px', color: 'var(--muted)' }}>{selectedNode.detail}</p>
            </div>
            <div
              style={{
                borderTop: '1px solid var(--border)',
                paddingTop: '12px',
                fontSize: '12px',
                color: 'var(--teal)',
              }}
            >
              <strong>Enterprise Guardrail:</strong> {selectedNode.safety}
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Register Comparison + Half-Duplex Echo Loop Simulator */}
      <div className="two-col">
        <section className="card">
          <h3 className="card-title">
            <Sparkles size={16} aria-hidden="true" />
            Why Corporate Register (Sie vs Du) Matters
          </h3>
          <p className="muted">
            Speaking informal <em>Du</em> to an external German procurement lead is a social faux pas;
            speaking stiff <em>Sie</em> to your daily agile squad sounds robotic. Switch register cleanly per
            call:
          </p>
          <div className="turn client">
            <div className="turn-top">
              <span>ENGLISH INPUT</span>
              <span>I will check this and get back to you.</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '6px' }}>
              <div className="stage-node lit">
                <strong>Client Call (Sie)</strong>
                <div style={{ marginTop: '4px', fontSize: '13px' }}>
                  Ich prüfe das und melde mich bei Ihnen zurück.
                </div>
              </div>
              <div className="stage-node">
                <strong>Internal Squad (Du)</strong>
                <div style={{ marginTop: '4px', fontSize: '13px' }}>
                  Ich schau mir das an und geb dir Bescheid.
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="card" aria-label="Half-duplex echo gate simulator">
          <div className="card-hdr">
            <h3 className="card-title">
              {echoGateEnabled ? <ShieldCheck size={16} aria-hidden="true" /> : <ShieldAlert size={16} aria-hidden="true" />}
              Half-Duplex Echo Loop Simulator
            </h3>
            <button
              type="button"
              className={`btn ${echoGateEnabled ? 'btn-teal' : 'btn-danger'}`}
              onClick={() => setEchoGateEnabled((v) => !v)}
            >
              {echoGateEnabled ? 'Echo Gate: Armed' : 'Echo Gate: Disabled'}
            </button>
          </div>
          <p className="muted">
            Hold Push-to-Talk below to see how the interpreter prevents your outbound German voice from
            looping back into the German→English channel:
          </p>
          <div className="pill-row">
            <button
              type="button"
              className={`btn ${pttSimActive ? 'btn-accent' : ''}`}
              onMouseDown={() => setPttSimActive(true)}
              onMouseUp={() => setPttSimActive(false)}
              onMouseLeave={() => setPttSimActive(false)}
              onClick={() => setPttSimActive((v) => !v)}
            >
              <Mic size={14} aria-hidden="true" />
              {pttSimActive ? 'Speaking English (PTT Held)…' : 'Toggle / Hold Simulated PTT'}
            </button>
            <span className={`pill ${echoGateEnabled && pttSimActive ? 'ok' : echoGateEnabled ? 'teal' : 'warn'}`}>
              <Radio size={13} aria-hidden="true" />
              {!echoGateEnabled
                ? 'WARNING: Loopback risk active'
                : pttSimActive
                  ? 'Client ASR muted (ptt_active)'
                  : 'Headphone isolation + 450 ms cooldown ready'}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
