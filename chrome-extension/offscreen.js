const { downsampleTo16kInt16, int16ChunksToB64 } = window.LiveAudioUtils;

let activeStream = null;
let audioCtx = null;
let analyser = null;
let processorNode = null;
let silentSink = null;
let levelTimer = null;
let pcmAccumulator = [];
let lastFlushAt = 0;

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
      const audioB64 = int16ChunksToB64(pcmAccumulator);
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
