import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

describe('Live Interpreter Landing Page & Dashboard', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it(
    'renders Interactive Landing Page, runs Hero Denglisch sandbox, and navigates to Dashboard telemetry',
    async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/health') {
          return new Response(
            JSON.stringify({
              status: 'ok',
              privacy_mode: 'local-only',
              default_formality: 'sie',
              glossary_count: 2,
              asr_backend: 'faster-whisper:small',
              tts_backend: 'piper-local',
            }),
            { status: 200 },
          );
        }
        if (url === '/api/bridge/status') {
          return new Response(
            JSON.stringify({
              running: false,
              sounddevice_installed: false,
              virtual_cable_detected: false,
              input_device: null,
              output_device: null,
              captured_segments: 0,
              last_error: null,
            }),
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
          JSON.stringify({
            phrases: [
              {
                id: 'ack',
                label_en: 'Got it',
                de_sie: 'Alles klar, ich habe das verstanden.',
                de_du: 'Alles klar.',
                intent: 'ack',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === '/api/devices') {
        return new Response(
          JSON.stringify({
            os_name: 'Windows',
            sounddevice_installed: false,
            virtual_cable_detected: false,
            virtual_cable_name: null,
            recommended_teams_mic: null,
            recommended_headphones: null,
            setup_steps: ['Install VB-Cable'],
          }),
          { status: 200 },
        );
      }
      if (url === '/api/analytics') {
        return new Response(
          JSON.stringify({
            turn_count: 1,
            de_to_en_count: 1,
            en_to_de_count: 0,
            backchannel_count: 0,
            denglisch_count: 1,
            suppressed_count: 0,
            glossary_hit_count: 1,
            avg_latency_ms: 2.1,
            p95_latency_ms: 2.1,
            top_terms: [{ term: 'Abnahme', count: 1 }],
            latency_history: [
              {
                turn_id: 'turn-1',
                direction: 'DE->EN',
                latency_ms: 2.1,
                glossary_hits: 1,
                is_mixed_denglisch: true,
                provider: 'offline-glossary',
              },
            ],
          }),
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
            is_mixed_denglisch: true,
            provider: 'offline-glossary',
            latency_ms: 2.1,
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

    await waitFor(() => expect(screen.getByText(/Server connected \(127\.0\.0\.1:8765\)/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /How it works/i }));

    // Hero Interactive Translation Pipeline Preview
    fireEvent.click(screen.getByRole('button', { name: /Client Abnahme DE → EN/i }));
    await waitFor(() =>
      expect(screen.getByText(/When is the client sign-off scheduled\?/i)).toBeInTheDocument(),
    );

    // Dual-platform architecture node switch
    fireEvent.click(screen.getByRole('button', { name: /WebRTC Virtual Mic Shim/i }));
    expect(screen.getByText(/Browser WebRTC & MV3 Lane/i)).toBeInTheDocument();

    // Launch Dashboard & switch through tabs
    fireEvent.click(screen.getByRole('button', { name: /Launch Operations Dashboard/i }));
    expect(screen.getByText(/Translated Turns/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Latency & Telemetry/i }));
    expect(screen.getByRole('img', { name: /Turn latency bar chart/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Glossary & Recap/i }));
    expect(screen.getByPlaceholderText(/Search German or English term/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Audio & Chrome Bridge/i }));
    expect(screen.getByText(/ASR: faster-whisper:small/i)).toBeInTheDocument();
  },
  15000,
  );
});
