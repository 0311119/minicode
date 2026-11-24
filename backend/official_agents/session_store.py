"""Durable native-session bindings, scoped to the conversation store.

These contain identifiers only. Authentication remains with each official agent.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from backend.atomic_io import atomic_write_text, file_mutation_locks


class OfficialSessionStore:
    def __init__(self, repository):
        self.repository = repository
        self.root = Path(repository.storage_root) / ".official-agents"

    def _path(self, conversation_id: str) -> Path:
        return self.root / (hashlib.sha256(conversation_id.encode()).hexdigest() + ".json")

    def get(self, conversation_id: str) -> dict[str, Any] | None:
        path = self._path(conversation_id)
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        if not isinstance(data, dict) or data.get("conversation_id") != conversation_id:
            raise ValueError("Official agent session binding is corrupt")
        return data

    def bind(self, conversation_id: str, *, connection_id: str, provider: str, label: str, model: str, reasoning_effort: str | None = None):
        path = self._path(conversation_id)
        with file_mutation_locks([path]):
            if self.get(conversation_id) is not None:
                raise ValueError("Conversation already belongs to an official agent")
            self._save(path, {"conversation_id": conversation_id, "connection_id": connection_id,
                "provider": provider, "label": label, "model": model, "native_session_id": "",
                **({"reasoning_effort": reasoning_effort} if reasoning_effort is not None else {})})

    def update(self, conversation_id: str, **changes):
        if set(changes) - {"model", "native_session_id", "reasoning_effort"}:
            raise ValueError("Official agent identity cannot be changed on an existing conversation")
        path = self._path(conversation_id)
        with file_mutation_locks([path]):
            data = self.get(conversation_id)
            if data is None:
                raise ValueError("Official agent session does not exist")
            updated = {**data, **changes}
            if updated.get("reasoning_effort") is None:
                updated.pop("reasoning_effort", None)
            self._save(path, updated)

    def rebind(
        self,
        conversation_id: str,
        *,
        connection_id: str,
        provider: str,
        label: str,
        model: str,
        reasoning_effort: str | None = None,
    ):
        """Replace or attach an official account binding, resetting native thread continuity."""
        path = self._path(conversation_id)
        with file_mutation_locks([path]):
            payload = {
                "conversation_id": conversation_id,
                "connection_id": connection_id,
                "provider": provider,
                "label": label,
                "model": model,
                "native_session_id": "",
                **({"reasoning_effort": reasoning_effort} if reasoning_effort is not None else {}),
            }
            self._save(path, payload)
            return payload

    def clone(self, source_id: str, destination_id: str):
        source, destination = self._path(source_id), self._path(destination_id)
        with file_mutation_locks([source, destination]):
            binding = self.get(source_id)
            if binding is not None:
                # A copied transcript starts a new native session with an
                # explicit history handoff; it must never mutate its parent's.
                self._save(destination, {**binding, "conversation_id": destination_id, "native_session_id": ""})

    def merge_compatible(self, source_id: str, destination_id: str) -> bool:
        source, destination = self.get(source_id), self.get(destination_id)
        if source is None or destination is None:
            return source is destination
        return all(source[key] == destination[key] for key in ("connection_id", "provider"))

    def reset_native_session(self, conversation_id: str):
        if self.get(conversation_id) is not None:
            self.update(conversation_id, native_session_id="")

    def delete(self, conversation_id: str):
        path = self._path(conversation_id)
        with file_mutation_locks([path]):
            path.unlink(missing_ok=True)

    def _save(self, path: Path, data: dict):
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(path, json.dumps(data, ensure_ascii=False), encoding="utf-8")
