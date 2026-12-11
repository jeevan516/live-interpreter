import type {
  AudioDiagnostics,
  BackchannelPhrase,
  Formality,
  GlossaryEntry,
  GlossaryHit,
  InterpretationTurn,
  SessionAnalytics,
  SpeakerRole,
} from './api';

export const DEFAULT_LOCAL_GLOSSARY: GlossaryEntry[] = [
  { de: 'Abnahme', en: 'client sign-off', category: 'delivery', keep_exact: false },
  { de: 'Lastenheft', en: 'business requirements spec', category: 'requirements', keep_exact: false },
  { de: 'Pflichtenheft', en: 'functional specification', category: 'requirements', keep_exact: false },
  { de: 'Fachbereich', en: 'business department', category: 'org', keep_exact: false },
  { de: 'Rücksprache', en: 'alignment / consultation', category: 'workflow', keep_exact: false },
  { de: 'Freigabe', en: 'approval', category: 'governance', keep_exact: false },
  { de: 'Ticket', en: 'Ticket', category: 'denglisch', keep_exact: true },
  { de: 'Sprint', en: 'Sprint', category: 'denglisch', keep_exact: true },
  { de: 'Deployment', en: 'Deployment', category: 'denglisch', keep_exact: true },
  { de: 'Kubernetes', en: 'Kubernetes', category: 'denglisch', keep_exact: true },
];

export const DEFAULT_LOCAL_BACKCHANNELS: BackchannelPhrase[] = [
  {
    id: 'ack',
    label_en: 'Got it, understood.',
    de_sie: 'Alles klar, ich habe das verstanden.',
    de_du: 'Alles klar, hab ich verstanden.',
    intent: 'acknowledgement',
  },
  {
    id: 'moment',
    label_en: 'One moment please.',
    de_sie: 'Einen kurzen Moment bitte.',
    de_du: 'Kurzer Moment bitte.',
    intent: 'pause',
  },
  {
    id: 'repeat',
    label_en: 'Could you repeat that briefly?',
    de_sie: 'Könnten Sie den letzten Punkt bitte kurz wiederholen?',
    de_du: 'Kannst du den letzten Punkt bitte kurz wiederholen?',
    intent: 'clarification',
  },
  {
    id: 'followup',
    label_en: 'I have a quick follow-up question.',
    de_sie: 'Dazu habe ich eine kurze Rückfrage.',
    de_du: 'Dazu hab ich eine kurze Rückfrage.',
    intent: 'question',
  },
  {
    id: 'agree',
    label_en: 'Sounds good, I will take care of it.',
    de_sie: 'Das klingt gut, ich kümmere mich darum.',
    de_du: 'Klingt gut, ich kümmere mich drum.',
    intent: 'ownership',
  },
];

export const OFFLINE_DEVICES_FALLBACK: AudioDiagnostics = {
  os_name: 'Browser Standalone Demo',
  sounddevice_installed: false,
  virtual_cable_detected: false,
  virtual_cable_name: null,
  recommended_teams_mic: 'Install VB-Audio Virtual Cable (Windows) or BlackHole 2ch (macOS)',
  recommended_headphones: 'Wear headphones to isolate DE -> EN playback',
  setup_steps: [
    'Start Python bridge (`uv run python -m live_interpreter`) on 127.0.0.1:8765 for live audio routing.',
    'Chrome Extension WebRTC mic shim works on Google Meet and MS Teams Web with zero drivers.',
    'For MS Teams Desktop outbound EN->DE voice: route output through VB-Audio Virtual Cable.',
  ],
};

const PHRASE_MAP: { match: RegExp; src: 'de' | 'en'; sie: string; du: string; en?: string }[] = [
  {
    match: /können wir das ticket heute noch im sprint deployen/i,
    src: 'de',
    sie: 'Can we still deploy this ticket in today’s sprint?',
    du: 'Can we still deploy this ticket in today’s sprint?',
  },
  {
    match: /wir brauchen (?:noch )?die freigabe vom fachbereich/i,
    src: 'de',
    sie: 'We still need approval from the business department.',
    du: 'We still need approval from the business department.',
  },
  {
    match: /wann ist die abnahme geplant/i,
    src: 'de',
    sie: 'When is the client sign-off scheduled?',
    du: 'When is the client sign-off scheduled?',
  },
  {
    match: /guten morgen zusammen/i,
    src: 'de',
    sie: 'Good morning everyone.',
    du: 'Good morning everyone.',
  },
  {
    match: /could you please repeat that/i,
    src: 'en',
    sie: 'Könnten Sie das bitte kurz wiederholen?',
    du: 'Kannst du das bitte kurz wiederholen?',
  },
  {
    match: /i will check this and get back to you/i,
    src: 'en',
    sie: 'Ich prüfe das und melde mich bei Ihnen zurück.',
    du: 'Ich schau mir das an und geb dir Bescheid.',
  },
  {
    match: /we need approval from the business department/i,
    src: 'en',
    sie: 'Wir benötigen noch die Freigabe vom Fachbereich.',
    du: 'Wir brauchen noch die Freigabe vom Fachbereich.',
  },
  {
    match: /we are deploying the kubernetes release today/i,
    src: 'en',
    sie: 'Wir führen heute das Kubernetes-Release für Sie aus.',
    du: 'Wir deployen heute das Kubernetes-Release für euch.',
  },
];

