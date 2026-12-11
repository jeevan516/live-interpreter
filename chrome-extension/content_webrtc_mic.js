// Opt-in WebRTC Virtual Microphone Shim for Google Meet & MS Teams Web (world: "MAIN").
// Mixes user microphone + translated German TTS/WAV audio while keeping the raw mic untouched when off.
(() => {
  if (window.__liveInterpreterShimInstalled) return;
  window.__liveInterpreterShimInstalled = true;

  const MSG_SOURCE = "live-interpreter-ext";
  let virtualCtx = null;
  let mixedDestination = null;
  let micGain = null;
  let ttsGain = null;
  let shimEnabled = false;
  let streamHooked = false;

  const origGetUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);

  function notifyBridge(type, extra = {}) {
    window.postMessage({ source: MSG_SOURCE, from: "main", type, ...extra }, "*");
  }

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
      streamHooked = true;
      notifyBridge("SHIM_STATUS", { enabled: shimEnabled, streamHooked });
    }
    return mixedDestination.stream;
  }

  if (navigator.mediaDevices && origGetUserMedia) {
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await origGetUserMedia(constraints);
      if (!constraints || !constraints.audio) return stream;
      if (!shimEnabled) {
        notifyBridge("SHIM_STATUS", { enabled: shimEnabled, streamHooked: false });
        return stream;
      }
      const mixedAudioStream = ensureMixer(stream);
      const out = new MediaStream();
      for (const track of mixedAudioStream.getAudioTracks()) out.addTrack(track);
      for (const track of stream.getVideoTracks()) out.addTrack(track);
      return out;
    };
  }

  async function playWavIntoCall(wavBase64) {
    if (!virtualCtx || !ttsGain) {
      notifyBridge("SHIM_AUDIO_RESULT", {
        played: false,
        reason: "Join/rejoin call mic with WebRTC Mic ON so virtual mixer tracks attach."
      });
      return;
    }
    if (virtualCtx.state === "suspended") await virtualCtx.resume();
    const bin = atob(wavBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const decoded = await virtualCtx.decodeAudioData(bytes.buffer.slice(0));
    const src = virtualCtx.createBufferSource();
    src.buffer = decoded;
    if (micGain) micGain.gain.setValueAtTime(0.08, virtualCtx.currentTime);
    src.connect(ttsGain);
    src.onended = () => {
      if (micGain && virtualCtx) micGain.gain.setValueAtTime(1.0, virtualCtx.currentTime);
    };
    src.start();
    notifyBridge("SHIM_AUDIO_RESULT", { played: true });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE) return;
    if (event.data.from === "main") return;

    if (event.data.type === "SET_SHIM") {
      shimEnabled = Boolean(event.data.enabled);
      notifyBridge("SHIM_STATUS", { enabled: shimEnabled, streamHooked });
    } else if (event.data.type === "PLAY_WAV" && event.data.wavB64) {
      playWavIntoCall(event.data.wavB64).catch((err) => {
        notifyBridge("SHIM_AUDIO_RESULT", {
          played: false,
          reason: err instanceof Error ? err.message : String(err)
        });
      });
    }
  });
})();
