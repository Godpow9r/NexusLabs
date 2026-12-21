"""Nexus Copilot provider boundary (read-only).

No external AI provider is configured in this build. This module defines the
small interface a future provider must implement and the honest fallback used
today: it never generates an answer, and it never modifies data.

A future provider must:
- receive only the question and the authorised context bits passed to respond()
- return text only (no tool calls, no file writes, no shell commands)
- keep API keys on the server, never in the browser
"""

from __future__ import annotations

from typing import Protocol

MAX_CONTEXT_BITS = 60
MAX_BIT_CHARS = 300


class CopilotProvider(Protocol):
    name: str
    configured: bool
    read_only: bool

    def respond(
        self, question: str, context_bits: list[str], sources: list[dict]
    ) -> str: ...


class UnconfiguredProvider:
    """Read-only fallback. It lists authorised context; it does not answer as AI."""

    name = "unconfigured"
    configured = False
    read_only = True

    def respond(self, question: str, context_bits: list[str], sources: list[dict]) -> str:
        headline = (
            "Nexus Copilot is a read-only assistant in this release. "
            "No external AI provider is configured, so no generated answer is produced. "
        )
        if not sources:
            return headline + "It can only use authorized context you select."
        used = (
            "; ".join(bit[:MAX_BIT_CHARS] for bit in context_bits[:MAX_CONTEXT_BITS])
            if context_bits
            else "no context items"
        )
        return (
            headline
            + "It used only the authorized context you selected. Found: "
            + "; ".join(f"{source['type']} '{source['id']}'" for source in sources)
            + ". Used context: "
            + used
            + "."
        )


def get_provider() -> CopilotProvider:
    """Return the configured provider. Only the honest fallback exists today."""
    return UnconfiguredProvider()
