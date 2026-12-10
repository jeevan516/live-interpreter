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
