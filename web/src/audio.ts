/** Browser microphone capture -> 16 kHz mono PCM (s16le, base64). Audio never leaves the machine except to the local server. */

export const TARGET_RATE = 16000;
export const MAX_RECORD_SECONDS = 30;

export function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === TARGET_RATE) return input;
  const ratio = inputRate / TARGET_RATE;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    // average the source samples covered by this output sample (cheap low-pass)
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += input[j];
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

export function floatToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Play synthesized WAV speech first, falling back to Web Speech API when needed. */
export function playTurnAudio(text: string, lang: 'de' | 'en', wavB64?: string | null): void {
  if (typeof window === 'undefined' || !text) return;
  const fallbackSpeak = () => {
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'de' ? 'de-DE' : 'en-US';
    u.rate = 1.04;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  };
  if (wavB64) {
    try {
      const audio = new Audio(`data:audio/wav;base64,${wavB64}`);
      audio.play().catch(fallbackSpeak);
      return;
    } catch {
      // Fall through to browser speechSynthesis
    }
  }
  fallbackSpeak();
}

export interface MicSession {
  start(): void;
  /** Stops recording and returns the 16 kHz clip (null if nothing was captured). */
  stop(): { pcm: Float32Array; seconds: number } | null;
  close(): void;
}

/** Opens the mic (asks for permission) and calls onLevel (0..1) continuously for the level meter. */
export async function openMic(onLevel: (level: number) => void): Promise<MicSession> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const Ctx: typeof AudioContext =
    window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0; // keep the graph alive without playing the mic back
  let recording = false;
  let chunks: Float32Array[] = [];
  let total = 0;

  proc.onaudioprocess = (e) => {
    const data = new Float32Array(e.inputBuffer.getChannelData(0));
    onLevel(Math.min(1, rms(data) * 6));
    if (recording && total < ctx.sampleRate * MAX_RECORD_SECONDS) {
      chunks.push(data);
      total += data.length;
    }
  };
  source.connect(proc);
  proc.connect(mute);
  mute.connect(ctx.destination);

  return {
    start() {
      chunks = [];
      total = 0;
      recording = true;
    },
    stop() {
      recording = false;
      if (!total) return null;
      const all = new Float32Array(total);
      let off = 0;
      for (const c of chunks) {
        all.set(c, off);
        off += c.length;
      }
      chunks = [];
      const pcm = downsampleTo16k(all, ctx.sampleRate);
      return { pcm, seconds: pcm.length / TARGET_RATE };
    },
    close() {
      recording = false;
      proc.disconnect();
      source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
