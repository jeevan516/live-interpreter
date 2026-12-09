import React, { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  FileText,
  Headphones,
  Languages,
  Mic,
  Play,
  ShieldCheck,
  Volume2,
} from 'lucide-react';
import {
  fetchBackchannels,
  fetchDevices,
  fetchGlossary,
  fetchHealth,
  fetchSummary,
  interpretText,
  sendBackchannel,
  upsertGlossary,
  type AudioDiagnostics,
  type BackchannelPhrase,
  type Formality,
  type GlossaryEntry,
  type InterpretationTurn,
  type SpeakerRole,
} from './api';

const DEMO_SCRIPT: { text: string; speaker: SpeakerRole }[] = [
  { text: 'Guten Morgen zusammen', speaker: 'client' },
  { text: 'Können wir das Ticket heute noch im Sprint deployen?', speaker: 'client' },
  { text: 'We need approval from the business department.', speaker: 'user' },
  { text: 'Wann ist die Abnahme geplant?', speaker: 'client' },
  { text: 'I will check this and get back to you.', speaker: 'user' },
];

export default function App() {
  const [online, setOnline] = useState(false);
  const [privacyMode, setPrivacyMode] = useState<'local-only' | 'eu-cloud'>('local-only');
  const [formality, setFormality] = useState<Formality>('sie');
  const [speakVoice, setSpeakVoice] = useState(true);
  const [speaker, setSpeaker] = useState<SpeakerRole>('client');
  const [inputText, setInputText] = useState('');
  const [turns, setTurns] = useState<InterpretationTurn[]>([]);
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);
  const [newDe, setNewDe] = useState('');
  const [newEn, setNewEn] = useState('');
  const [backchannels, setBackchannels] = useState<BackchannelPhrase[]>([]);
  const [devices, setDevices] = useState<AudioDiagnostics | null>(null);
  const [summaryMd, setSummaryMd] = useState<string>('');
  const [simulating, setSimulating] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const h = await fetchHealth();
        setOnline(h.status === 'ok');
        setPrivacyMode(h.privacy_mode);
        setFormality(h.default_formality);
        const [gl, bc, dev] = await Promise.all([fetchGlossary(), fetchBackchannels(), fetchDevices()]);
        setGlossary(gl);
        setBackchannels(bc);
        setDevices(dev);
      } catch {
        setOnline(false);
      }
    })();
  }, []);

  const speakUtterance = (text: string, lang: 'de' | 'en') => {
    if (!speakVoice || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'de' ? 'de-DE' : 'en-US';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  };

  const handleTurn = async (text: string, who: SpeakerRole) => {
    if (!text.trim()) return;
    const turn = await interpretText({ text: text.trim(), speaker: who, formality });
    if (!turn.suppressed) {
      setTurns((prev) => [...prev, turn]);
      speakUtterance(turn.translated_text, turn.target_lang);
    }
  };

  const handleBackchannel = async (phraseId: string) => {
    const turn = await sendBackchannel(phraseId, formality);
    setTurns((prev) => [...prev, turn]);
    speakUtterance(turn.translated_text, turn.target_lang);
  };

  const handleAddGlossary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDe.trim() || !newEn.trim()) return;
    await upsertGlossary(newDe.trim(), newEn.trim());
    setNewDe('');
    setNewEn('');
    setGlossary(await fetchGlossary());
  };

  const runDemoCall = async () => {
    setSimulating(true);
    try {
      for (const line of DEMO_SCRIPT) {
        const turn = await interpretText({ text: line.text, speaker: line.speaker, formality });
        setTurns((prev) => [...prev, turn]);
      }
      const sum = await fetchSummary();
      setSummaryMd(sum.markdown);
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Languages size={22} aria-hidden="true" />
          </div>
          <div>
            <h1>Live Interpreter HUD</h1>
            <p>Bidirectional DE ↔ EN voice &amp; subtitle bridge for MS Teams Desktop &amp; Chrome</p>
          </div>
        </div>

        <div className="pill-row">
          <span className={`pill ${online ? 'ok' : 'warn'}`}>
            <Activity size={13} aria-hidden="true" />
            {online ? 'Bridge Connected (127.0.0.1:8765)' : 'Bridge Offline'}
          </span>
          <span className="pill ok">
            <ShieldCheck size={13} aria-hidden="true" />
            DSGVO: {privacyMode}
          </span>
          <button type="button" className="btn btn-accent" onClick={runDemoCall} disabled={simulating}>
            <Play size={14} aria-hidden="true" />
            {simulating ? 'Simulating…' : 'Simulate Client Sprint Call'}
          </button>
        </div>
      </header>

      <div className="grid-main">
        {/* Left: Live Bidirectional Feed & Controls */}
        <section className="card" aria-label="Live call interpretation">
          <div className="card-hdr">
            <h2 className="card-title">
              <Mic size={17} aria-hidden="true" />
              Live Bilingual Call Stream
            </h2>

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
            </div>
          </div>

          {backchannels.length > 0 && (
            <div className="bc-wrap" aria-label="Quick German backchannels">
              {backchannels.map((bc) => (
                <button
                  key={bc.id}
                  type="button"
                  className="bc-chip"
                  onClick={() => void handleBackchannel(bc.id)}
                >
                  {formality === 'du' ? bc.de_du : bc.de_sie}
                </button>
              ))}
            </div>
          )}

          <div className="feed" aria-live="polite">
            {turns.length === 0 ? (
              <p className="muted">
                No turns yet. Click &ldquo;Simulate Client Sprint Call&rdquo; or enter German/English below.
              </p>
            ) : (
              turns.map((t, idx) => (
                <article key={`${t.turn_id}-${idx}`} className={`turn ${t.speaker}`}>
                  <div className="turn-top">
                    <span>
                      {t.speaker === 'client' ? 'CLIENT' : 'YOU'} · {t.source_lang.toUpperCase()} →{' '}
                      {t.target_lang.toUpperCase()} ({t.formality})
                    </span>
                    <span>
                      {t.latency_ms} ms · {t.provider}
                    </span>
                  </div>
                  <div className="turn-src">{t.source_text}</div>
                  <div className="turn-dst">{t.translated_text}</div>
                  {(t.is_mixed_denglisch || t.glossary_applied.length > 0) && (
                    <div className="tag-row">
                      {t.is_mixed_denglisch && <span className="tag">Denglisch detected</span>}
                      {t.glossary_applied.map((g) => (
                        <span key={g.de} className="tag">
                          {g.de} → {g.en}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              ))
            )}
          </div>

          <form
            className="form-bar"
            onSubmit={(e) => {
              e.preventDefault();
              const text = inputText;
              setInputText('');
              void handleTurn(text, speaker);
            }}
          >
            <select
              aria-label="Speaker role"
              value={speaker}
              onChange={(e) => setSpeaker(e.target.value as SpeakerRole)}
            >
              <option value="client">Client (auto DE/EN)</option>
              <option value="user">You (speak EN → DE)</option>
            </select>
            <input
              className="grow"
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Enter spoken phrase (e.g. Wann ist die Abnahme geplant?)"
            />
            <button type="submit" className="btn btn-teal">
              Translate
            </button>
          </form>
        </section>

        {/* Right: Teams Audio Routing, Glossary & Recap */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <section className="card">
            <h2 className="card-title">
              <Headphones size={17} aria-hidden="true" />
              MS Teams &amp; Chrome Routing
            </h2>
            {devices ? (
              <>
                <div className="pill-row">
                  <span className={`pill ${devices.virtual_cable_detected ? 'ok' : 'warn'}`}>
                    {devices.virtual_cable_detected
                      ? `Virtual Cable: ${devices.virtual_cable_name}`
                      : 'Virtual Cable Not Detected (Chrome WebRTC Ready)'}
                  </span>
                </div>
                <ul className="muted" style={{ paddingLeft: '16px', display: 'grid', gap: '6px' }}>
                  {devices.setup_steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted">Start the local Python server to inspect audio devices.</p>
            )}
          </section>

          <section className="card">
            <h2 className="card-title">
              <BookOpen size={17} aria-hidden="true" />
              Corporate Denglisch Glossary ({glossary.length})
            </h2>
            <form className="form-bar" onSubmit={handleAddGlossary}>
              <input
                type="text"
                value={newDe}
                onChange={(e) => setNewDe(e.target.value)}
                placeholder="German term"
                style={{ width: '130px' }}
              />
              <input
                type="text"
                value={newEn}
                onChange={(e) => setNewEn(e.target.value)}
                placeholder="English mapping"
                className="grow"
              />
              <button type="submit" className="btn">
                Add
              </button>
            </form>
            <div className="glossary-list">
              {glossary.slice(0, 8).map((g) => (
                <div key={g.de} className="glossary-item">
                  <span>
                    <strong>{g.de}</strong> → {g.en}
                  </span>
                  <span className="muted">{g.category}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-hdr">
              <h2 className="card-title">
                <FileText size={17} aria-hidden="true" />
                Meeting Recap
              </h2>
              <button
                type="button"
                className="btn"
                onClick={async () => setSummaryMd((await fetchSummary()).markdown)}
              >
                Export Markdown
              </button>
            </div>
            {summaryMd ? (
              <pre className="summary-box">{summaryMd}</pre>
            ) : (
              <p className="muted">Generate a clean bilingual transcript &amp; corporate terms recap after your call.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