export function simulateLocalInterpretation(params: {
  text: string;
  speaker: SpeakerRole;
  formality: Formality;
  glossary: GlossaryEntry[];
  seq: number;
}): InterpretationTurn {
  const clean = params.text.trim();
  const hasDeMarker = /[äöüß]|(?:wir|sie|wann|bitte|freigabe|abnahme|fachbereich|ticket|guten)/i.test(clean);
  const srcLang: 'de' | 'en' = hasDeMarker ? 'de' : 'en';
  const dstLang: 'de' | 'en' = srcLang === 'de' ? 'en' : 'de';
  const isDenglisch =
    srcLang === 'de' && /\b(ticket|sprint|deployen|kubernetes|release|cluster)\b/i.test(clean);

  const hits: GlossaryHit[] = params.glossary
    .filter((g) => {
      const needle = srcLang === 'de' ? g.de : g.en;
      return new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(clean);
    })
    .map((g) => ({ de: g.de, en: g.en, category: g.category }));

  const bankHit = PHRASE_MAP.find((p) => p.match.test(clean));
  let translated = '';
  if (bankHit) {
    translated = params.formality === 'du' ? bankHit.du : bankHit.sie;
  } else if (srcLang === 'de') {
    translated = hits.reduce(
      (acc, h) => acc.replace(new RegExp(`\\b${h.de}\\b`, 'gi'), h.en),
      clean,
    );
    if (translated === clean) translated = `[DE→EN] ${clean}`;
  } else {
    translated = hits.reduce(
      (acc, h) => acc.replace(new RegExp(`\\b${h.en}\\b`, 'gi'), h.de),
      clean,
    );
    if (translated === clean) {
      translated = `${params.formality === 'sie' ? '(Sie)' : '(Du)'} ${clean}`;
    }
  }

  return {
    turn_id: `local-${params.seq}`,
    speaker: params.speaker,
    source_lang: srcLang,
    target_lang: dstLang,
    source_text: clean,
    translated_text: translated,
    formality: params.formality,
    detection_confidence: 0.92,
    is_mixed_denglisch: isDenglisch,
    provider: 'browser-demo-engine',
    translation_quality: bankHit ? 'phrase' : 'rough',
    latency_ms: Number((14 + (params.seq % 7) * 2.1).toFixed(1)),
    glossary_applied: hits,
    suppressed: false,
    suppression_reason: null,
    tts_wav_b64: null,
  };
}

export function computeLocalAnalytics(turns: InterpretationTurn[], suppressedCount: number): SessionAnalytics {
  const active = turns.filter((t) => !t.suppressed);
  const deCount = active.filter((t) => t.source_lang === 'de').length;
  const bcCount = active.filter((t) => t.provider === 'backchannel-cache').length;
  const enCount = active.filter((t) => t.source_lang === 'en' && t.provider !== 'backchannel-cache').length;
  const denglischCount = active.filter((t) => t.is_mixed_denglisch).length;
  const latencies = [...active.map((t) => t.latency_ms)].sort((a, b) => a - b);
  const avg = latencies.length ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1)) : 0;
  const p95 = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(0.95 * latencies.length))] : 0;

  const termCounts = new Map<string, number>();
  for (const t of active) {
    for (const g of t.glossary_applied) {
      termCounts.set(g.de, (termCounts.get(g.de) ?? 0) + 1);
    }
  }
  const topTerms = Array.from(termCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([term, count]) => ({ term, count }));

  return {
    turn_count: active.length,
    de_to_en_count: deCount,
    en_to_de_count: enCount,
    backchannel_count: bcCount,
    denglisch_count: denglischCount,
    suppressed_count: suppressedCount,
    glossary_hit_count: Array.from(termCounts.values()).reduce((a, b) => a + b, 0),
    avg_latency_ms: avg,
    p95_latency_ms: p95,
    top_terms: topTerms,
    latency_history: active.slice(-24).map((t) => ({
      turn_id: t.turn_id,
      direction: `${t.source_lang.toUpperCase()}->${t.target_lang.toUpperCase()}`,
      latency_ms: t.latency_ms,
      glossary_hits: t.glossary_applied.length,
      is_mixed_denglisch: t.is_mixed_denglisch,
      provider: t.provider,
    })),
  };
}
