"""Lossless, filesystem-safe storage key mapping for WebSocket session IDs."""

from __future__ import annotations

import hashlib
import re
from typing import Any

SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
_PLAIN_SESSION_STORAGE_KEY = re.compile(r"^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$")
_STORAGE_KEY_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,160}$")
_WINDOWS_RESERVED_NAMES = frozenset({
    "con",
    "prn",
    "aux",
    "nul",
    *(f"com{i}" for i in range(1, 10)),
    *(f"lpt{i}" for i in range(1, 10)),
})


def session_storage_key(session_id: str) -> str:
    """Lossless, case-insensitive-FS-safe storage key for a session ID.

    Ordinary lowercase IDs (e.g. ``session_<hex>``, ``r51-replay-a``,
    ``shared``) map identically to preserve existing on-disk files.
    IDs with leading/trailing underscores or dashes, uppercase letters,
    non-ASCII/special characters, empty strings, or Windows device names
    are losslessly encoded under the disjoint ``__s1_``/``__s2_`` prefix.
    """
    raw = str(session_id or "")
    if (
        raw
        and len(raw) <= 64
        and _PLAIN_SESSION_STORAGE_KEY.fullmatch(raw) is not None
        and raw not in _WINDOWS_RESERVED_NAMES
    ):
        return raw
    encoded = raw.encode("utf-8").hex()
    if len(encoded) <= 128:
        return f"__s1_{encoded}"
    return f"__s2_{hashlib.sha256(raw.encode('utf-8')).hexdigest()}"


def is_valid_session_storage_key(value: Any) -> bool:
    """Return True when ``value`` is a single safe path-segment storage key."""
    return isinstance(value, str) and _STORAGE_KEY_PATTERN.fullmatch(value) is not None
