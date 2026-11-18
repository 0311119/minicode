"""Desktop message origins derived from their original attributed input."""
from __future__ import annotations

import re
from dataclasses import dataclass


_CODEX_DELEGATION = re.compile(
    r"^<codex_delegation>\s*<source_thread_id>([^<]*)</source_thread_id>\s*"
    r"<input>([\s\S]*)</input>\s*</codex_delegation>$"
)


@dataclass(frozen=True, slots=True)
class CodexDelegation:
    source_thread_id: str
    input: str


def _decode_delegation_text(value: str) -> str:
    return value.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")


def parse_codex_delegation(content: str) -> CodexDelegation | None:
    """Parse the native ordinary-chat wrapper (EMCu / desktop host 83237)."""
    match = _CODEX_DELEGATION.fullmatch(content.strip())
    if match is None or "<" in match[2]:
        return None
    return CodexDelegation(
        source_thread_id=_decode_delegation_text(match[1].strip()),
        input=_decode_delegation_text(match[2].strip()),
    )
