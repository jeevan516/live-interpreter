"""Audio device discovery and Virtual Cable readiness checks for MS Teams Desktop & Chrome."""

from __future__ import annotations

import platform
from dataclasses import dataclass, field


@dataclass(frozen=True)
class AudioDeviceInfo:
    index: int
    name: str
    max_input_channels: int
    max_output_channels: int
    default_samplerate: float
    is_virtual_cable: bool = False
    is_loopback_candidate: bool = False


@dataclass
class AudioDiagnostics:
    os_name: str
    sounddevice_installed: bool
    virtual_cable_detected: bool
    virtual_cable_name: str | None
    recommended_teams_mic: str | None
    recommended_headphones: str | None
    setup_steps: list[str] = field(default_factory=list)
    devices: list[AudioDeviceInfo] = field(default_factory=list)


def _is_virtual_device(name: str) -> bool:
    low = name.lower()
    return any(
        token in low for token in ("cable input", "cable output", "vb-audio", "blackhole", "voicemeeter", "virtual")
    )


def _is_loopback_device(name: str) -> bool:
    low = name.lower()
    return any(token in low for token in ("stereo mix", "wasapi", "loopback", "cable output", "monitor"))


def inspect_audio_devices() -> AudioDiagnostics:
    """Inspect local audio devices cleanly without failing when optional drivers are absent."""
    sys_name = platform.system()
    try:
        import sounddevice as sd  # type: ignore[import-not-found]
    except ImportError:
        return AudioDiagnostics(
            os_name=sys_name,
            sounddevice_installed=False,
            virtual_cable_detected=False,
            virtual_cable_name=None,
            recommended_teams_mic=None,
            recommended_headphones=None,
            setup_steps=[
                "Browser Chrome Extension mode works immediately with zero extra audio drivers.",
                "For MS Teams Desktop app: install VB-Audio Virtual Cable (Windows) or BlackHole 2ch (macOS).",
                "Optional local desktop audio bridge: run `uv sync --extra desktop-audio`.",
            ],
        )

    raw_devices = sd.query_devices()
    devices: list[AudioDeviceInfo] = []
    virtual_name: str | None = None
    teams_mic: str | None = None
    headphones: str | None = None

    for idx, dev in enumerate(raw_devices):
        name = str(dev.get("name", f"Device {idx}"))
        in_ch = int(dev.get("max_input_channels", 0))
        out_ch = int(dev.get("max_output_channels", 0))
        sr = float(dev.get("default_samplerate", 48000.0))
        is_vc = _is_virtual_device(name)
        is_lb = _is_loopback_device(name)

        if is_vc and out_ch > 0 and virtual_name is None:
            virtual_name = name
        if is_vc and in_ch > 0 and teams_mic is None:
            teams_mic = name
        if (
            not is_vc
            and out_ch > 0
            and headphones is None
            and any(k in name.lower() for k in ("headphone", "headset", "earphone", "realtek", "airpods", "speakers"))
        ):
            headphones = name

        devices.append(
            AudioDeviceInfo(
                index=idx,
                name=name,
                max_input_channels=in_ch,
                max_output_channels=out_ch,
                default_samplerate=sr,
                is_virtual_cable=is_vc,
                is_loopback_candidate=is_lb,
            )
        )

    steps: list[str] = []
    if virtual_name:
        steps.append(f"Route translated EN->DE TTS output to '{virtual_name}'.")
        if teams_mic:
            steps.append(f"In Microsoft Teams Desktop Settings -> Devices, set Microphone to '{teams_mic}'.")
        steps.append("Wear headphones for DE->EN playback to avoid acoustic feedback loops.")
    else:
        steps = [
            "No virtual audio cable detected yet (Chrome Extension WebRTC mic shim still works directly).",
            (
                "For MS Teams Desktop app outbound EN->DE voice: "
                "install VB-Audio Virtual Cable, then restart this service."
            ),
        ]

    return AudioDiagnostics(
        os_name=sys_name,
        sounddevice_installed=True,
        virtual_cable_detected=virtual_name is not None,
        virtual_cable_name=virtual_name,
        recommended_teams_mic=teams_mic,
        recommended_headphones=headphones,
        setup_steps=steps,
        devices=devices,
    )
