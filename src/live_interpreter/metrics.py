"""Prometheus instrumentation for Live Interpreter latency and reliability."""

from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest


class InterpreterMetrics:
    """Isolated Prometheus metrics registry per service instance."""

    def __init__(self) -> None:
        self.registry = CollectorRegistry()
        self.turns_total = Counter(
            "interpreter_turns_total",
            "Completed translation turns grouped by direction, provider, and formality",
            labelnames=("direction", "provider", "formality"),
            registry=self.registry,
        )
        self.echo_suppressed_total = Counter(
            "interpreter_echo_suppressed_total",
            "Audio frames or turns suppressed by the half-duplex echo gate",
            labelnames=("reason",),
            registry=self.registry,
        )
        self.glossary_hits_total = Counter(
            "interpreter_glossary_hits_total",
            "Corporate/Denglisch glossary term hits applied during translation",
            registry=self.registry,
        )
        self.turn_latency_ms = Histogram(
            "interpreter_turn_latency_ms",
            "End-to-end turn processing latency in milliseconds",
            buckets=(25, 50, 100, 200, 400, 800, 1200, 2500),
            registry=self.registry,
        )
        self.active_sessions = Gauge(
            "interpreter_active_sessions",
            "Active WebSocket call sessions",
            registry=self.registry,
        )

    def render(self) -> bytes:
        return generate_latest(self.registry)
