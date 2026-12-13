import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const TURN = {
  turn_id: 'turn-1',
  speaker: 'user',
  source_lang: 'de',
  target_lang: 'en',
  source_text: 'Wann ist die Abnahme geplant?',
  translated_text: 'When is the client sign-off scheduled?',
  formality: 'sie',
  detection_confidence: 0.94,
  is_mixed_denglisch: false,
  provider: 'offline-glossary',
  latency_ms: 3.2,
  glossary_applied: [{ de: 'Abnahme', en: 'client sign-off', category: 'delivery' }],
  suppressed: false,
  suppression_reason: null,
  tts_wav_b64: 'AAAA',
  tts_provider: 'windows-sapi',
  stage_latencies: { mt_ms: 3.2, tts_ms: 410 },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe('Home and Live Test page', () => {
  const posted: { url: string; body: unknown }[] = [];
  let online = true;

  beforeEach(() => {
    posted.length = 0;
    online = true;
    window.location.hash = '';
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (!online) throw new Error('offline');
        if (init?.method === 'POST') posted.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
        if (url === '/health')
          return json({
            status: 'ok',
            privacy_mode: 'local-only',
            default_formality: 'sie',
            glossary_count: 1,
            asr_backend: 'faster-whisper:base',
            tts_backend: 'windows-sapi',
          });
        if (url === '/api/glossary') return json({ entries: [] });
        if (url === '/api/backchannels') return json({ phrases: [] });
        if (url === '/api/devices')
          return json({
            os_name: 'Windows',
            sounddevice_installed: false,
            virtual_cable_detected: false,
            virtual_cable_name: null,
            recommended_teams_mic: null,
            recommended_headphones: null,
            setup_steps: [],
          });
        if (url === '/api/analytics')
          return json({
            turn_count: 0,
            de_to_en_count: 0,
            en_to_de_count: 0,
            backchannel_count: 0,
            denglisch_count: 0,
            suppressed_count: 0,
            glossary_hit_count: 0,
            avg_latency_ms: 0,
            p95_latency_ms: 0,
            top_terms: [],
            latency_history: [],
          });
        if (url === '/api/bridge/status') return json({ running: false });
        if (url === '/api/interpret/text') return json(TURN);
        if (url === '/api/feedback' && init?.method === 'POST')
          return json({
            entry: {
              id: 'fb1',
              glossary_added: false,
              created_epoch: 1,
              stage_latencies: null,
              correction: '',
              note: '',
              ...(posted[posted.length - 1]?.body as object),
            },
          });
        if (url === '/api/feedback') return json({ entries: [] });
        return json({}, 404);
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('first screen explains the tool in one sentence, has the Try it live button and plain-language help', async () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: /Understand German calls in English/i })).toBeInTheDocument();
    expect(screen.getByText(/How to set it up in 3 steps/i)).toBeInTheDocument();
    expect(screen.getByText(/Echo protection/i)).toBeInTheDocument();
    expect(screen.getByText(/ignores the microphone for a moment/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Teams desktop app/i }));
    expect(screen.getByText(/Install a virtual audio cable/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Server connected/i)).toBeInTheDocument());
  });

  it('Try it live: sample sentence gives translation, glossary hit, stage latency; feedback is saved', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText(/Server connected/i)).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: /Try it live/i })[0]);
    expect(await screen.findByRole('heading', { name: /^Try it live$/i })).toBeInTheDocument();
    expect(window.location.hash).toBe('#live');

    fireEvent.click(screen.getByRole('button', { name: /Können wir das Ticket heute noch im Sprint deployen/i }));
    const result = await screen.findByRole('heading', { name: /^Result$/ });
    const card = result.closest('section') as HTMLElement;
    await waitFor(() => expect(within(card).getByText('When is the client sign-off scheduled?')).toBeInTheDocument());
    expect(within(card).getByText(/Abnahme → client sign-off/)).toBeInTheDocument();
    expect(within(card).getByRole('img', { name: /Spoken voice: 410 milliseconds/i })).toBeInTheDocument();
    expect(posted[0].body).toMatchObject({ speaker: 'user', include_audio_cue: false });

    fireEvent.click(screen.getByRole('button', { name: /Needs work/i }));
    fireEvent.change(screen.getByLabelText(/Better translation/i), {
      target: { value: 'When is the acceptance review?' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save feedback/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Saved/i })).toBeInTheDocument());
    const fb = posted.find((p) => p.url === '/api/feedback');
    expect(fb?.body).toMatchObject({ rating: 'down', correction: 'When is the acceptance review?', source_lang: 'de' });
  });

  it('without a server the live page says so, shows the start command and labels the typed demo path honestly', async () => {
    online = false;
    render(<App />);
    fireEvent.click(screen.getAllByRole('button', { name: /Try it live/i })[0]);
    expect(await screen.findByText(/The local server is not running/i)).toBeInTheDocument();
    expect(screen.getAllByText(/uv run --extra local-ml python -m live_interpreter/).length).toBeGreaterThan(0);
    expect(screen.getByText(/microphone test needs the local server/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Sentence to translate/i), {
      target: { value: 'Wann ist die Abnahme geplant?' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Translate$/ }));
    expect(await screen.findByText(/Engine: browser demo/i)).toBeInTheDocument();
    expect(screen.getByText(/does not measure real timings/i)).toBeInTheDocument();
    expect(screen.getByText(/Saved only in this browser/i)).toBeInTheDocument();
  });

  it('meeting guide: Chrome checklist with live server status and Teams tab with VB-Cable detection', async () => {
    window.location.hash = '#meeting';
    render(<App />);
    expect(await screen.findByRole('heading', { name: /Test it in a real meeting/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Server is running/i)).toBeInTheDocument());
    expect(screen.getByRole('link', { name: /Download extension/i })).toHaveAttribute('href', '/api/extension/download');
    expect(screen.getByText(/Play German sentence/i)).toBeInTheDocument();
    expect(screen.getByText(/If something does not work/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Teams desktop app/i }));
    expect(screen.getByText(/Install VB-Cable/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /vb-audio\.com\/Cable/i })).toHaveAttribute('href', 'https://vb-audio.com/Cable/');
    expect(screen.getAllByText(/--extra desktop-audio/).length).toBeGreaterThan(0);
  });
});