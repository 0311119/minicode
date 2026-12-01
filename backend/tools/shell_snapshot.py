"""Opt-in POSIX shell startup snapshot capture and command reuse helpers."""

from __future__ import annotations

import asyncio
from contextlib import suppress
import os
from pathlib import Path
import re
import shlex
import sys
import tempfile
import time

_EXCLUDED_ENV_KEYS = frozenset(
    {
        "PWD",
        "OLDPWD",
        "SHLVL",
        "_",
        "RANDOM",
        "SECONDS",
        "LINENO",
        "BASHPID",
        "PPID",
        "UID",
        "EUID",
        "IFS",
        "OPTIND",
        "OPTARG",
    }
)
_EXCLUDED_ENV_PREFIXES = (
    "MINICODE_",
    "ANTIGRAVITY_",
    "CODEX_",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "AWS_SECRET",
    "AWS_SESSION_TOKEN",
)
_ENV_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_SAFE_SESSION_ID_RE = re.compile(r"[^A-Za-z0-9._-]+")
_ENV_BEGIN = "__MINICODE_SNAPSHOT_ENV_BEGIN__"
_ENV_END = "__MINICODE_SNAPSHOT_ENV_END__"
_DEFAULT_SNAPSHOT_RETENTION_SECONDS = 3 * 24 * 60 * 60
_ENV_DUMP_PY = (
    'import os,sys;'
    'sys.stdout.buffer.write(b"\\x00".join('
    'f"{k}={v}".encode("utf-8","surrogateescape") for k,v in os.environ.items()))'
)


def is_excluded_snapshot_env_key(key: str) -> bool:
    """Return True when an environment variable should never be captured."""
    if not key or not _ENV_NAME_RE.match(key):
        return True
    if key in _EXCLUDED_ENV_KEYS:
        return True
    return any(key.startswith(prefix) for prefix in _EXCLUDED_ENV_PREFIXES)


def capture_shell_snapshot_script(
    shell_kind: str,
    *,
    python_executable: str | None = None,
) -> str:
    """Build a read-only POSIX shell script to export startup env, functions and aliases."""
    fn_cmd = "functions 2>/dev/null || true" if shell_kind == "zsh" else "declare -f 2>/dev/null || true"
    alias_cmd = "alias -L 2>/dev/null || true" if shell_kind == "zsh" else "alias -p 2>/dev/null || true"
    py_dump = f"python3 -c {shlex.quote(_ENV_DUMP_PY)}"
    env_cmd = (
        f"{shlex.quote(python_executable)} -c {shlex.quote(_ENV_DUMP_PY)}"
        if python_executable
        else f"env -0 2>/dev/null || {py_dump} 2>/dev/null || true"
    )
    return "\n".join(
        (
            f"printf '\\n{_ENV_BEGIN}\\n'",
            env_cmd,
            f"printf '\\n{_ENV_END}\\n'",
            fn_cmd,
            alias_cmd,
        )
    )


def _format_snapshot_content(raw_bytes: bytes, *, shell_kind: str) -> str:
    text = raw_bytes.decode("utf-8", errors="replace")
    begin_marker = f"{_ENV_BEGIN}\n"
    end_marker = f"\n{_ENV_END}\n"
    begin_idx = text.find(begin_marker)
    end_idx = text.find(end_marker, begin_idx + len(begin_marker)) if begin_idx >= 0 else -1

    lines = ["# Snapshot file"]
    if shell_kind == "bash":
        lines.append("# Unset all aliases to avoid conflicts with functions")
        lines.append("unalias -a 2>/dev/null || true")

    if begin_idx >= 0 and end_idx > begin_idx:
        env_raw = raw_bytes[
            len(text[: begin_idx + len(begin_marker)].encode("utf-8")) : len(text[:end_idx].encode("utf-8"))
        ]
        for entry in env_raw.split(b"\x00"):
            if b"=" not in entry:
                continue
            raw_key, raw_val = entry.split(b"=", 1)
            key = raw_key.decode("utf-8", errors="ignore")
            if is_excluded_snapshot_env_key(key):
                continue
            val = raw_val.decode("utf-8", errors="replace")
            lines.append(f"export {key}={shlex.quote(val)}")
        tail = text[end_idx + len(end_marker) :].strip()
    else:
        tail = text.strip()

    if tail:
        lines.append(tail)
    return "\n".join(lines) + "\n"


def prune_expired_shell_snapshots(
    snapshot_dir: Path,
    *,
    max_age_seconds: float = _DEFAULT_SNAPSHOT_RETENTION_SECONDS,
) -> int:
    """Remove expired `.sh` snapshot files from `snapshot_dir`."""
    if not snapshot_dir.is_dir():
        return 0
    cutoff = time.time() - max(0.0, float(max_age_seconds))
    removed = 0
    for item in snapshot_dir.iterdir():
        if item.suffix != ".sh" or not item.is_file():
            continue
        with suppress(OSError):
            if item.stat().st_mtime < cutoff:
                item.unlink(missing_ok=True)
                removed += 1
    return removed


async def capture_shell_snapshot(
    shell_program: str,
    shell_kind: str,
    *,
    snapshot_dir: Path,
    session_id: str,
    timeout_seconds: float = 10.0,
) -> Path | None:
    """Capture login shell state into an owner-only `.sh` file, or return None on failure."""
    if shell_kind not in {"bash", "zsh"} or not shell_program:
        return None
    script = capture_shell_snapshot_script(shell_kind, python_executable=sys.executable)
    proc: asyncio.subprocess.Process | None = None
    try:
        proc = await asyncio.create_subprocess_exec(
            shell_program,
            "-lc",
            script,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _stderr = await asyncio.wait_for(
            proc.communicate(),
            timeout=max(0.5, float(timeout_seconds)),
        )
    except Exception:
        if proc is not None and proc.returncode is None:
            with suppress(Exception):
                proc.kill()
            with suppress(Exception):
                await proc.wait()
        return None
    if proc.returncode != 0:
        return None

    content = _format_snapshot_content(stdout or b"", shell_kind=shell_kind)
    safe_session = _SAFE_SESSION_ID_RE.sub("_", str(session_id or "session")).strip("._") or "session"
    snapshot_dir.mkdir(parents=True, exist_ok=True)
    target = snapshot_dir / f"{safe_session}_{shell_kind}.sh"
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=snapshot_dir,
            prefix=f".{safe_session}_",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path is not None:
            with suppress(OSError):
                tmp_path.unlink(missing_ok=True)
        return None
    prune_expired_shell_snapshots(snapshot_dir)
    return target


def wrap_command_with_shell_snapshot(
    command: str,
    snapshot_path: str | Path,
    *,
    shell_kind: str = "bash",
) -> str:
    """Source a captured snapshot silently before executing `command`."""
    _ = shell_kind
    quoted = shlex.quote(str(snapshot_path))
    return f". {quoted} >/dev/null 2>&1 || true\n{command}"
