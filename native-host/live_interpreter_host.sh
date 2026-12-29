#!/bin/bash
# Chrome (macOS/Linux) starts this wrapper; it runs the stdlib-only host with python3.
# Chrome gives a minimal PATH, so add the usual install places first.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin"
exec python3 "$(cd "$(dirname "$0")" && pwd)/live_interpreter_host.py"
