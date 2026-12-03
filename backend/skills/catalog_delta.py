"""Bounded skill catalog delta calculation for in-window prompt announcements."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import hashlib
from typing import Any


@dataclass(frozen=True, slots=True)
class SkillCatalogEntry:
    name: str
    description: str
    path: str
    source_level: str
    fingerprint: str


@dataclass(frozen=True, slots=True)
class SkillCatalogDelta:
    added: tuple[SkillCatalogEntry, ...] = ()
    updated: tuple[SkillCatalogEntry, ...] = ()
    removed: tuple[SkillCatalogEntry, ...] = ()

    @property
    def is_empty(self) -> bool:
        return not (self.added or self.updated or self.removed)

    def to_dict(self) -> dict[str, Any]:
        return {
            "added": [item.name for item in self.added],
            "updated": [item.name for item in self.updated],
            "removed": [item.name for item in self.removed],
        }


def snapshot_skill_catalog(skill_manager: Any) -> dict[str, SkillCatalogEntry]:
    """Capture a stable, sorted catalog map from ``skill_manager.list_metas()``."""
    list_metas = getattr(skill_manager, "list_metas", None)
    if not callable(list_metas):
        return {}
    raw_entries: list[SkillCatalogEntry] = []
    for meta in list_metas() or ():
        name = str(getattr(meta, "name", "") or "").strip()
        if not name:
            continue
        raw_desc = str(getattr(meta, "short_description", "") or getattr(meta, "description", "") or "").strip()
        description = raw_desc[:200]
        path = str(getattr(meta, "path", "") or getattr(meta, "source_path", "") or "")
        source_level = str(getattr(meta, "source_level", "") or "")
        digest_source = f"{name}\0{description}\0{path}\0{source_level}".encode("utf-8")
        fingerprint = hashlib.sha1(digest_source).hexdigest()[:12]
        raw_entries.append(
            SkillCatalogEntry(
                name=name,
                description=description,
                path=path,
                source_level=source_level,
                fingerprint=fingerprint,
            )
        )
    by_name = {entry.name: entry for entry in raw_entries}
    return {name: by_name[name] for name in sorted(by_name)}


def compute_skill_catalog_delta(
    previous: Mapping[str, SkillCatalogEntry],
    current: Mapping[str, SkillCatalogEntry],
) -> SkillCatalogDelta:
    """Compute added, updated, and removed skill entries between snapshots."""
    added = tuple(current[name] for name in sorted(current) if name not in previous)
    updated = tuple(
        current[name]
        for name in sorted(current)
        if name in previous and previous[name].fingerprint != current[name].fingerprint
    )
    removed = tuple(previous[name] for name in sorted(previous) if name not in current)
    return SkillCatalogDelta(added=added, updated=updated, removed=removed)


def format_skill_catalog_delta(delta: SkillCatalogDelta, *, max_chars: int = 2000) -> str:
    """Render a compact, char-bounded skill catalog delta block."""
    if delta.is_empty:
        return ""
    lines: list[str] = []
    for entry in delta.added:
        desc = f": {entry.description}" if entry.description else ""
        lines.append(f"+ {entry.name}{desc}")
    for entry in delta.updated:
        desc = f": {entry.description}" if entry.description else ""
        lines.append(f"~ {entry.name}{desc}")
    for entry in delta.removed:
        lines.append(f"- {entry.name}")

    header = "<skill_catalog_delta>\n"
    footer = "\n</skill_catalog_delta>"
    budget = max(0, int(max_chars))
    if budget <= len(header) + len(footer):
        return (header + footer)[:budget]

    body_budget = budget - len(header) - len(footer)
    kept: list[str] = []
    used = 0
    for idx, line in enumerate(lines):
        omitted = len(lines) - idx
        omit_line = f"... ({omitted} more skill changes omitted)"
        addition = ("\n" if kept else "") + line
        if used + len(addition) <= body_budget:
            kept.append(line)
            used += len(addition)
            continue
        omit_add = ("\n" if kept else "") + omit_line
        if used + len(omit_add) <= body_budget:
            kept.append(omit_line)
        elif kept:
            while kept and used + len("\n" + omit_line) > body_budget:
                popped = kept.pop()
                used -= len(popped) + (1 if kept else 0)
                omitted += 1
                omit_line = f"... ({omitted} more skill changes omitted)"
            if used + (1 if kept else 0) + len(omit_line) <= body_budget:
                kept.append(omit_line)
        break
    body = "\n".join(kept)
    return f"{header}{body}{footer}"
