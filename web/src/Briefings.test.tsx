import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BriefingsPage } from './components/BriefingsPage';

// Made-up data only: fake person, fake employer.
const BRIEFING = {
  id: '0123456789abcdef',
  kind: 'interview',
  title: 'Beispiel AG, Data Analyst',
  facts: ['Name: Alex Beispiel', '4 years as Data Analyst at Musterfirma GmbH'],
  facts_count: 2,
  sources: [{ name: 'Pasted text', kind: 'text', chars: 80 }],
  created_epoch: 1,
  updated_epoch: 1,
};

const ANSWER = {
  answer: {
    question: { de: 'Stellen Sie sich bitte kurz vor.', en: 'Stellen Sie sich bitte kurz vor.' },
    intent: 'clarify',
    interview_kind: 'intro',
    interview_label: 'Introduce yourself',
    provider: 'local:fake-chat',
    grounded: true,
    facts_used: BRIEFING.facts,
    answers: [
      {
        de: 'Ich heiße Alex Beispiel. Ich arbeite als Data Analyst.',
        en: 'My name is Alex Beispiel. I work as a data analyst.',
        lines: ['Ich heiße Alex Beispiel.', 'Ich arbeite als Data Analyst.'],
        key_points: ['Name: Alex Beispiel'],
        grounded: true,
        source: 'model',
      },
      { de: 'Ich prüfe das.', en: 'Let me check.', lines: ['Ich prüfe das.'], key_points: [], grounded: false, source: 'bank' },
    ],
  },
  instant_ms: 3,
  total_ms: 900,
};

function mockServer() {
  let active: string | null = null;
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    if (url === '/api/briefings' && method === 'GET') return json({ briefings: active === null && calls.length < 2 ? [] : [BRIEFING], active_id: active });
    if (url === '/api/briefings' && method === 'POST') return json({ briefing: BRIEFING });
    if (url === '/api/briefings/active') {
      active = (body as { id: string | null }).id;
      return json({ active_id: active, cloud_enabled: false });
    }
    if (url === '/api/answer') return json(ANSWER);
    if (url.startsWith('/api/briefings/')) return json({ briefing: BRIEFING });
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

describe('Briefings page', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('creates a briefing, shows its facts, activates it and answers a test question', async () => {
    const calls = mockServer();
    render(<BriefingsPage online formality="sie" />);
    expect(screen.getByText(/Saved on this computer only/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Beispiel AG, Data Analyst' } });
    fireEvent.change(screen.getByLabelText(/Paste text/), { target: { value: '- Name: Alex Beispiel' } });
    fireEvent.click(screen.getByRole('button', { name: /Save and extract facts/ }));

    const facts = (await screen.findByLabelText(/Fact sheet/)) as HTMLTextAreaElement;
    expect(facts.value).toContain('Musterfirma GmbH');
    const create = calls.find((c) => c.url === '/api/briefings' && c.method === 'POST');
    expect(create?.body).toMatchObject({ kind: 'interview', title: 'Beispiel AG, Data Analyst' });

    fireEvent.click(screen.getByRole('button', { name: 'Use for the next call' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/briefings/active')).toBe(true));

    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Stellen Sie sich bitte kurz vor.' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Ask/ })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: /Ask/ }));
    expect(await screen.findByText('Ich heiße Alex Beispiel.')).toBeInTheDocument();
    expect(screen.getByText(/Local model \(fake-chat\) · Introduce yourself · 900 ms/)).toBeInTheDocument();
    expect(screen.getByText('Name: Alex Beispiel')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(screen.getByText('Ich prüfe das.')).toBeInTheDocument();
    expect(screen.getByText(/Not in your briefing: honest reply/)).toBeInTheDocument();
  });

  it('explains that the server is needed when offline', () => {
    render(<BriefingsPage online={false} formality="sie" />);
    expect(screen.getByText(/need the interpreter server/)).toBeInTheDocument();
  });
});
