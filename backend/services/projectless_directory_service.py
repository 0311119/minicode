"""Create independent task directories following Codex desktop 26.1007.2314.0."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
import os
import re
import stat
from uuid import uuid4


@dataclass(frozen=True)
class ProjectlessDirectory:
    cwd: str
    output_directory: str
    browser_root: str


def projectless_developer_instructions(context: dict[str, str]) -> str:
    """Codex desktop src-BJv5Mk7n.js::Ee additional developer instructions."""
    output = context["output_directory"]
    return "\n".join([
        "### Projectless Chat",
        f"This projectless thread starts in a generated directory under {context['browser_root']}.",
        "The generated directory name is only a filesystem identifier. Do not infer the user's language, locale, or preferences from its name or path, even if it resembles a language code such as 'ru'.",
        "Prefer answering inline in chat unless using local files would make the result more useful.",
        f"Use work/ for intermediate files, scratch analysis, scripts, drafts, and temporary assets. Use {output} only for user-facing deliverables that should appear as outputs.",
        f"When referring to saved deliverables in the final response, link only files from {output}.",
        "Do not write directly in the home directory unless the user explicitly asks.",
    ])


def create_projectless_directory(base: str, prompt: str, *, date: datetime | None = None) -> ProjectlessDirectory:
    requested = Path(base).expanduser()
    if not requested.is_absolute():
        raise ValueError("Projectless chat folder must be absolute on the execution host.")
    directory = requested.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    day = directory / (date or datetime.now()).strftime("%Y-%m-%d")
    day.mkdir(exist_ok=True)
    metadata = day.lstat()
    if not stat.S_ISDIR(metadata.st_mode) or (
        os.name == "nt" and metadata.st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT
    ):
        raise ValueError("Projectless date directory must be a real directory.")
    words = re.findall(r"[a-z0-9]+", prompt.lower())
    slug = "-".join(words[:6])[:80] if words else "new-chat"
    for index in range(105):
        name = slug if index == 0 else f"{slug}-{index + 1}" if index < 100 else f"{slug}-{uuid4()}"
        task_directory = day / name
        try:
            task_directory.mkdir()
        except FileExistsError:
            continue
        outputs = task_directory / "outputs"
        outputs.mkdir()
        (task_directory / "work").mkdir()
        from backend.workspace.trust import trust_created_task_directory

        trust_created_task_directory(task_directory)
        return ProjectlessDirectory(str(task_directory), str(outputs), str(directory))
    raise RuntimeError("Unable to create a unique projectless thread directory.")


def verified_projectless_metadata(
    *,
    workspace_root: str,
    execution_cwd: str,
    output_dir: str,
    browser_root: str,
) -> tuple[str, str]:
    """Validate and canonicalize inherited projectless outputs/browser_root provenance."""
    if str(workspace_root or "").strip():
        return "", ""
    raw_cwd = str(execution_cwd or "").strip()
    raw_out = str(output_dir or "").strip()
    raw_root = str(browser_root or "").strip()
    if not raw_cwd or not raw_out or not raw_root:
        return "", ""
    if any(value.startswith("file:") for value in (raw_cwd, raw_out, raw_root)):
        return "", ""

    cwd_path = Path(raw_cwd).expanduser()
    out_path = Path(raw_out).expanduser()
    root_path = Path(raw_root).expanduser()
    if not (cwd_path.is_absolute() and out_path.is_absolute() and root_path.is_absolute()):
        return "", ""

    try:
        if (
            cwd_path.is_symlink()
            or cwd_path.parent.is_symlink()
            or out_path.is_symlink()
            or root_path.is_symlink()
        ):
            return "", ""
        resolved_root = root_path.resolve(strict=True)
        resolved_cwd = cwd_path.resolve(strict=True)
        resolved_out = out_path.resolve(strict=True)
        if not (resolved_root.is_dir() and resolved_cwd.is_dir() and resolved_out.is_dir()):
            return "", ""
        if resolved_out != resolved_cwd / "outputs":
            return "", ""
        if resolved_cwd == resolved_root:
            return "", ""
        relative = resolved_cwd.relative_to(resolved_root)
        probe = resolved_root
        for part in relative.parts:
            probe = probe / part
            if probe.is_symlink():
                return "", ""
        if (resolved_cwd / "outputs").is_symlink():
            return "", ""
    except (OSError, RuntimeError, ValueError):
        return "", ""

    return str(resolved_out), str(resolved_root)
