import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

describe('Live Interpreter Web HUD', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads bridge health/devices and translates simulated client turns', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/health') {
        return new Response(
          JSON.stringify({ status: 'ok', privacy_mode: 'local-only', default_formality: 'sie', glossary_count: 1 }),
          { status: 200 },
        );
      }
      if (url === '/api/glossary') {
        return new Response(
          JSON.stringify({ entries: [{ de: 'Abnahme', en: 'client sign-off', category: 'delivery', keep_exact: false }] }),
          { status: 200 },
        );
      }
      if (url === '/api/backchannels') {
        return new Response(
          JSON.stringify({ phrases: [{ id: 'ack', label_en: 'Got it', de_sie: 'Alles klar, ich habe das verstanden.', de_du: 'Alles klar.', intent: 'ack' }] }),
          { status: 200 },
        );
      }
      if (url === '/api/devices') {
        return new Response(
          JSON.stringify({ os_name: 'Windows', sounddevice_installed: false, virtual_cable_detected: false, setup_steps: ['Install VB-Cable'] }),
          { status: 200 },
        );
      }
      if (url === '/api/interpret/text') {
        return new Response(
          JSON.stringify({
            turn_id: 'turn-1',
            speaker: 'client',
            source_lang: 'de',
            target_lang: 'en',
            source_text: 'Wann ist die Abnahme geplant?',
            translated_text: 'When is the client sign-off scheduled?',
            formality: 'sie',
            detection_confidence: 0.94,
            is_mixed_denglisch: false,
            provider: 'offline-glossary',
            latency_ms: 1.2,
            glossary_applied: [{ de: 'Abnahme', en: 'client sign-off', category: 'delivery' }],
            suppressed: false,
            suppression_reason: null,
            tts_wav_b64: null,
          }),
          { status: 200 },
        );
      }
      if (url === '/api/meeting/summary') {
        return new Response(JSON.stringify({ markdown: '# Recap\n- Abnahme' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => expect(screen.getByText(/Bridge Connected/i)).toBeInTheDocument());
    expect(screen.getByText(/Alles klar, ich habe das verstanden\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Simulate Client Sprint Call/i }));
    await waitFor(() =>
      expect(screen.getAllByText(/When is the client sign-off scheduled\?/i).length).toBeGreaterThan(0),
    );
  });
});
