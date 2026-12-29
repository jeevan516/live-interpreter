#!/bin/bash
# Registers (or removes) the Live Interpreter native messaging host for Chrome on macOS, for this user only.
# Lets the side panel start the interpreter server on demand. No admin rights; writes one JSON file.
#   bash scripts/mac/install_native_host.sh              # install
#   bash scripts/mac/install_native_host.sh --uninstall  # remove
set -euo pipefail

HOST_NAME="com.live_interpreter.host"
EXTENSION_ID="${EXTENSION_ID:-ngfaaeflagppjhidbcijijmpffaiohll}"
TARGET_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST="$TARGET_DIR/$HOST_NAME.json"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WRAPPER="$REPO_ROOT/native-host/live_interpreter_host.sh"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$MANIFEST"
  echo "Native host uninstalled."
  exit 0
fi

if [[ ! "$EXTENSION_ID" =~ ^[a-p]{32}$ ]]; then
  echo "Not a valid Chrome extension ID: $EXTENSION_ID" >&2
  exit 1
fi
[[ -f "$WRAPPER" ]] || { echo "Host wrapper not found: $WRAPPER" >&2; exit 1; }
chmod +x "$WRAPPER"
mkdir -p "$TARGET_DIR"
python3 - "$MANIFEST" "$WRAPPER" "$EXTENSION_ID" "$HOST_NAME" <<'PY'
import json, sys
manifest, wrapper, ext, name = sys.argv[1:5]
data = {
    "name": name,
    "description": "Starts the local Live Interpreter server on demand",
    "path": wrapper,
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{ext}/"],
}
with open(manifest, "w", encoding="utf-8") as fh:
    json.dump(data, fh, indent=2)
PY
echo "Installed native host '$HOST_NAME' for extension $EXTENSION_ID"
echo "  manifest: $MANIFEST"
echo "Reload the extension in chrome://extensions, then open the side panel: the server starts by itself."
