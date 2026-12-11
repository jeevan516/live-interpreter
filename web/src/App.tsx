import { useCallback, useEffect, useState } from 'react';
import { Activity, BarChart3, Home, Languages, LayoutGrid, Mic, ShieldCheck, Users } from 'lucide-react';
import {
  deleteGlossary,
  fetchAnalytics,
  fetchBackchannels,
  fetchBridgeStatus,
  fetchDevices,
  fetchGlossary,
  fetchHealth,
  fetchSummary,
  interpretText,
  resetBackendSession,
  sendBackchannel,
  setPrivacySetting,
  startDesktopBridge,
  stopDesktopBridge,
  upsertGlossary,
  type AudioDiagnostics,
  type BackchannelPhrase,
  type DesktopBridgeStatus,
  type Formality,
  type GlossaryEntry,
  type InterpretationTurn,
  type PrivacyMode,
  type SessionAnalytics,
  type SpeakerRole,
} from './api';
import { DashboardView } from './components/DashboardView';
import { HomePage } from './components/HomePage';
import { MeetingTestPage } from './components/MeetingTestPage';
import { LandingPage } from './components/LandingPage';
import { LiveTestPage } from './components/LiveTestPage';
import { ThemeToggle, useTheme } from './components/ui';
import {
  computeLocalAnalytics,
  DEFAULT_LOCAL_BACKCHANNELS,
  DEFAULT_LOCAL_GLOSSARY,
  OFFLINE_DEVICES_FALLBACK,
  simulateLocalInterpretation,
} from './localFallback';

type ViewMode = 'home' | 'live' | 'meeting' | 'landing' | 'dashboard';

const VIEW_HASH: Record<ViewMode, string> = { home: '', live: '#live', meeting: '#meeting', landing: '#how', dashboard: '#dashboard' };

function viewFromHash(): ViewMode {
  const h = typeof window === 'undefined' ? '' : window.location.hash;
  if (h === '#live') return 'live';
  if (h === '#meeting') return 'meeting';
  if (h === '#how') return 'landing';
  if (h === '#dashboard') return 'dashboard';
  return 'home';
}

const HOSTED = typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');

const DEMO_SCRIPT: { text: string; speaker: SpeakerRole }[] = [
  { text: 'Guten Morgen zusammen', speaker: 'client' },
  { text: 'Können wir das Ticket heute noch im Sprint deployen?', speaker: 'client' },
  { text: 'We need approval from the business department.', speaker: 'user' },
  { text: 'Wann ist die Abnahme geplant?', speaker: 'client' },
  { text: 'I will check this and get back to you.', speaker: 'user' },
];

