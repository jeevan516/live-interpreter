#!/bin/bash
# Starts the local answer model (Qwen 2.5 7B via llama.cpp) and its Ollama-compatible bridge at login, on macOS.
# Two per-user login agents in ~/Library/LaunchAgents, restarted by launchd if they stop. Both listen on 127.0.0.1 only.
#   bash scripts/mac/install_autostart.sh              # install and start now
#   bash scripts/mac/install_autostart.sh --uninstall  # stop and remove
# Qwen needs about 5 GB of memory while it runs; uninstall if the Mac gets slow.
set -euo pipefail

LAUNCHCTL="${LAUNCHCTL:-launchctl}"
AGENTS="$HOME/Library/LaunchAgents"
QWEN_LABEL="local.liveinterpreter.qwen"
BRIDGE_LABEL="local.liveinterpreter.bridge"
QWEN_PORT="${QWEN_PORT:-12437}"
BRIDGE_PORT="${BRIDGE_PORT:-11435}"
QWEN_MODEL="${QWEN_MODEL:-Qwen/Qwen2.5-7B-Instruct-GGUF:Q4_K_M}"
QWEN_ALIAS="qwen2.5:7b-instruct"
LLM_WEBSERVICE="${LLM_WEBSERVICE:-$HOME/Projects/llm-webservice}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LOG_DIR="$REPO_ROOT/logs"
DOMAIN="gui/$(id -u)"

unload() { "$LAUNCHCTL" bootout "$DOMAIN/$1" >/dev/null 2>&1 || true; }

if [[ "${1:-}" == "--uninstall" ]]; then
  for label in "$QWEN_LABEL" "$BRIDGE_LABEL"; do
    unload "$label"
    rm -f "$AGENTS/$label.plist"
  done
  echo "Autostart removed. Qwen and the bridge are stopped."
  exit 0
fi

find_bin() {
  local name="$1" dir
  if command -v "$name" >/dev/null 2>&1; then command -v "$name"; return; fi
  for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
    [[ -x "$dir/$name" ]] && { echo "$dir/$name"; return; }
  done
  echo "$name"  # left for launchd to report; the installer still writes the agent
}
LLAMA_SERVER="$(find_bin llama-server)"
UV="$(find_bin uv)"
PATH_VALUE="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin"

mkdir -p "$AGENTS" "$LOG_DIR"

python3 - "$AGENTS" "$QWEN_LABEL" "$BRIDGE_LABEL" "$LLAMA_SERVER" "$UV" "$QWEN_MODEL" "$QWEN_ALIAS" \
  "$QWEN_PORT" "$BRIDGE_PORT" "$LLM_WEBSERVICE" "$LOG_DIR" "$PATH_VALUE" "$HOME" <<'PY'
import plistlib, sys
from pathlib import Path
(agents, qlabel, blabel, llama, uv, model, alias, qport, bport, websvc, logs, path, home) = sys.argv[1:14]
env = {"PATH": path, "HOME": home}
qwen = {
    "Label": qlabel,
    "ProgramArguments": [llama, "-hf", model, "--host", "127.0.0.1", "--port", qport,
                         "-c", "4096", "--alias", alias, "--jinja"],
    "EnvironmentVariables": env,
    "RunAtLoad": True,
    "KeepAlive": {"SuccessfulExit": False},
    "ThrottleInterval": 30,
    "ProcessType": "Background",
    "StandardOutPath": f"{logs}/qwen.log",
    "StandardErrorPath": f"{logs}/qwen.log",
}
bridge = {
    "Label": blabel,
    "ProgramArguments": [uv, "run", "uvicorn", "tools.ollama_bridge:app", "--host", "127.0.0.1", "--port", bport],
    "WorkingDirectory": websvc,
    "EnvironmentVariables": {**env, "BRIDGE_CHAT_URL": f"http://127.0.0.1:{qport}"},
    "RunAtLoad": True,
    "KeepAlive": {"SuccessfulExit": False},
    "ThrottleInterval": 30,
    "ProcessType": "Background",
    "StandardOutPath": f"{logs}/bridge.log",
    "StandardErrorPath": f"{logs}/bridge.log",
}
for label, data in ((qlabel, qwen), (blabel, bridge)):
    (Path(agents) / f"{label}.plist").write_bytes(plistlib.dumps(data))
PY

for label in "$QWEN_LABEL" "$BRIDGE_LABEL"; do
  unload "$label"
  "$LAUNCHCTL" bootstrap "$DOMAIN" "$AGENTS/$label.plist"
done

echo "Autostart installed: Qwen on 127.0.0.1:$QWEN_PORT, bridge on 127.0.0.1:$BRIDGE_PORT (starts at every login)."
echo "Logs: $LOG_DIR/qwen.log and $LOG_DIR/bridge.log"
echo "Check: curl -s http://127.0.0.1:8765/api/local-llm/status  (with the interpreter running)"
