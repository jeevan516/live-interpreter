"""macOS installers: login agents for the local model and the Chrome native host manifest."""

from __future__ import annotations

import json
import os
import plistlib
import subprocess  # noqa: S404 - runs the repo's own scripts
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAC = ROOT / "scripts" / "mac"

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="bash scripts for macOS")


def _run(script: str, home: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "HOME": str(home), "LAUNCHCTL": "true"}  # never touch the real launchd in tests
    return subprocess.run(  # noqa: S603
        ["/bin/bash", str(MAC / script), *args], env=env, text=True, capture_output=True, check=False
    )


def test_autostart_writes_two_valid_login_agents(tmp_path: Path) -> None:
    res = _run("install_autostart.sh", tmp_path)
    assert res.returncode == 0, res.stderr
    agents = tmp_path / "Library" / "LaunchAgents"
    qwen = plistlib.loads((agents / "local.liveinterpreter.qwen.plist").read_bytes())
    bridge = plistlib.loads((agents / "local.liveinterpreter.bridge.plist").read_bytes())
    assert qwen["RunAtLoad"] is True and bridge["RunAtLoad"] is True
    assert qwen["KeepAlive"] and bridge["KeepAlive"]
    args = qwen["ProgramArguments"]
    assert "--host" in args and args[args.index("--host") + 1] == "127.0.0.1"  # loopback only
    assert args[args.index("--port") + 1] == "12437"
    assert "qwen2.5:7b-instruct" in args
    assert bridge["EnvironmentVariables"]["BRIDGE_CHAT_URL"] == "http://127.0.0.1:12437"
    assert "127.0.0.1" in bridge["ProgramArguments"] and "11435" in bridge["ProgramArguments"]


def test_autostart_uninstall_removes_agents(tmp_path: Path) -> None:
    assert _run("install_autostart.sh", tmp_path).returncode == 0
    res = _run("install_autostart.sh", tmp_path, "--uninstall")
    assert res.returncode == 0, res.stderr
    assert not list((tmp_path / "Library" / "LaunchAgents").glob("local.liveinterpreter.*"))


def test_native_host_manifest_points_at_wrapper_for_fixed_extension(tmp_path: Path) -> None:
    res = _run("install_native_host.sh", tmp_path)
    assert res.returncode == 0, res.stderr
    path = tmp_path / "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.live_interpreter.host.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    assert manifest["name"] == "com.live_interpreter.host"
    assert manifest["type"] == "stdio"
    assert manifest["allowed_origins"] == ["chrome-extension://ngfaaeflagppjhidbcijijmpffaiohll/"]
    wrapper = Path(manifest["path"])
    assert wrapper == ROOT / "native-host" / "live_interpreter_host.sh"
    assert os.access(wrapper, os.X_OK)


def test_native_host_uninstall_removes_manifest(tmp_path: Path) -> None:
    assert _run("install_native_host.sh", tmp_path).returncode == 0
    assert _run("install_native_host.sh", tmp_path, "--uninstall").returncode == 0
    assert not list((tmp_path / "Library/Application Support/Google/Chrome/NativeMessagingHosts").glob("*.json"))
