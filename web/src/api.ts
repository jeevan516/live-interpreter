export type Formality = 'sie' | 'du';
export type SpeakerRole = 'client' | 'user';
export type LangCode = 'de' | 'en';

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

export async function fetchHealth() {
  const res = await fetch('/health');
  if (!res.ok) throw new Error('Bridge offline');
  return res.json() as Promise<{
    status: string;
    privacy_mode: 'local-only' | 'eu-cloud';
    default_formality: Formality;
    glossary_count: number;
  }>;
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

export async function interpretText(params: {
  text: string;
  speaker: SpeakerRole;
  formality: Formality;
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

export async function fetchSummary(): Promise<{ markdown: string }> {
  const res = await fetch('/api/meeting/summary', { method: 'POST' });
  if (!res.ok) throw new Error('Summary failed');
  return res.json();
}
