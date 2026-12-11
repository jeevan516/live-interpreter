import type { FeedbackEntry, FeedbackInput, LangCode } from './api';

export interface Sample {
  id: string;
  lang: LangCode;
  text: string;
  note?: string;
}

export const SAMPLES: Sample[] = [
  { id: 'denglisch-ticket', lang: 'de', text: 'Können wir das Ticket heute noch im Sprint deployen?', note: 'Denglisch' },
  { id: 'de-abnahme', lang: 'de', text: 'Wann ist die Abnahme geplant?', note: 'Glossary' },
  { id: 'de-freigabe', lang: 'de', text: 'Wir brauchen noch die Freigabe vom Fachbereich.', note: 'Glossary' },
  { id: 'de-release', lang: 'de', text: 'Das Release ist fertig, aber das Deployment läuft noch.', note: 'Denglisch' },
  { id: 'en-repeat', lang: 'en', text: 'Could you please repeat that?' },
  { id: 'en-check', lang: 'en', text: 'I will check this and get back to you.' },
  { id: 'en-k8s', lang: 'en', text: 'We are deploying the Kubernetes release today.', note: 'Denglisch' },
];

// ---- Browser-only feedback store, used when there is no local server (e.g. GitHub Pages demo) ----
const KEY = 'li-live-test-feedback';

export function loadLocalFeedback(): FeedbackEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as FeedbackEntry[]) : [];
  } catch {
    return [];
  }
}

function persist(list: FeedbackEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage full or blocked: keep working in memory
  }
}

export function addLocalFeedback(input: FeedbackInput): FeedbackEntry {
  const entry: FeedbackEntry = {
    ...input,
    id: Math.random().toString(36).slice(2, 12),
    glossary_added: false,
    created_epoch: Date.now() / 1000,
  };
  persist([entry, ...loadLocalFeedback()]);
  return entry;
}

export function deleteLocalFeedback(id: string): void {
  persist(loadLocalFeedback().filter((e) => e.id !== id));
}

export function markLocalGlossary(id: string): void {
  persist(loadLocalFeedback().map((e) => (e.id === id ? { ...e, glossary_added: true } : e)));
}
