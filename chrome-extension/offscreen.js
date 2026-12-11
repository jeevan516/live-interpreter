let activeStream = null;
let audioCtx = null;
let analyser = null;
let processorNode = null;
let silentSink = null;
let levelTimer = null;
let pcmAccumulator = [];
let lastFlushAt = 0;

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

function int16ToBase64(chunks) {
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

async function startCapture(streamId) {
  stopCapture();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });
  activeStream = stream;
  audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(stream);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;

  processorNode = audioCtx.createScriptProcessor(2048, 1, 1);
  silentSink = audioCtx.createGain();
  silentSink.gain.value = 0;
  pcmAccumulator = [];
  lastFlushAt = performance.now();

  processorNode.onaudioprocess = (evt) => {
    const input = evt.inputBuffer.getChannelData(0);
    pcmAccumulator.push(downsampleTo16kInt16(input, audioCtx.sampleRate));
    const now = performance.now();
    if (now - lastFlushAt >= 220) {
      const audioB64 = int16ToBase64(pcmAccumulator);
      pcmAccumulator = [];
      lastFlushAt = now;
      chrome.runtime.sendMessage({
        type: "TAB_PCM_CHUNK",
        audioB64,
        sampleRate: 16000
      }).catch(() => {});
    }
  };

  // Single-pass playback to headphones while processor feeds backend through muted sink
  source.connect(analyser);
  source.connect(processorNode);
  processorNode.connect(silentSink);
  silentSink.connect(audioCtx.destination);
  source.connect(audioCtx.destination);

  const data = new Uint8Array(analyser.frequencyBinCount);
  levelTimer = setInterval(() => {
    if (!analyser) return;
    analyser.getByteFrequencyData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) sum += data[i];
    const avg = Math.round((sum / data.length / 255) * 100);
    chrome.runtime.sendMessage({ type: "TAB_AUDIO_LEVEL", level: avg }).catch(() => {});
  }, 150);
}

function stopCapture() {
  if (levelTimer) {
    clearInterval(levelTimer);
    levelTimer = null;
  }
  if (processorNode) {
    processorNode.disconnect();
    processorNode.onaudioprocess = null;
    processorNode = null;
  }
  if (silentSink) {
    silentSink.disconnect();
    silentSink = null;
  }
  pcmAccumulator = [];
  if (activeStream) {
    for (const track of activeStream.getTracks()) track.stop();
    activeStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  analyser = null;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "OFFSCREEN_START" && msg.streamId) {
    startCapture(msg.streamId).catch((err) => {
      chrome.runtime.sendMessage({
        type: "TAB_CAPTURE_ERROR",
        error: err instanceof Error ? err.message : String(err)
      }).catch(() => {});
    });
  } else if (msg?.type === "OFFSCREEN_STOP") {
    stopCapture();
  }
});
