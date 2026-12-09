// Opt-in WebRTC Virtual Microphone Shim for Google Meet & MS Teams Web (world: "MAIN").
// Keeps the user's real microphone untouched until a translated outbound clip is triggered.
(() => {
  if (window.__liveInterpreterShimInstalled) return;
  window.__liveInterpreterShimInstalled = true;

  let virtualCtx = null;
  let mixedDestination = null;
  let micGain = null;
  let ttsGain = null;
  let shimEnabled = false;

  const origGetUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);

  function ensureMixer(rawMicStream) {
    if (!virtualCtx) {
      virtualCtx = new AudioContext();
      mixedDestination = virtualCtx.createMediaStreamDestination();
      micGain = virtualCtx.createGain();
      ttsGain = virtualCtx.createGain();
      micGain.gain.value = 1.0;
      ttsGain.gain.value = 1.0;
      micGain.connect(mixedDestination);
      ttsGain.connect(mixedDestination);
    }
    if (rawMicStream && rawMicStream.getAudioTracks().length > 0) {
      const micSource = virtualCtx.createMediaStreamSource(rawMicStream);
      micSource.connect(micGain);
    }
    return mixedDestination.stream;
  }

  if (navigator.mediaDevices && origGetUserMedia) {
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await origGetUserMedia(constraints);
      if (!shimEnabled || !constraints || !constraints.audio) return stream;
      const mixedAudioStream = ensureMixer(stream);
      const out = new MediaStream();
      for (const track of mixedAudioStream.getAudioTracks()) out.addTrack(track);
      for (const track of stream.getVideoTracks()) out.addTrack(track);
      return out;
    };
  }

  async function playWavIntoCall(wavBase64) {
    if (!virtualCtx || !ttsGain) return;
    if (virtualCtx.state === "suspended") await virtualCtx.resume();
    const bin = atob(wavBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const decoded = await virtualCtx.decodeAudioData(bytes.buffer.slice(0));
    const src = virtualCtx.createBufferSource();
    src.buffer = decoded;
    // Temporarily duck raw English mic so remote side hears crisp German audio cleanly
    if (micGain) micGain.gain.setValueAtTime(0.08, virtualCtx.currentTime);
    src.connect(ttsGain);
    src.onended = () => {
      if (micGain && virtualCtx) micGain.gain.setValueAtTime(1.0, virtualCtx.currentTime);
    };
    src.start();
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === "LIVE_INTERPRETER_SET_SHIM") {
      shimEnabled = Boolean(event.data.enabled);
    } else if (event.data.type === "LIVE_INTERPRETER_PLAY_WAV" && event.data.wavB64) {
      playWavIntoCall(event.data.wavB64).catch(() => {});
    }
  });
})();
