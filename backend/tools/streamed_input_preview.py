"""Optional consumers of cumulative provider tool-input snapshots."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
import re
import time
from typing import Any

from pydantic_core import from_json


_STRING_MARKERS = re.compile(r'["\\]')


@dataclass(slots=True)
class StreamedInputPreviewConsumer:
    hook: Callable[..., dict[str, Any]]
    context: Any | None = None
    parse_partial_strings: bool = False
    throttle_seconds: float = 0.25
    _arguments: str = field(default="", init=False)
    _prior: dict[str, Any] | None = field(default=None, init=False)
    _in_string: bool = field(default=False, init=False)
    _escaped: bool = field(default=False, init=False)
    _last_partial_parse_at: float = field(default=0.0, init=False)

    def consume(self, arguments: str) -> dict[str, Any] | None:
        if arguments == self._arguments:
            return None
        if arguments.startswith(self._arguments):
            start = len(self._arguments)
        else:
            # Provider snapshots can replace a prefix. Start the string scan
            # from that snapshot while keeping the tool's last published state.
            start = 0
            self._in_string = self._escaped = False
            self._last_partial_parse_at = 0.0
        self._arguments = arguments
        changed = self._advance(arguments, start)
        allow_partial: bool | str = True
        if not changed:
            if not self.parse_partial_strings:
                return None
            new_slice = arguments[start:]
            if "\n" not in new_slice and "\\n" not in new_slice:
                return None
            now = time.monotonic()
            if self._last_partial_parse_at > 0.0 and (now - self._last_partial_parse_at) < self.throttle_seconds:
                return None
            self._last_partial_parse_at = now
            allow_partial = "trailing-strings"
        elif self.parse_partial_strings:
            self._last_partial_parse_at = time.monotonic()
            allow_partial = "trailing-strings"
        try:
            parsed = from_json(arguments, allow_partial=allow_partial)
        except ValueError:
            parsed = {}
        return self._update(parsed) if isinstance(parsed, dict) else None

    def _advance(self, arguments: str, start: int) -> bool:
        # allow_partial=True omits an unfinished JSON string. Its interior
        # cannot change the parsed preview, so scan only new quote/escape
        # boundaries and let pydantic remain the parser when a value can change.
        changed = False
        cursor = start
        if self._escaped:
            cursor += 1
            self._escaped = False
        for marker in _STRING_MARKERS.finditer(arguments, cursor):
            offset = marker.start()
            if offset < cursor:
                continue
            if not self._in_string and offset > cursor:
                changed |= not arguments[cursor:offset].isspace()
            if marker.group() == "\\" and self._in_string:
                cursor = offset + 2
                self._escaped = cursor > len(arguments)
                continue
            if marker.group() == '"':
                changed |= self._in_string
                self._in_string = not self._in_string
            else:
                changed = True
            cursor = offset + 1
        if not self._in_string and cursor < len(arguments):
            changed |= not arguments[cursor:].isspace()
        return changed

    def _update(self, arguments: dict[str, Any]) -> dict[str, Any] | None:
        preview = self.hook(arguments, context=self.context, prior=self._prior)
        if preview and preview != self._prior:
            self._prior = preview
            return preview
        return None

    def finish(self, arguments: dict[str, Any]) -> dict[str, Any] | None:
        """Publish the committed arguments without parsing another snapshot."""
        return self._update(arguments)
