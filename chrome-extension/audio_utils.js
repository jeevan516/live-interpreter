// Shared PCM16 resampling, base64 encoding, and spoken WAV/SpeechSynthesis playback for Live Interpreter MV3.
(() => {
  if (window.LiveAudioUtils) return;

  function downsampleTo16kInt16(floatSamples, inputRate) {
    const targetRate = 16000;
    if (inputRate === targetRate) {
      const out = new Int16Array(floatSamples.length);
      for (let i = 0; i < floatSamples.length; i += 1) {
        const s = Math.max(-1, Math.min(1, floatSamples[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    }
    const ratio = inputRate / targetRate;
    const newLen = Math.floor(floatSamples.length / ratio);
    const out = new Int16Array(newLen);
    for (let i = 0; i < newLen; i += 1) {
      const idx = Math.floor(i * ratio);
      const s = Math.max(-1, Math.min(1, floatSamples[idx] || 0));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  function int16ChunksToB64(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const merged = new Int16Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    const bytes = new Uint8Array(merged.buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function playWavBase64(b64) {
    if (!b64) return false;
    try {
      const audio = new Audio(`data:audio/wav;base64,${b64}`);
      audio.play().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  function speakTurnAudio({ text, lang, wavB64, provider, enabled }) {
    if (!enabled || !text) return;
    const isRealSpokenWav =
      Boolean(wavB64) &&
      (provider?.includes("windows-sapi") || provider?.includes("piper-local"));
    if (isRealSpokenWav || (wavB64 && text.startsWith("[PCM "))) {
      if (playWavBase64(wavB64)) return;
    }
    if (!("speechSynthesis" in window)) {
      playWavBase64(wavB64);
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang === "de" ? "de-DE" : "en-US";
    utter.rate = 1.05;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
  }

  window.LiveAudioUtils = {
    downsampleTo16kInt16,
    int16ChunksToB64,
    playWavBase64,
    speakTurnAudio
  };
})();
