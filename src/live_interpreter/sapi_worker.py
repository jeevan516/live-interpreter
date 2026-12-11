"""Long-lived Windows SAPI synthesizer process.

Starting PowerShell and loading System.Speech costs several seconds per call on a typical machine. This keeps one
PowerShell process alive (voices loaded once) and talks to it line by line, so repeated speech takes well under a
second after the first warm-up.
"""

from __future__ import annotations

import base64
import json
import os
import queue
import subprocess
import tempfile
import threading
from pathlib import Path

_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$bits = [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen
$chan = [System.Speech.AudioFormat.AudioChannel]::Mono
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, $bits, $chan)
$voices = @{}
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  try {
    $req = $line | ConvertFrom-Json
    $c = [string]$req.culture
    if (-not $voices.ContainsKey($c)) {
      $v = $s.GetInstalledVoices() | Where-Object {
        $_.Enabled -and $_.VoiceInfo.Culture.Name.StartsWith($c)
      } | Select-Object -First 1
      if ($v) { $voices[$c] = $v.VoiceInfo.Name } else { $voices[$c] = '' }
    }
    if ($voices[$c]) { $s.SelectVoice($voices[$c]) }
    $s.SetOutputToWaveFile([string]$req.out, $fmt)
    $s.Speak([string]$req.text)
    $s.SetOutputToNull()
    [Console]::Out.WriteLine('OK')
  } catch {
    [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace("`n", ' '))
  }
  [Console]::Out.Flush()
}
"""


class SapiWorker:
    """Thread-safe wrapper; `synth` blocks, so call it via asyncio.to_thread."""

    def __init__(self, ps_bin: str, startup_timeout: float = 30.0, speak_timeout: float = 20.0) -> None:
        self.ps_bin = ps_bin
        self.startup_timeout = startup_timeout
        self.speak_timeout = speak_timeout
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._lines: queue.Queue[str | None] = queue.Queue()

    def _reader(self, proc: subprocess.Popen[str]) -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            self._lines.put(line.strip())
        self._lines.put(None)

    def _start(self) -> bool:
        encoded = base64.b64encode(_SCRIPT.encode("utf-16-le")).decode("ascii")
        try:
            proc = subprocess.Popen(  # noqa: S603
                [self.ps_bin, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
            )
        except OSError:
            return False
        self._lines = queue.Queue()
        threading.Thread(target=self._reader, args=(proc,), daemon=True).start()
        try:
            first = self._lines.get(timeout=self.startup_timeout)
        except queue.Empty:
            first = None
        if first != "READY":
            proc.kill()
            return False
        self._proc = proc
        return True

    def warm_up(self) -> bool:
        with self._lock:
            return self._ensure()

    def _ensure(self) -> bool:
        if self._proc is not None and self._proc.poll() is None:
            return True
        self._proc = None
        return self._start()

    def synth(self, text: str, culture: str) -> bytes | None:
        with self._lock:
            if not self._ensure() or self._proc is None or self._proc.stdin is None:
                return None
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                out_path = Path(tmp.name)
            try:
                req = json.dumps({"text": text[:600], "culture": culture, "out": str(out_path)})  # ascii-escaped
                try:
                    self._proc.stdin.write(req + "\n")
                    self._proc.stdin.flush()
                    reply = self._lines.get(timeout=self.speak_timeout)
                except (OSError, queue.Empty):
                    self._kill()
                    return None
                if reply != "OK":
                    if reply is None:
                        self._kill()
                    return None
                raw = out_path.read_bytes() if out_path.is_file() else b""
                return raw if len(raw) > 44 else None
            finally:
                out_path.unlink(missing_ok=True)

    def _kill(self) -> None:
        if self._proc is not None:
            try:
                self._proc.kill()
            except OSError:
                pass
        self._proc = None

    def close(self) -> None:
        with self._lock:
            self._kill()


def default_ps() -> str | None:
    import shutil

    return shutil.which("powershell") or (shutil.which("pwsh") if os.name == "nt" else None)
