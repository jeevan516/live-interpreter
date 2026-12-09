"""CLI entrypoint for running the local Live Interpreter server."""

from __future__ import annotations

import uvicorn

from .config import Settings


def main() -> None:
    cfg = Settings()
    uvicorn.run(
        "live_interpreter.api:app",
        host=cfg.interpreter_host,
        port=cfg.interpreter_port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
