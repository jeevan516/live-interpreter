"""Optional MS Teams Desktop audio capture & VB-Cable / BlackHole playback bridge."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING

from .audio_devices import inspect_audio_devices
from .audio_pipeline import DecodedAudio, EnergyVadChunker, compute_pcm16_rms

if TYPE_CHECKING:
    from .pipeline import LiveInterpreterEngine


@dataclass
class DesktopBridgeStatus:
    running: bool
    sounddevice_installed: bool
    virtual_cable_detected: bool
    input_device: str | None
    output_device: str | None
    captured_segments: int
    last_error: str | None = None


class DesktopAudioBridge:
    """Async background runner capturing Teams Desktop loopback/mic and routing German TTS out."""

    def __init__(self, engine: LiveInterpreterEngine) -> None:
        self.engine = engine
        self._task: asyncio.Task[None] | None = None
        self._running = False
        self._segments = 0
        self._last_error: str | None = None
        self._input_name: str | None = None
        self._output_name: str | None = None

    def status(self) -> DesktopBridgeStatus:
        diag = inspect_audio_devices()
        return DesktopBridgeStatus(
            running=self._running,
            sounddevice_installed=diag.sounddevice_installed,
            virtual_cable_detected=diag.virtual_cable_detected,
            input_device=self._input_name or diag.recommended_teams_mic,
            output_device=self._output_name or diag.virtual_cable_name,
            captured_segments=self._segments,
            last_error=self._last_error,
        )

    async def start(self) -> DesktopBridgeStatus:
        if self._running:
            return self.status()
        diag = inspect_audio_devices()
        if not diag.sounddevice_installed:
            self._last_error = (
                "sounddevice is not installed (run `uv sync --extra desktop-audio` for Teams Desktop loopback)."
            )
            return self.status()

        self._last_error = None
        self._running = True
        self._task = asyncio.create_task(self._capture_loop())
        return self.status()

    async def stop(self) -> DesktopBridgeStatus:
        self._running = False
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        return self.status()

    async def _capture_loop(self) -> None:
        try:
            import sounddevice as sd  # type: ignore[import-not-found]
        except ImportError:
            self._running = False
            self._last_error = "sounddevice unavailable."
            return

        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=64)
        chunker = EnergyVadChunker(
            rms_threshold=self.engine.settings.vad_rms_threshold,
            silence_ms=float(self.engine.settings.vad_silence_ms),
            min_speech_ms=float(self.engine.settings.vad_min_speech_ms),
        )

        def callback(indata: object, _frames: int, _time_info: object, _status: object) -> None:
            raw = bytes(indata)  # type: ignore[arg-type]
            if not queue.full():
                loop.call_soon_threadsafe(queue.put_nowait, raw)

        try:
            with sd.RawInputStream(samplerate=16000, channels=1, dtype="int16", blocksize=1600, callback=callback):
                while self._running:
                    raw = await queue.get()
                    audio = DecodedAudio(
                        pcm_s16le=raw,
                        sample_rate=16000,
                        duration_ms=round((len(raw) / 2) / 16000 * 1000.0, 2),
                        rms=compute_pcm16_rms(raw),
                    )
                    res = chunker.push(audio)
                    if res.ready_segment is not None:
                        self._segments += 1
                        await self.engine.interpret_audio(res.ready_segment, speaker="client")
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._last_error = str(exc)
        finally:
            self._running = False