export default function App() {
  const [view, setViewState] = useState<ViewMode>(viewFromHash);
  const [theme, toggleTheme] = useTheme();
  const setView = (v: ViewMode) => {
    setViewState(v);
    const hash = VIEW_HASH[v];
    if (typeof window !== 'undefined' && window.location.hash !== hash) {
      window.history.replaceState(null, '', hash || window.location.pathname + window.location.search);
    }
    window.scrollTo?.({ top: 0 });
  };
  const [online, setOnline] = useState(false);
  const [privacyMode, setPrivacyMode] = useState<PrivacyMode>('local-only');
  const [formality, setFormality] = useState<Formality>('sie');
  const [turns, setTurns] = useState<InterpretationTurn[]>([]);
  const [suppressedLocal, setSuppressedLocal] = useState(0);
  const [backendAnalytics, setBackendAnalytics] = useState<SessionAnalytics | null>(null);
  const [glossary, setGlossary] = useState<GlossaryEntry[]>(DEFAULT_LOCAL_GLOSSARY);
  const [backchannels, setBackchannels] = useState<BackchannelPhrase[]>(DEFAULT_LOCAL_BACKCHANNELS);
  const [devices, setDevices] = useState<AudioDiagnostics>(OFFLINE_DEVICES_FALLBACK);
  const [bridgeStatus, setBridgeStatus] = useState<DesktopBridgeStatus | null>(null);
  const [asrBackend, setAsrBackend] = useState('local-vad-fallback');
  const [ttsBackend, setTtsBackend] = useState('wav-cue+browser-neural');
  const [mtBackend, setMtBackend] = useState('rules');
  const [summaryMd, setSummaryMd] = useState('');
  const [simulating, setSimulating] = useState(false);

  const refreshAnalytics = async () => {
    if (!online) return;
    try {
      setBackendAnalytics(await fetchAnalytics());
    } catch {
      // Keep local metrics synced on network hiccup
    }
  };

  const connect = useCallback(async () => {
    // Skip local FastAPI probes when hosted as a static GitHub Pages demo
    if (HOSTED) return;
    try {
      const h = await fetchHealth();
      setOnline(h.status === 'ok');
      setPrivacyMode(h.privacy_mode);
      setFormality(h.default_formality);
      if (h.asr_backend) setAsrBackend(h.asr_backend);
      if (h.tts_backend) setTtsBackend(h.tts_backend);
      if (h.mt_backend) setMtBackend(h.mt_backend);
      const [gl, bc, dev, an] = await Promise.all([
        fetchGlossary(),
        fetchBackchannels(),
        fetchDevices(),
        fetchAnalytics(),
      ]);
      setGlossary(gl);
      setBackchannels(bc);
      setDevices(dev);
      setBackendAnalytics(an);
      fetchBridgeStatus().then(setBridgeStatus).catch(() => {});
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    void connect();
  }, [connect]);

  useEffect(() => {
    const onHash = () => setViewState(viewFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const speakUtterance = (text: string, lang: 'de' | 'en', wavB64?: string | null) => {
    if (typeof window === 'undefined') return;
    if (wavB64) {
      try {
        const audio = new Audio(`data:audio/wav;base64,${wavB64}`);
        audio.play().catch(() => {
          if ('speechSynthesis' in window) {
            const u = new SpeechSynthesisUtterance(text);
            u.lang = lang === 'de' ? 'de-DE' : 'en-US';
            u.rate = 1.04;
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(u);
          }
        });
        return;
      } catch {
        // Fall through to browser speechSynthesis
      }
    }
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'de' ? 'de-DE' : 'en-US';
    u.rate = 1.04;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  };

  const runTurn = async (text: string, speaker: SpeakerRole, echoFlagged = false): Promise<InterpretationTurn> => {
    let turn: InterpretationTurn;
    if (online) {
      try {
        turn = await interpretText({ text, speaker, formality, is_echo_flagged: echoFlagged });
        await refreshAnalytics();
      } catch {
        turn = simulateLocalInterpretation({ text, speaker, formality, glossary, seq: turns.length + 1 });
      }
    } else if (echoFlagged) {
      turn = {
        turn_id: `echo-${turns.length + 1}`,
        speaker,
        source_lang: 'de',
        target_lang: 'en',
        source_text: text,
        translated_text: '',
        formality,
        detection_confidence: 0,
        is_mixed_denglisch: false,
        provider: 'echo-gate',
        latency_ms: 0.4,
        glossary_applied: [],
        suppressed: true,
        suppression_reason: 'flagged_echo',
        tts_wav_b64: null,
      };
      setSuppressedLocal((c) => c + 1);
    } else {
      turn = simulateLocalInterpretation({ text, speaker, formality, glossary, seq: turns.length + 1 });
    }
    setTurns((prev) => [...prev, turn]);
    return turn;
  };

  const handleBackchannel = async (phraseId: string) => {
    const phrase = backchannels.find((b) => b.id === phraseId);
    if (!phrase) return;
    if (online) {
      try {
        const turn = await sendBackchannel(phraseId, formality);
        setTurns((prev) => [...prev, turn]);
        await refreshAnalytics();
        return;
      } catch {
        // Fallback to local turn below
      }
    }
    const localTurn: InterpretationTurn = {
      turn_id: `bc-${turns.length + 1}`,
      speaker: 'user',
      source_lang: 'en',
      target_lang: 'de',
      source_text: phrase.label_en,
      translated_text: formality === 'du' ? phrase.de_du : phrase.de_sie,
      formality,
      detection_confidence: 1,
      is_mixed_denglisch: false,
      provider: 'backchannel-cache',
      latency_ms: 0.5,
      glossary_applied: [],
      suppressed: false,
      suppression_reason: null,
      tts_wav_b64: null,
    };
    setTurns((prev) => [...prev, localTurn]);
  };

  const handleSimulateCall = async () => {
    setSimulating(true);
    try {
      for (const line of DEMO_SCRIPT) {
        await runTurn(line.text, line.speaker);
      }
      await handleExportSummary();
    } finally {
      setSimulating(false);
    }
  };

  const handleExportSummary = async () => {
    if (online) {
      try {
        const s = await fetchSummary();
        setSummaryMd(s.markdown);
        return;
      } catch {
        // Fall through to local summary
      }
    }
    const active = turns.filter((t) => !t.suppressed);
    const lines = [
      '# Live Interpreter Meeting Recap (DE <-> EN)',
      `- Turns processed: ${active.length}`,
      '',
      ...active.map(
        (t) =>
          `- **${t.speaker === 'client' ? 'Client' : 'You'} [${t.source_lang.toUpperCase()}->${t.target_lang.toUpperCase()}]**: ${t.source_text} -> _${t.translated_text}_`,
      ),
    ];
    setSummaryMd(lines.join('\n'));
  };

  const handleAddGlossary = async (de: string, en: string) => {
    if (online) {
      await upsertGlossary(de, en);
      setGlossary(await fetchGlossary());
    } else {
      setGlossary((prev) => [...prev.filter((x) => x.de.toLowerCase() !== de.toLowerCase()), { de, en, category: 'custom', keep_exact: false }]);
    }
  };

  const handleDeleteGlossary = async (de: string) => {
    if (online) {
      await deleteGlossary(de);
      setGlossary(await fetchGlossary());
    } else {
      setGlossary((prev) => prev.filter((x) => x.de.toLowerCase() !== de.toLowerCase()));
    }
  };

  const handleTogglePrivacy = async (mode: PrivacyMode) => {
    setPrivacyMode(mode);
    if (online) {
      try {
        setPrivacyMode(await setPrivacySetting(mode));
      } catch {
        // Ignore if disconnected
      }
    }
  };

  const handleReset = async () => {
    setTurns([]);
    setSummaryMd('');
    setSuppressedLocal(0);
    if (online) {
      await resetBackendSession();
      await refreshAnalytics();
    }
  };

  const effectiveAnalytics = backendAnalytics && online ? backendAnalytics : computeLocalAnalytics(turns, suppressedLocal);

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <button type="button" className="brand brand-btn" onClick={() => setView('home')} aria-label="Live Interpreter, go to start page">
          <div className="brand-icon">
            <Languages size={21} aria-hidden="true" />
          </div>
          <div>
            <span className="brand-name">Live Interpreter</span>
            <span className="brand-sub">German ↔ English, live</span>
          </div>
        </button>

        <nav className="nav-tabs" aria-label="Main sections">
          <button type="button" className={`nav-tab ${view === 'home' ? 'active' : ''}`} aria-current={view === 'home' ? 'page' : undefined} onClick={() => setView('home')}>
            <Home size={14} aria-hidden="true" />
            Start
          </button>
          <button type="button" className={`nav-tab ${view === 'meeting' ? 'active' : ''}`} aria-current={view === 'meeting' ? 'page' : undefined} onClick={() => setView('meeting')}>
            <Users size={14} aria-hidden="true" />
            Test in a meeting
          </button>
          <button type="button" className={`nav-tab ${view === 'landing' ? 'active' : ''}`} aria-current={view === 'landing' ? 'page' : undefined} onClick={() => setView('landing')}>
            <LayoutGrid size={14} aria-hidden="true" />
            How it works
          </button>
          <button type="button" className={`nav-tab ${view === 'dashboard' ? 'active' : ''}`} aria-current={view === 'dashboard' ? 'page' : undefined} onClick={() => setView('dashboard')}>
            <BarChart3 size={14} aria-hidden="true" />
            Dashboard
          </button>
        </nav>

        <div className="pill-row">
          <span className={`pill ${online ? 'ok' : 'teal'}`} title={online ? 'The interpreter server on this computer is running.' : 'No server found. Pages show a small browser demo.'}>
            <Activity size={13} aria-hidden="true" />
            {online ? `Server connected (${window.location.host || '127.0.0.1:8765'})` : 'Browser demo only'}
          </span>
          <span className="pill ok hide-sm">
            <ShieldCheck size={13} aria-hidden="true" />
            {privacyMode === 'local-only' ? 'Private mode' : 'EU cloud mode'}
          </span>
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
          <button type="button" className="btn btn-accent btn-cta" onClick={() => setView('live')} aria-current={view === 'live' ? 'page' : undefined}>
            <Mic size={15} aria-hidden="true" />
            Try it live
          </button>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        <h1 className="sr-only">Live Interpreter</h1>
        {view === 'home' ? (
          <HomePage
            online={online}
            hosted={HOSTED}
            asrBackend={asrBackend}
            ttsBackend={ttsBackend}
            onTryLive={() => setView('live')}
            onMeetingTest={() => setView('meeting')}
            onOpenDashboard={() => setView('dashboard')}
          />
        ) : view === 'meeting' ? (
          <MeetingTestPage
            online={online}
            hosted={HOSTED}
            asrBackend={asrBackend}
            mtBackend={mtBackend}
            devices={devices}
            bridgeStatus={bridgeStatus}
            onDevices={setDevices}
            onBridge={setBridgeStatus}
            onTryLive={() => setView('live')}
          />
        ) : view === 'live' ? (
          <LiveTestPage
            online={online}
            hosted={HOSTED}
            privacyMode={privacyMode}
            asrBackend={asrBackend}
            ttsBackend={ttsBackend}
            mtBackend={mtBackend}
            onMeetingTest={() => setView('meeting')}
            formality={formality}
            setFormality={setFormality}
            glossary={glossary}
            onRecheck={() => void connect()}
            onGlossaryChanged={() => void fetchGlossary().then(setGlossary).catch(() => {})}
          />
        ) : view === 'landing' ? (
          <LandingPage
            formality={formality}
            setFormality={setFormality}
            onRunTurn={(text, spk) => runTurn(text, spk)}
            onOpenDashboard={() => setView('dashboard')}
            onSpeak={speakUtterance}
          />
        ) : (
          <DashboardView
            online={online}
            privacyMode={privacyMode}
            onTogglePrivacy={handleTogglePrivacy}
            formality={formality}
            setFormality={setFormality}
            turns={turns}
            analytics={effectiveAnalytics}
            glossary={glossary}
            backchannels={backchannels}
            devices={devices}
            bridgeStatus={bridgeStatus}
            asrBackend={asrBackend}
            ttsBackend={ttsBackend}
            summaryMd={summaryMd}
            simulating={simulating}
            onSimulateCall={handleSimulateCall}
            onRunTurn={(text, spk) => runTurn(text, spk)}
            onIncomingTurn={(t) => {
              setTurns((prev) => [...prev, t]);
              void refreshAnalytics();
            }}
            onTriggerEchoTest={async () => {
              await runTurn('Echo self-feedback frame', 'client', true);
            }}
            onStartBridge={async () => setBridgeStatus(await startDesktopBridge())}
            onStopBridge={async () => setBridgeStatus(await stopDesktopBridge())}
            onBackchannel={handleBackchannel}
            onAddGlossary={handleAddGlossary}
            onDeleteGlossary={handleDeleteGlossary}
            onExportSummary={handleExportSummary}
            onResetSession={handleReset}
            onSpeak={speakUtterance}
          />
        )}
      </main>
    </div>
  );
}
