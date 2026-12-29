export type Formality = 'sie' | 'du';
export type SpeakerRole = 'client' | 'user';
export type LangCode = 'de' | 'en';
export type PrivacyMode = 'local-only' | 'eu-cloud';

export interface GlossaryHit {
  de: string;
  en: string;
  category: string;
}

export interface InterpretationTurn {
  turn_id: string;
  speaker: SpeakerRole;
  source_lang: LangCode;
  target_lang: LangCode;
  source_text: string;
  translated_text: string;
  formality: Formality;
  detection_confidence: number;
  is_mixed_denglisch: boolean;
  provider: string;
  latency_ms: number;
  glossary_applied: GlossaryHit[];
  suppressed: boolean;
  suppression_reason: string | null;
  tts_wav_b64: string | null;
  stage_latencies?: Record<string, number> | null;
  tts_provider?: string | null;
  translation_quality?: 'phrase' | 'good' | 'rough' | 'correction' | null;
}

export interface DesktopBridgeStatus {
  running: boolean;
  sounddevice_installed: boolean;
  virtual_cable_detected: boolean;
  input_device: string | null;
  output_device: string | null;
  captured_segments: number;
  last_error: string | null;
}

export interface GlossaryEntry {
  de: string;
  en: string;
  category: string;
  keep_exact: boolean;
}

export interface BackchannelPhrase {
  id: string;
  label_en: string;
  de_sie: string;
  de_du: string;
  intent: string;
}

export interface AudioDiagnostics {
  os_name: string;
  sounddevice_installed: boolean;
  virtual_cable_detected: boolean;
  virtual_cable_name: string | null;
  recommended_teams_mic: string | null;
  recommended_headphones: string | null;
  setup_steps: string[];
}

export interface SessionAnalytics {
  turn_count: number;
  de_to_en_count: number;
  en_to_de_count: number;
  backchannel_count: number;
  denglisch_count: number;
  suppressed_count: number;
  glossary_hit_count: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  top_terms: { term: string; count: number }[];
  latency_history: {
    turn_id: string;
    direction: string;
    latency_ms: number;
    glossary_hits: number;
    is_mixed_denglisch: boolean;
    provider: string;
  }[];
}

export async function fetchHealth() {
  const res = await fetch('/health');
  if (!res.ok) throw new Error('Bridge offline');
  return res.json() as Promise<{
    status: string;
    privacy_mode: PrivacyMode;
    default_formality: Formality;
    glossary_count: number;
    asr_backend?: string;
    tts_backend?: string;
    mt_backend?: string;
  }>;
}

export async function fetchBridgeStatus(): Promise<DesktopBridgeStatus> {
  const res = await fetch('/api/bridge/status');
  if (!res.ok) throw new Error('Bridge status failed');
  return res.json();
}

export async function startDesktopBridge(): Promise<DesktopBridgeStatus> {
  const res = await fetch('/api/bridge/start', { method: 'POST' });
  if (!res.ok) throw new Error('Bridge start failed');
  return res.json();
}

export async function stopDesktopBridge(): Promise<DesktopBridgeStatus> {
  const res = await fetch('/api/bridge/stop', { method: 'POST' });
  if (!res.ok) throw new Error('Bridge stop failed');
  return res.json();
}

export async function fetchDevices(): Promise<AudioDiagnostics> {
  const res = await fetch('/api/devices');
  if (!res.ok) throw new Error('Failed to load audio devices');
  return res.json();
}

export async function fetchGlossary(): Promise<GlossaryEntry[]> {
  const res = await fetch('/api/glossary');
  if (!res.ok) throw new Error('Failed to load glossary');
  const data = await res.json();
  return data.entries;
}

export async function fetchBackchannels(): Promise<BackchannelPhrase[]> {
  const res = await fetch('/api/backchannels');
  if (!res.ok) throw new Error('Failed to load backchannels');
  const data = await res.json();
  return data.phrases;
}

export async function fetchAnalytics(): Promise<SessionAnalytics> {
  const res = await fetch('/api/analytics');
  if (!res.ok) throw new Error('Failed to fetch analytics');
  return res.json();
}

