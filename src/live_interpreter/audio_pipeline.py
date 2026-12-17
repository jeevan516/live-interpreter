"""Real-time PCM VAD chunking, pluggable Whisper ASR, and neural TTS routing."""

from __future__ import annotations

import asyncio
import base64
import binascii
import io
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import httpx

from .config import Settings
from .language_detect import LangCode
from .sapi_worker import SapiWorker, default_ps
from .security import validate_https_egress_url

AudioEncoding = Literal["pcm_s16le", "wav"]


@dataclass(frozen=True)
class DecodedAudio:
    pcm_s16le: bytes
    sample_rate: int
    duration_ms: float
    rms: float


@dataclass(frozen=True)
class VadFrameResult:
    speaking: bool
    rms: float
    ready_segment: DecodedAudio | None = None


@dataclass(frozen=True)
class AsrTranscription:
    text: str
    language: LangCode
    confidence: float
    provider: str


@dataclass(frozen=True)
class TtsAudioOutput:
    audio_b64: str
    mime_type: str
    provider: str


def compute_pcm16_rms(pcm_s16le: bytes) -> float:
    """Compute normalized [0..1] RMS amplitude for signed 16-bit little-endian mono PCM."""
    sample_count = len(pcm_s16le) // 2
    if sample_count == 0:
        return 0.0
    samples = struct.unpack(f"<{sample_count}h", pcm_s16le[: sample_count * 2])
    mean_sq = sum((s / 32768.0) ** 2 for s in samples) / sample_count
    return round(math.sqrt(mean_sq), 5)


