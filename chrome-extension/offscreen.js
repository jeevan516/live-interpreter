let activeStream = null;
let audioCtx = null;
let analyser = null;
let levelTimer = null;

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
  // Pass-through to user headphones while analyzing VAD energy
  source.connect(analyser);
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
