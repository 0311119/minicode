"""Resolve the global instructions shared by settings and prompt discovery."""

from pathlib import Path


def canonical_user_instructions_path(config_home: Path) -> Path:
    return config_home / "AGENTS.md"


def resolve_user_instructions_path(canonical_path: Path) -> Path:
    """Read legacy content until a canonical file, including an empty one, exists."""
    if canonical_path.exists() or canonical_path.name != "AGENTS.md":
        return canonical_path
    legacy_path = canonical_path.with_name("INSTRUCTIONS.md")
    return legacy_path if legacy_path.is_file() else canonical_path