export async function interpretText(params: {
  text: string;
  speaker: SpeakerRole;
  formality: Formality;
  is_echo_flagged?: boolean;
}): Promise<InterpretationTurn> {
  const res = await fetch('/api/interpret/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, include_audio_cue: true }),
  });
  if (!res.ok) throw new Error('Interpretation failed');
  return res.json();
}

export async function sendBackchannel(phrase_id: string, formality: Formality): Promise<InterpretationTurn> {
  const res = await fetch('/api/backchannel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phrase_id, formality }),
  });
  if (!res.ok) throw new Error('Backchannel failed');
  return res.json();
}

export async function upsertGlossary(de: string, en: string): Promise<GlossaryEntry> {
  const res = await fetch('/api/glossary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ de, en, category: 'custom' }),
  });
  if (!res.ok) throw new Error('Glossary save failed');
  const data = await res.json();
  return data.entry;
}

export async function deleteGlossary(term: string): Promise<void> {
  const res = await fetch(`/api/glossary/${encodeURIComponent(term)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Glossary delete failed');
}

export async function setPrivacySetting(privacy_mode: PrivacyMode): Promise<PrivacyMode> {
  const res = await fetch('/api/settings/privacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ privacy_mode }),
  });
  if (!res.ok) throw new Error('Privacy switch failed');
  const data = await res.json();
  return data.privacy_mode;
}

export async function fetchSummary(): Promise<{ markdown: string }> {
  const res = await fetch('/api/meeting/summary', { method: 'POST' });
  if (!res.ok) throw new Error('Summary failed');
  return res.json();
}

export async function resetBackendSession(): Promise<void> {
  await fetch('/api/session/reset', { method: 'POST' });
}

export interface SecurityStatus {
  firewall_active: boolean;
  privacy_mode: PrivacyMode;
  csp_enabled: boolean;
  ws_origin_guard: boolean;
  ssrf_guard: boolean;
  stats: {
    blocked_requests: number;
    rate_limited: number;
    oversized_blocked: number;
    ws_rejected: number;
    ssrf_blocked: number;
  };
}

export async function fetchSecurityStatus(): Promise<SecurityStatus> {
  const res = await fetch('/api/security/status');
  if (!res.ok) throw new Error('Security status unavailable');
  return res.json();
}

export type FeedbackRating = 'up' | 'down';
export type InputMode = 'text' | 'sample' | 'mic';

export interface FeedbackEntry {
  id: string;
  rating: FeedbackRating;
  source_text: string;
  translated_text: string;
  source_lang: LangCode;
  target_lang: LangCode;
  correction: string;
  note: string;
  provider: string;
  latency_ms: number;
  stage_latencies: Record<string, number> | null;
  input_mode: InputMode;
  glossary_added: boolean;
  created_epoch: number;
}

export type FeedbackInput = Omit<FeedbackEntry, 'id' | 'glossary_added' | 'created_epoch'>;

export async function interpretTextLive(params: {
  text: string;
  formality: Formality;
  explicit_source_lang?: LangCode | null;
}): Promise<InterpretationTurn> {
  const res = await fetch('/api/interpret/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // speaker "user" so the echo gate (which only guards the client channel) never swallows a test sentence
    body: JSON.stringify({ ...params, speaker: 'user', include_audio_cue: false }),
  });
  if (!res.ok) throw new Error('Interpretation failed');
  return res.json();
}

export async function synthesizeSpeech(
  text: string,
  lang: LangCode,
): Promise<{ audio_b64: string; tts_provider: string; tts_ms: number }> {
  const res = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, lang }),
  });
  if (!res.ok) throw new Error('Voice failed');
  return res.json();
}

export async function interpretAudioLive(params: {
  audio_b64: string;
  sample_rate: number;
  formality: Formality;
  explicit_source_lang?: LangCode | null;
}): Promise<InterpretationTurn> {
  const res = await fetch('/api/interpret/audio', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, encoding: 'pcm_s16le', speaker: 'user' }),
  });
  if (!res.ok) {
    let detail = 'Audio interpretation failed';
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {
      // keep generic message
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function fetchFeedback(): Promise<FeedbackEntry[]> {
  const res = await fetch('/api/feedback');
  if (!res.ok) throw new Error('Failed to load feedback');
  return (await res.json()).entries;
}

export async function saveFeedback(input: FeedbackInput): Promise<FeedbackEntry> {
  const res = await fetch('/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('Feedback save failed');
  return (await res.json()).entry;
}

export async function deleteFeedback(id: string): Promise<void> {
  const res = await fetch(`/api/feedback/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Feedback delete failed');
}

export async function promoteFeedbackToGlossary(id: string, de: string, en: string): Promise<void> {
  const res = await fetch(`/api/feedback/${encodeURIComponent(id)}/glossary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ de, en, category: 'custom' }),
  });
  if (!res.ok) throw new Error('Glossary save failed');
}

// ---------------------------------------------------------------- briefings (local server only)

export type BriefingKind = 'interview' | 'client';

export interface BriefingSummary {
  id: string;
  kind: BriefingKind;
  title: string;
  facts_count: number;
  sources: { name: string; kind: 'text' | 'file'; chars: number }[];
  updated_epoch: number;
}

export interface Briefing extends BriefingSummary {
  facts: string[];
  created_epoch: number;
}

export interface BriefingAnswerItem {
  de: string;
  en: string;
  lines: string[];
  key_points: string[];
  grounded: boolean;
  source: 'model' | 'facts' | 'bank';
}

export interface BriefingAnswer {
  question: { de: string; en: string };
  intent: string | null;
  interview_kind: string | null;
  interview_label: string | null;
  answers: BriefingAnswerItem[];
  provider: string;
  grounded: boolean;
  facts_used: string[];
}

export interface AnswerResult {
  answer: BriefingAnswer | null;
  instant_ms: number;
  first_draft_ms?: number | null;
  total_ms?: number;
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.detail === 'string' ? body.detail : `HTTP ${res.status}`);
  return body as T;
}

const jsonInit = (method: string, data: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

export async function fetchBriefings(): Promise<{ briefings: BriefingSummary[]; active_id: string | null }> {
  return jsonOrThrow(await fetch('/api/briefings'));
}

export async function fetchBriefing(id: string): Promise<Briefing> {
  return (await jsonOrThrow<{ briefing: Briefing }>(await fetch(`/api/briefings/${id}`))).briefing;
}

export async function createBriefing(kind: BriefingKind, title: string, text: string): Promise<Briefing> {
  return (await jsonOrThrow<{ briefing: Briefing }>(await fetch('/api/briefings', jsonInit('POST', { kind, title, text }))))
    .briefing;
}

export async function updateBriefing(
  id: string,
  patch: { title?: string; kind?: BriefingKind; facts?: string[] },
): Promise<Briefing> {
  return (await jsonOrThrow<{ briefing: Briefing }>(await fetch(`/api/briefings/${id}`, jsonInit('PUT', patch)))).briefing;
}

export async function uploadBriefingFile(id: string, file: File): Promise<Briefing> {
  const data = new FormData();
  data.append('file', file, file.name);
  return (await jsonOrThrow<{ briefing: Briefing }>(await fetch(`/api/briefings/${id}/files`, { method: 'POST', body: data })))
    .briefing;
}

export async function deleteBriefing(id: string): Promise<void> {
  await jsonOrThrow(await fetch(`/api/briefings/${id}`, { method: 'DELETE' }));
}

export async function setActiveBriefing(id: string | null): Promise<string | null> {
  return (await jsonOrThrow<{ active_id: string | null }>(await fetch('/api/briefings/active', jsonInit('POST', { id }))))
    .active_id;
}

export async function suggestFactsWithModel(id: string): Promise<{ facts: string[]; provider: string }> {
  return jsonOrThrow(await fetch(`/api/briefings/${id}/facts/model`, { method: 'POST' }));
}

export async function askBriefing(text: string, source_text: string, formality: Formality, use_model = true): Promise<AnswerResult> {
  return jsonOrThrow(await fetch('/api/answer', jsonInit('POST', { text, source_text, formality, use_model })));
}
