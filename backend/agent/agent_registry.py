"""Authoritative identity and lifecycle registry for agent runs.

The UI may address an agent by a short id, but coordination must use a stable
path and mailbox epoch.  This registry is deliberately small and independent
of ``AgentRuntime`` so it can be used by recovery, replay, and tests without
creating another event loop or persistence dependency.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from random import choice
from typing import Any


DEFAULT_AGENT_NICKNAMES = tuple(
    name.strip()
    for name in Path(__file__).with_name("agent_names.txt").read_text(encoding="utf-8").splitlines()
    if name.strip()
)


def _format_agent_nickname(name: str, reset_count: int) -> str:
    if reset_count == 0:
        return name
    value = reset_count + 1
    suffix = "th" if 11 <= value % 100 <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(value % 10, "th")
    return f"{name} the {value}{suffix}"


@dataclass
class _AgentNicknamePool:
    used: set[str] = field(default_factory=set)
    reset_count: int = 0

    def reserve(self, names: Sequence[str], preferred: str | None) -> str:
        if preferred is not None:
            nickname = preferred
        else:
            if not names:
                raise ValueError("no available agent nicknames")
            available = [name for candidate in names
                         if (name := _format_agent_nickname(candidate, self.reset_count)) not in self.used]
            if available:
                nickname = choice(available)
            else:
                self.used.clear()
                self.reset_count += 1
                nickname = _format_agent_nickname(choice(names), self.reset_count)
        self.used.add(nickname)
        return nickname


@dataclass(frozen=True, slots=True)
class AgentRegistration:
    kind: str
    agent_id: str
    agent_path: str
    parent_id: str = ""
    mailbox_epoch: int = 0
    sealed: bool = False
    nickname: str = ""
    nickname_scope: str = ""


class AgentRegistry:
    """Tracks immutable paths and rejects stale mailbox/lifecycle updates."""

    def __init__(self) -> None:
        self._registrations: dict[tuple[str, str], AgentRegistration] = {}
        self._nickname_pools: dict[str, _AgentNicknamePool] = {}

    def reserve_agent_nickname(
        self, nickname_scope: str, names: Sequence[str], *, preferred: str | None = None,
    ) -> str:
        return self._nickname_pools.setdefault(nickname_scope, _AgentNicknamePool()).reserve(names, preferred)

    def discard_nickname_pool(self, nickname_scope: str) -> None:
        self._nickname_pools.pop(nickname_scope, None)

    @staticmethod
    def _key(kind: str, agent_id: str) -> tuple[str, str]:
        clean_kind = str(kind or "").strip() or "run"
        clean_id = str(agent_id or "").strip()
        if not clean_id:
            raise ValueError("agent_id is required")
        return clean_kind, clean_id

    def prepare_registration(self, record: Any, *, kind: str, nickname_scope: str = "") -> AgentRegistration:
        """Validate one registration without publishing mutable lifecycle state."""
        agent_id = str(getattr(record, "run_id", None) or getattr(record, "subagent_id", "")).strip()
        key = self._key(kind, agent_id)
        path = str(getattr(record, "agent_path", "") or agent_id).strip() or agent_id
        parent_id = str(getattr(record, "parent_run_id", "") or "").strip()
        epoch = max(0, int(getattr(record, "mailbox_epoch", 0) or 0))
        previous = self._registrations.get(key)
        # A reused id must advance its epoch and may never change its path.
        if previous is not None and previous.agent_path != path:
            raise ValueError(f"agent path is immutable for {kind}:{agent_id}")
        if previous is not None and previous.sealed and epoch <= previous.mailbox_epoch:
            raise ValueError(f"cannot reopen sealed {kind}:{agent_id} without a new mailbox epoch")
        registration = AgentRegistration(
            kind=key[0],
            agent_id=key[1],
            agent_path=previous.agent_path if previous else path,
            parent_id=parent_id or (previous.parent_id if previous else ""),
            mailbox_epoch=max(epoch, previous.mailbox_epoch if previous else 0),
            sealed=False,
            nickname=str(getattr(record, "nickname", "") or ""),
            nickname_scope=nickname_scope,
        )
        return registration

    def publish_registration(self, registration: AgentRegistration) -> AgentRegistration:
        self._registrations[(registration.kind, registration.agent_id)] = registration
        if registration.nickname:
            self._nickname_pools.setdefault(registration.nickname_scope, _AgentNicknamePool()).used.add(registration.nickname)
        return registration

    def register(self, record: Any, *, kind: str, nickname_scope: str = "") -> AgentRegistration:
        return self.publish_registration(self.prepare_registration(record, kind=kind, nickname_scope=nickname_scope))

    def get(self, agent_id: str, *, kind: str = "run") -> AgentRegistration | None:
        return self._registrations.get(self._key(kind, agent_id))

    def seal(self, agent_id: str, *, kind: str) -> AgentRegistration | None:
        key = self._key(kind, agent_id)
        current = self._registrations.get(key)
        if current is None:
            return None
        sealed = AgentRegistration(
            kind=current.kind,
            agent_id=current.agent_id,
            agent_path=current.agent_path,
            parent_id=current.parent_id,
            mailbox_epoch=current.mailbox_epoch,
            sealed=True,
            nickname=current.nickname,
            nickname_scope=current.nickname_scope,
        )
        self._registrations[key] = sealed
        return sealed

    def discard(self, agent_id: str, *, kind: str) -> bool:
        """Forget a registration after its owning conversation is deleted."""
        return self._registrations.pop(self._key(kind, agent_id), None) is not None

    def accepts_mailbox(
        self,
        *,
        subagent_id: str,
        mailbox_epoch: int,
        parent_run_id: str = "",
    ) -> bool:
        current = self.get(subagent_id, kind="subagent")
        if current is None:
            return False
        if int(mailbox_epoch or 0) != current.mailbox_epoch:
            return False
        expected_parent = str(parent_run_id or "").strip()
        return not expected_parent or current.parent_id == expected_parent

    def accepts_update(
        self,
        *,
        agent_id: str,
        kind: str,
        agent_path: str,
        mailbox_epoch: int = 0,
    ) -> bool:
        """Validate a mutable lifecycle update, rejecting sealed/stale state."""
        current = self.get(agent_id, kind=kind)
        if current is None or current.sealed:
            return False
        if str(agent_path or "").strip() != current.agent_path:
            return False
        if kind == "subagent" and int(mailbox_epoch or 0) != current.mailbox_epoch:
            return False
        return True

    def snapshot(self) -> tuple[AgentRegistration, ...]:
        return tuple(self._registrations.values())
