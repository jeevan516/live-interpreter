"""Chrome native messaging host for Live Interpreter (standard library only).

The extension asks this host to start the local server on demand, so nothing has to run all day.
Only two commands exist: "start" and "status". Anything else is refused and nothing else is ever executed.
Protocol: each message is a 4-byte little-endian length followed by UTF-8 JSON, on stdin and stdout.
"""

from __future__ import annotations

import http.client
import json
import os
import shutil
import struct
import subprocess  # noqa: S404 - used only to start the fixed server command
import sys
import time
from collections.abc import Callable
from pathlib import Path

ALLOWED_COMMANDS = ("start", "status")
DEFAULT_PORT = 8765
HOST = "127.0.0.1"
# a second "start" while models are still loading must not spawn a second server
STARTING_GRACE_S = 90.0
# The server command is fixed here and never built from a message.
SERVER_ARGS = ["run", "--extra", "local-ml", "--extra", "local-mt", "python", "-m", "live_interpreter"]

POSIX_UV_DIRS: tuple[Path, ...] = (Path("/opt/homebrew/bin"), Path("/usr/local/bin"))

REPO_ROOT = Path(__file__).resolve().parent.parent
LOG_DIR = REPO_ROOT / "logs"


def valid_port(value: object) -> int:
    """Return a safe port number; anything odd falls back to the default."""
    if isinstance(value, bool) or not isinstance(value, int):
        return DEFAULT_PORT
    return value if 1024 <= value <= 65535 else DEFAULT_PORT


def server_is_up(port: int, timeout: float = 0.8) -> bool:
    conn = http.client.HTTPConnection(HOST, port, timeout=timeout)
    try:
        conn.request("GET", "/health")
        resp = conn.getresponse()
        resp.read()
        return resp.status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def find_uv() -> str | None:
    found = shutil.which("uv")
    if found:
        return found
    home = Path.home()
    # Chrome on macOS starts the host with a minimal PATH, so also look where Homebrew and the uv installer put it.
    candidates = [home / ".local" / "bin" / "uv.exe", home / ".cargo" / "bin" / "uv.exe"]
    candidates += [home / ".local" / "bin" / "uv", home / ".cargo" / "bin" / "uv"]
    candidates += [Path(d) / "uv" for d in POSIX_UV_DIRS]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    links = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Links" / "uv.exe"
    return str(links) if links.is_file() else None


def launch_server(port: int) -> None:
    """Start the server detached and hidden; its output goes to logs/native-host-server.log."""
    uv = find_uv()
    if uv is None:
        raise FileNotFoundError("uv was not found. Install uv (https://docs.astral.sh/uv/) and try again.")
    LOG_DIR.mkdir(exist_ok=True)
    env = {**os.environ, "INTERPRETER_PORT": str(port), "PYTHONUTF8": "1"}
    flags = 0
    if sys.platform == "win32":
        flags = (
            subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
        )
    with open(LOG_DIR / "native-host-server.log", "ab") as log:  # noqa: PTH123
        subprocess.Popen(  # noqa: S603 - fixed argument list, no message content
            [uv, *SERVER_ARGS],
            cwd=str(REPO_ROOT),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            creationflags=flags,
            close_fds=True,
            # own session on macOS/Linux, so the server keeps running when Chrome ends the host process
            start_new_session=sys.platform != "win32",
        )


def _marker(port: int) -> Path:
    return LOG_DIR / f"server-{port}.starting"


def handle_message(
    msg: object,
    *,
    is_up: Callable[[int], bool] = server_is_up,
    launch: Callable[[int], None] = launch_server,
    now: Callable[[], float] = time.time,
    marker_dir: Path | None = None,
) -> dict[str, object]:
    """Pure request handler (injected helpers make it testable without starting anything)."""
    if not isinstance(msg, dict):
        return {"ok": False, "error": "message must be a JSON object"}
    cmd = msg.get("cmd")
    if cmd not in ALLOWED_COMMANDS:
        return {"ok": False, "error": "unknown command"}
    port = valid_port(msg.get("port"))
    up = is_up(port)
    marker = (marker_dir or LOG_DIR) / f"server-{port}.starting"
    if cmd == "status":
        starting = (not up) and marker.is_file() and now() - marker.stat().st_mtime < STARTING_GRACE_S
        return {"ok": True, "up": up, "starting": bool(starting), "port": port}
    # cmd == "start"
    if up:
        return {"ok": True, "started": False, "up": True, "starting": False, "port": port}
    if marker.is_file() and now() - marker.stat().st_mtime < STARTING_GRACE_S:
        return {"ok": True, "started": False, "up": False, "starting": True, "port": port}
    try:
        launch(port)
    except (OSError, ValueError) as exc:
        return {"ok": False, "error": str(exc)}
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(str(int(now())), encoding="utf-8")
    return {"ok": True, "started": True, "up": False, "starting": True, "port": port}


def read_message(stream) -> object | None:  # type: ignore[no-untyped-def]
    header = stream.read(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("<I", header)
    if length > 1_000_000:
        return {}
    try:
        return json.loads(stream.read(length).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}


def write_message(stream, payload: dict[str, object]) -> None:  # type: ignore[no-untyped-def]
    data = json.dumps(payload).encode("utf-8")
    stream.write(struct.pack("<I", len(data)) + data)
    stream.flush()


def main() -> int:
    if sys.platform == "win32":
        import msvcrt

        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)  # type: ignore[attr-defined]
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)  # type: ignore[attr-defined]
    msg = read_message(sys.stdin.buffer)
    if msg is None:
        return 0
    write_message(sys.stdout.buffer, handle_message(msg))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
