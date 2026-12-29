"""Native messaging host: command whitelist, start-once behaviour, framing."""

from __future__ import annotations

import importlib.util
import io
import json
import struct
import sys
from pathlib import Path

import pytest

_PATH = Path(__file__).resolve().parents[1] / "native-host" / "live_interpreter_host.py"
_spec = importlib.util.spec_from_file_location("live_interpreter_host", _PATH)
host = importlib.util.module_from_spec(_spec)  # type: ignore[arg-type]
sys.modules["live_interpreter_host"] = host
_spec.loader.exec_module(host)  # type: ignore[union-attr]


class Recorder:
    def __init__(self) -> None:
        self.launched: list[int] = []

    def __call__(self, port: int) -> None:
        self.launched.append(port)


def test_start_launches_when_down(tmp_path: Path) -> None:
    rec = Recorder()
    out = host.handle_message({"cmd": "start"}, is_up=lambda _: False, launch=rec, marker_dir=tmp_path)
    assert out["ok"] is True
    assert out["started"] is True
    assert out["starting"] is True
    assert rec.launched == [8765]


def test_start_does_nothing_when_already_up(tmp_path: Path) -> None:
    rec = Recorder()
    out = host.handle_message({"cmd": "start"}, is_up=lambda _: True, launch=rec, marker_dir=tmp_path)
    assert out == {"ok": True, "started": False, "up": True, "starting": False, "port": 8765}
    assert rec.launched == []


def test_second_start_while_loading_does_not_spawn_again(tmp_path: Path) -> None:
    rec = Recorder()
    clock = [1000.0]
    for _ in range(3):
        out = host.handle_message(
            {"cmd": "start"}, is_up=lambda _: False, launch=rec, now=lambda: clock[0], marker_dir=tmp_path
        )
    assert rec.launched == [8765]
    assert out["starting"] is True
    assert out["started"] is False


def test_start_is_allowed_again_after_grace_period(tmp_path: Path) -> None:
    rec = Recorder()
    host.handle_message({"cmd": "start"}, is_up=lambda _: False, launch=rec, marker_dir=tmp_path)
    marker = tmp_path / "server-8765.starting"
    old = marker.stat().st_mtime - 1000
    import os

    os.utime(marker, (old, old))
    host.handle_message({"cmd": "start"}, is_up=lambda _: False, launch=rec, marker_dir=tmp_path)
    assert rec.launched == [8765, 8765]


def test_status_reports_without_launching(tmp_path: Path) -> None:
    rec = Recorder()
    assert host.handle_message({"cmd": "status"}, is_up=lambda _: True, launch=rec, marker_dir=tmp_path)["up"] is True
    down = host.handle_message({"cmd": "status"}, is_up=lambda _: False, launch=rec, marker_dir=tmp_path)
    assert down["up"] is False
    assert rec.launched == []


@pytest.mark.parametrize(
    "bad",
    [
        {"cmd": "exec", "args": ["calc.exe"]},
        {"cmd": "shell", "command": "whoami"},
        {"cmd": "START"},
        {"cmd": ["start"]},
        {"cmd": None},
        {},
        {"command": "start"},
        "start",
        ["start"],
        None,
        42,
    ],
)
def test_unknown_commands_are_refused_and_never_run(bad: object, tmp_path: Path) -> None:
    rec = Recorder()
    out = host.handle_message(bad, is_up=lambda _: False, launch=rec, marker_dir=tmp_path)
    assert out["ok"] is False
    assert rec.launched == []
    assert list(tmp_path.iterdir()) == []


def test_extra_fields_cannot_change_the_command(tmp_path: Path) -> None:
    rec = Recorder()
    host.handle_message(
        {"cmd": "start", "argv": ["cmd", "/c", "calc"], "cwd": "C:/", "env": {"X": "1"}},
        is_up=lambda _: False,
        launch=rec,
        marker_dir=tmp_path,
    )
    assert rec.launched == [8765]  # only the port is taken from a message


@pytest.mark.parametrize(
    ("given", "expected"), [(8767, 8767), (80, 8765), (70000, 8765), ("8767", 8765), (True, 8765), (None, 8765)]
)
def test_port_is_validated(given: object, expected: int) -> None:
    assert host.valid_port(given) == expected


def test_launch_failure_is_reported(tmp_path: Path) -> None:
    def fail(_: int) -> None:
        raise FileNotFoundError("uv was not found")

    out = host.handle_message({"cmd": "start"}, is_up=lambda _: False, launch=fail, marker_dir=tmp_path)
    assert out == {"ok": False, "error": "uv was not found"}
    assert list(tmp_path.iterdir()) == []


def test_server_command_is_fixed() -> None:
    assert host.SERVER_ARGS == ["run", "--extra", "local-ml", "--extra", "local-mt", "python", "-m", "live_interpreter"]


def test_framing_roundtrip() -> None:
    payload = {"cmd": "status", "port": 8767}
    raw = json.dumps(payload).encode()
    stream = io.BytesIO(struct.pack("<I", len(raw)) + raw)
    assert host.read_message(stream) == payload
    assert host.read_message(io.BytesIO(b"")) is None
    out = io.BytesIO()
    host.write_message(out, {"ok": True})
    data = out.getvalue()
    assert struct.unpack("<I", data[:4])[0] == len(data) - 4
    assert json.loads(data[4:]) == {"ok": True}


def test_oversized_or_garbage_frames_become_empty_message() -> None:
    assert host.read_message(io.BytesIO(struct.pack("<I", 5_000_000) + b"x")) == {}
    assert host.read_message(io.BytesIO(struct.pack("<I", 3) + b"\xff\xfe\xfd")) == {}
    assert host.read_message(io.BytesIO(struct.pack("<I", 4) + b"nope")) == {}


def test_manifest_has_fixed_id_and_native_messaging() -> None:
    import base64
    import hashlib

    root = Path(__file__).resolve().parents[1]
    manifest = json.loads((root / "chrome-extension" / "manifest.json").read_text(encoding="utf-8"))
    assert "nativeMessaging" in manifest["permissions"]
    digest = hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()[:32]
    ext_id = "".join(chr(ord("a") + int(c, 16)) for c in digest)
    script = (root / "scripts" / "install_native_host.ps1").read_text(encoding="utf-8")
    assert f"'{ext_id}'" in script
    assert ext_id == "ngfaaeflagppjhidbcijijmpffaiohll"


def test_find_uv_finds_homebrew_uv_when_path_is_minimal(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Chrome on macOS starts the host with PATH=/usr/bin:/bin, so `which uv` fails.
    brew_uv = tmp_path / "opt" / "homebrew" / "bin" / "uv"
    brew_uv.parent.mkdir(parents=True)
    brew_uv.write_text("")
    monkeypatch.setattr(host.shutil, "which", lambda _name: None)
    monkeypatch.setattr(host.Path, "home", lambda: tmp_path / "home")
    monkeypatch.setattr(host, "POSIX_UV_DIRS", (brew_uv.parent,))
    assert host.find_uv() == str(brew_uv)


def test_find_uv_finds_user_local_uv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "home"
    local_uv = home / ".local" / "bin" / "uv"
    local_uv.parent.mkdir(parents=True)
    local_uv.write_text("")
    monkeypatch.setattr(host.shutil, "which", lambda _name: None)
    monkeypatch.setattr(host.Path, "home", lambda: home)
    monkeypatch.setattr(host, "POSIX_UV_DIRS", ())
    assert host.find_uv() == str(local_uv)