def decode_audio_payload(
    audio_b64: str,
    sample_rate: int = 16000,
    encoding: AudioEncoding = "pcm_s16le",
    max_bytes: int = 2_097_152,
) -> DecodedAudio:
    """Validate and decode base64 PCM16 or WAV audio safely with strict byte caps."""
    if not audio_b64 or len(audio_b64) > int(max_bytes * 1.45):
        raise ValueError("Audio payload empty or exceeds maximum allowed size.")
    try:
        raw = base64.b64decode(audio_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 audio payload.") from exc

    if not raw or len(raw) > max_bytes:
        raise ValueError("Decoded audio exceeds byte limit.")

    if encoding == "wav" or raw[:4] == b"RIFF":
        try:
            with wave.open(io.BytesIO(raw), "rb") as wf:
                if wf.getsampwidth() != 2 or wf.getnchannels() not in (1, 2):
                    raise ValueError("WAV must use 16-bit mono or stereo PCM.")
                sr = wf.getframerate()
                channels = wf.getnchannels()
                frames = wf.readframes(wf.getnframes())
                if channels == 2:
                    n = len(frames) // 4
                    interleaved = struct.unpack(f"<{n * 2}h", frames[: n * 4])
                    mono = [int((interleaved[i] + interleaved[i + 1]) / 2) for i in range(0, len(interleaved), 2)]
                    frames = struct.pack(f"<{len(mono)}h", *mono)
                pcm_bytes = frames
                eff_sr = sr
        except wave.Error as exc:
            raise ValueError("Malformed WAV container.") from exc
    else:
        if len(raw) % 2 != 0:
            raw = raw[:-1]
        if sample_rate not in (8000, 16000, 22050, 24000, 44100, 48000):
            raise ValueError("Unsupported sample rate.")
        pcm_bytes = raw
        eff_sr = sample_rate

    duration_ms = round((len(pcm_bytes) / 2) / eff_sr * 1000.0, 2) if pcm_bytes else 0.0
    return DecodedAudio(
        pcm_s16le=pcm_bytes,
        sample_rate=eff_sr,
        duration_ms=duration_ms,
        rms=compute_pcm16_rms(pcm_bytes),
    )


def synthesize_confirmation_wav_b64(target_lang: LangCode, duration_ms: int = 160) -> str:
    """Generate a subtle clean PCM WAV tone cue for headless audio bridge testing."""
    sample_rate = 16000
    n_samples = int(sample_rate * (duration_ms / 1000.0))
    freq = 523.25 if target_lang == "en" else 440.0
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_samples):
            env = math.sin(math.pi * i / max(1, n_samples - 1))
            val = int(4200 * env * math.sin(2.0 * math.pi * freq * i / sample_rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
    return base64.b64encode(buf.getvalue()).decode("ascii")


def encode_pcm16_to_wav_bytes(pcm_s16le: bytes, sample_rate: int = 16000) -> bytes:
    """Wrap raw 16-bit mono PCM bytes in a standard RIFF WAV header."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_s16le)
    return buf.getvalue()


@dataclass
class EnergyVadChunker:
    """Streams PCM16 chunks into speech utterances split at natural silence pauses."""

    rms_threshold: float = 0.012
    silence_ms: float = 350.0
    min_speech_ms: float = 240.0
    max_utterance_ms: float = 6000.0
    sample_rate: int = 16000
    _speech_buf: bytearray = field(default_factory=bytearray)
    _speech_ms: float = 0.0
    _trailing_silence_ms: float = 0.0
    _in_speech: bool = False

    def reset(self) -> None:
        self._speech_buf.clear()
        self._speech_ms = 0.0
        self._trailing_silence_ms = 0.0
        self._in_speech = False

    def push(self, chunk: DecodedAudio, commit: bool = False) -> VadFrameResult:
        rms = chunk.rms
        is_voiced = rms >= self.rms_threshold
        self.sample_rate = chunk.sample_rate

        if is_voiced:
            self._in_speech = True
            self._trailing_silence_ms = 0.0
            self._speech_buf.extend(chunk.pcm_s16le)
            self._speech_ms += chunk.duration_ms
        elif self._in_speech:
            self._speech_buf.extend(chunk.pcm_s16le)
            self._trailing_silence_ms += chunk.duration_ms
            self._speech_ms += chunk.duration_ms

        should_flush = False
        if self._in_speech:
            if commit or self._speech_ms >= self.max_utterance_ms:
                should_flush = True
            elif not is_voiced and self._trailing_silence_ms >= self.silence_ms:
                should_flush = True

        if should_flush:
            total_ms = self._speech_ms
            raw = bytes(self._speech_buf)
            self.reset()
            if total_ms >= self.min_speech_ms and raw:
                seg = DecodedAudio(
                    pcm_s16le=raw,
                    sample_rate=chunk.sample_rate,
                    duration_ms=round(total_ms, 2),
                    rms=compute_pcm16_rms(raw),
                )
                return VadFrameResult(speaking=False, rms=rms, ready_segment=seg)

        return VadFrameResult(speaking=self._in_speech, rms=rms, ready_segment=None)


ASR_LOADING_PROVIDER = "asr-loading"


class AsrRouter:
    """Privacy-aware ASR provider chain: local faster-whisper -> optional EU Whisper -> fallback."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._whisper_model: object | None = None
        # `_whisper_ready` is set only once loading has FINISHED (model loaded, or known to be unavailable).
        self._whisper_ready = threading.Event()
        self._load_lock = threading.Lock()
        if settings.asr_provider in ("openai_compat", "fallback"):
            self._whisper_ready.set()

    def _load_faster_whisper(self) -> object | None:
        """Blocking: the first caller loads the model, later callers wait on the lock until it is done."""
        if self._whisper_ready.is_set():
            return self._whisper_model
        with self._load_lock:
            if self._whisper_ready.is_set():
                return self._whisper_model
            try:
                from faster_whisper import WhisperModel  # type: ignore[import-not-found]

                self._whisper_model = WhisperModel(
                    self.settings.whisper_model_size,
                    device="cpu",
                    compute_type="int8",
                )
            except Exception:
                self._whisper_model = None
            finally:
                self._whisper_ready.set()
        return self._whisper_model

    def is_loading(self) -> bool:
        """True while the local model has not finished loading (non-blocking)."""
        return not self._whisper_ready.is_set()

    def warm_up(self) -> None:
        """Load the Whisper model and run one tiny dummy pass so the first real sentence is not slow."""
        model = self._load_faster_whisper()
        if model is None:
            return
        try:
            silence = DecodedAudio(pcm_s16le=b"\x00\x00" * 8000, sample_rate=16000, duration_ms=500.0, rms=0.0)
            self._transcribe_faster_whisper(model, silence, "en")
        except Exception:  # noqa: S110 - warm-up is best effort
            pass

    def available_backend(self) -> str:
        if self.is_loading():
            return "faster-whisper-loading"  # never blocks the health check
        if self._whisper_model is not None:
            return f"faster-whisper:{self.settings.whisper_model_size}"
        if self.settings.cloud_asr_enabled:
            return "openai-compat-whisper"
        return "local-vad-fallback"

    async def transcribe(self, audio: DecodedAudio, language_hint: LangCode | None = None) -> AsrTranscription:
        if self.is_loading():
            # Warm-up (or the first request) is still loading the model: wait for it, but only for a bounded time.
            try:
                await asyncio.wait_for(
                    asyncio.to_thread(self._load_faster_whisper), timeout=self.settings.asr_warmup_wait_s
                )
            except asyncio.TimeoutError:
                return AsrTranscription("", language_hint or "de", 0.0, ASR_LOADING_PROVIDER)
        model = self._whisper_model
        if model is not None:
            return await asyncio.to_thread(self._transcribe_faster_whisper, model, audio, language_hint)

        if self.settings.cloud_asr_enabled:
            cloud_res = await self._transcribe_cloud(audio, language_hint)
            if cloud_res is not None:
                return cloud_res

        # Deterministic offline fallback when no Whisper model weights are installed locally.
        if audio.rms < self.settings.vad_rms_threshold:
            return AsrTranscription("", language_hint or "de", 0.0, "vad-silence-drop")

        lang: LangCode = language_hint or "de"
        snippet = (
            f"[PCM {round(audio.duration_ms)} ms @ {audio.sample_rate} Hz captured — "
            "install `uv sync --extra local-ml` for live Whisper transcription]"
        )
        return AsrTranscription(text=snippet, language=lang, confidence=0.6, provider="local-vad-fallback")

    def _transcribe_faster_whisper(
        self, model: object, audio: DecodedAudio, language_hint: LangCode | None
    ) -> AsrTranscription:
        import numpy as np  # type: ignore[import-not-found]

        pcm_i16 = np.frombuffer(audio.pcm_s16le, dtype=np.int16).astype(np.float32) / 32768.0
        segments, info = model.transcribe(  # type: ignore[attr-defined]
            pcm_i16,
            language=language_hint,
            vad_filter=False,
            beam_size=1,
        )
        text = " ".join(seg.text.strip() for seg in segments).strip()
        detected = "en" if getattr(info, "language", "de") == "en" else "de"
        prob = round(float(getattr(info, "language_probability", 0.9)), 2)
        return AsrTranscription(
            text=text,
            language=detected,
            confidence=prob,
            provider=f"faster-whisper:{self.settings.whisper_model_size}",
        )

    async def _transcribe_cloud(self, audio: DecodedAudio, language_hint: LangCode | None) -> AsrTranscription | None:
        try:
            safe_base = validate_https_egress_url(self.settings.llm_api_base)
        except ValueError:
            return None
        endpoint = f"{safe_base.rstrip('/')}/audio/transcriptions"
        wav_bytes = encode_pcm16_to_wav_bytes(audio.pcm_s16le, audio.sample_rate)
        files = {"file": ("turn.wav", wav_bytes, "audio/wav")}
        data: dict[str, str] = {"model": "whisper-large-v3-turbo", "response_format": "verbose_json"}
        if language_hint:
            data["language"] = language_hint
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.post(
                    endpoint,
                    headers={"Authorization": f"Bearer {self.settings.llm_api_key}"},
                    files=files,
                    data=data,
                )
                resp.raise_for_status()
                payload = resp.json()
                text = str(payload.get("text", "")).strip()
                if not text:
                    return None
                lang: LangCode = "en" if str(payload.get("language", "")).startswith("en") else "de"
                return AsrTranscription(text=text, language=lang, confidence=0.92, provider="cloud-whisper")
        except (httpx.HTTPError, ValueError):
            return None


class TtsRouter:
    """Pluggable speech synthesis chain: Piper local binary -> Windows SAPI -> WAV cue fallback."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._cache: dict[tuple[str, str], TtsAudioOutput] = {}
        self._sapi: SapiWorker | None = None

    def warm_up(self) -> None:
        """Pay the one-time SAPI start-up cost in advance (call from a background thread)."""
        if self.settings.tts_provider in ("auto", "sapi") and self._has_windows_sapi() and not self._has_piper():
            worker = self._sapi_worker()
            if worker is not None:
                worker.warm_up()

    def _sapi_worker(self) -> SapiWorker | None:
        if self._sapi is None:
            ps = default_ps()
            if ps is None:
                return None
            self._sapi = SapiWorker(ps)
        return self._sapi

    def available_backend(self) -> str:
        if self.settings.tts_provider in ("auto", "piper") and self._has_piper():
            return "piper-local"
        if self.settings.tts_provider in ("auto", "sapi") and self._has_windows_sapi():
            return "windows-sapi"
        return "wav-cue+browser-neural"

    def _has_piper(self) -> bool:
        return bool(self.settings.piper_model_path) and shutil.which("piper") is not None

    def _has_windows_sapi(self) -> bool:
        return sys.platform == "win32" and shutil.which("powershell") is not None

    async def synthesize(self, text: str, lang: LangCode) -> TtsAudioOutput:
        key = (lang, text.strip())
        cached = self._cache.get(key)
        if cached is not None:
            return cached
        out = await self._synthesize_uncached(text, lang)
        if out.provider != "wav-cue":
            if len(self._cache) >= 64:
                self._cache.pop(next(iter(self._cache)))
            self._cache[key] = out
        return out

    async def _synthesize_uncached(self, text: str, lang: LangCode) -> TtsAudioOutput:
        if not text.strip():
            return TtsAudioOutput(
                audio_b64=synthesize_confirmation_wav_b64(lang),
                mime_type="audio/wav",
                provider="wav-cue",
            )
        if self.settings.tts_provider in ("auto", "piper") and self._has_piper():
            wav_b64 = await asyncio.to_thread(self._run_piper, text)
            if wav_b64:
                return TtsAudioOutput(audio_b64=wav_b64, mime_type="audio/wav", provider="piper-local")

        if self.settings.tts_provider in ("auto", "sapi") and self._has_windows_sapi():
            wav_b64 = await asyncio.to_thread(self._run_windows_sapi, text, lang)
            if wav_b64:
                return TtsAudioOutput(audio_b64=wav_b64, mime_type="audio/wav", provider="windows-sapi")

        return TtsAudioOutput(
            audio_b64=synthesize_confirmation_wav_b64(lang),
            mime_type="audio/wav",
            provider="wav-cue",
        )

    def _run_windows_sapi(self, text: str, lang: LangCode) -> str | None:
        worker = self._sapi_worker()
        if worker is not None:
            raw = worker.synth(text, "de" if lang == "de" else "en")
            if raw:
                return base64.b64encode(raw).decode("ascii")
        return self._run_windows_sapi_once(text, lang)

    def _run_windows_sapi_once(self, text: str, lang: LangCode) -> str | None:
        ps_bin = shutil.which("powershell")
        if not ps_bin:
            return None
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            out_path = Path(tmp.name)
        culture_prefix = "de" if lang == "de" else "en"
        # Pass text & paths via environment variables to avoid shell interpolation.
        ps_script = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "$pref = $env:LIVE_TTS_CULTURE; "
            "$v = $s.GetInstalledVoices() | Where-Object { "
            "$_.Enabled -and $_.VoiceInfo.Culture.Name.StartsWith($pref) "
            "} | Select-Object -First 1; "
            "if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }; "
            "$s.Rate = 1; "
            "$bits = [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen; "
            "$chan = [System.Speech.AudioFormat.AudioChannel]::Mono; "
            "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, $bits, $chan); "
            "$s.SetOutputToWaveFile($env:LIVE_TTS_OUT, $fmt); "
            "$s.Speak($env:LIVE_TTS_TEXT); "
            "$s.SetOutputToNull(); "
            "$s.Dispose()"
        )
        env = dict(os.environ)
        env["LIVE_TTS_TEXT"] = text[:600]
        env["LIVE_TTS_CULTURE"] = culture_prefix
        env["LIVE_TTS_OUT"] = str(out_path)
        try:
            proc = subprocess.run(  # noqa: S603
                [ps_bin, "-NoProfile", "-NonInteractive", "-Command", ps_script],
                env=env,
                capture_output=True,
                timeout=8,
                check=False,
            )
            if proc.returncode == 0 and out_path.is_file():
                raw = out_path.read_bytes()
                if len(raw) > 44:
                    return base64.b64encode(raw).decode("ascii")
        except (OSError, subprocess.SubprocessError):
            pass
        finally:
            out_path.unlink(missing_ok=True)
        return None

    def _run_piper(self, text: str) -> str | None:
        piper_bin = shutil.which("piper")
        if not piper_bin or not self.settings.piper_model_path:
            return None
        model_path = Path(self.settings.piper_model_path)
        if not model_path.is_file():
            return None
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            out_path = Path(tmp.name)
        try:
            proc = subprocess.run(  # noqa: S603
                [piper_bin, "--model", str(model_path), "--output_file", str(out_path)],
                input=text.encode("utf-8"),
                capture_output=True,
                timeout=8,
                check=False,
            )
            if proc.returncode == 0 and out_path.is_file():
                raw = out_path.read_bytes()
                if raw:
                    return base64.b64encode(raw).decode("ascii")
        except (OSError, subprocess.SubprocessError):
            pass
        finally:
            out_path.unlink(missing_ok=True)
        return None
