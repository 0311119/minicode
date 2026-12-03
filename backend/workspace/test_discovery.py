"""Static workspace test discovery for pytest and Vitest suites."""

from __future__ import annotations

import ast
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time
from typing import Any

_IGNORED_DIRS = frozenset(
    {
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "dist",
        "build",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        "target",
        "output",
        ".tmp",
    }
)
_PY_TEST_FILE_RE = re.compile(r"(?:^|/)test_[^/]+\.py$|(?:^|/)[^/]+_test\.py$")
_JS_TEST_FILE_RE = re.compile(r"\.(?:test|spec)\.(?:ts|tsx|js|jsx|mts|cts)$", re.IGNORECASE)
_JS_CASE_RE = re.compile(
    r"""^[ \t]*(?:it|test)(?:\.(?:only|skip|concurrent|todo))?(?:\.each\([^)]*\))?\(\s*(?P<quote>["'`])(?P<title>(?:\\.|(?!(?P=quote)).)+)(?P=quote)""",
    re.MULTILINE,
)
_MAX_READ_BYTES = 512 * 1024


def discover_python_test_cases(rel_path: str, source: str) -> list[dict[str, Any]]:
    """Extract pytest functions and Test* class methods using AST parsing."""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return []

    cases: list[dict[str, Any]] = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("test_"):
            node_id = f"{rel_path}::{node.name}"
            cases.append(
                {
                    "id": node_id,
                    "name": node.name,
                    "line": int(node.lineno),
                    "command": f"pytest {shlex.quote(node_id)}",
                }
            )
        elif isinstance(node, ast.ClassDef) and node.name.startswith("Test"):
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and item.name.startswith("test_"):
                    display_name = f"{node.name}.{item.name}"
                    node_id = f"{rel_path}::{node.name}::{item.name}"
                    cases.append(
                        {
                            "id": node_id,
                            "name": display_name,
                            "line": int(item.lineno),
                            "command": f"pytest {shlex.quote(node_id)}",
                        }
                    )
    return cases


def discover_js_test_cases(rel_path: str, source: str) -> list[dict[str, Any]]:
    """Extract Vitest `it(...)` and `test(...)` literal case titles."""
    cases: list[dict[str, Any]] = []
    quoted_path = shlex.quote(rel_path)
    for match in _JS_CASE_RE.finditer(source):
        raw_title = match.group("title")
        quote_char = match.group("quote")
        title = raw_title.replace(f"\\{quote_char}", quote_char).strip()
        if not title:
            continue
        line = source.count("\n", 0, match.start()) + 1
        cases.append(
            {
                "id": f"{rel_path}::{line}:{title}",
                "name": title,
                "line": line,
                "command": f"npx vitest run {quoted_path} -t {shlex.quote(title)}",
            }
        )
    return cases


def _read_text_bounded(path: Path) -> str:
    try:
        if path.stat().st_size > _MAX_READ_BYTES:
            return ""
        return path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def discover_workspace_tests(
    workspace_root: Path,
    *,
    max_files: int = 2000,
    max_suites: int = 200,
) -> dict[str, Any]:
    """Scan `workspace_root` statically for pytest and Vitest suites."""
    root = workspace_root.resolve()
    suites: list[dict[str, Any]] = []
    scanned = 0
    truncated = False
    total_cases = 0

    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(name for name in dirnames if name not in _IGNORED_DIRS and not name.startswith(".git"))
        for filename in sorted(filenames):
            scanned += 1
            if scanned > max_files or len(suites) >= max_suites:
                truncated = True
                break
            full_path = Path(dirpath) / filename
            rel_path = full_path.relative_to(root).as_posix()
            if _PY_TEST_FILE_RE.search(rel_path):
                source = _read_text_bounded(full_path)
                cases = discover_python_test_cases(rel_path, source) if source else []
                suites.append(
                    {
                        "path": rel_path,
                        "framework": "pytest",
                        "command": f"pytest {shlex.quote(rel_path)}",
                        "cases": cases,
                    }
                )
                total_cases += len(cases)
            elif _JS_TEST_FILE_RE.search(rel_path):
                source = _read_text_bounded(full_path)
                cases = discover_js_test_cases(rel_path, source) if source else []
                suites.append(
                    {
                        "path": rel_path,
                        "framework": "vitest",
                        "command": f"npx vitest run {shlex.quote(rel_path)}",
                        "cases": cases,
                    }
                )
                total_cases += len(cases)
        if truncated:
            break

    return {
        "suites": suites,
        "total_cases": total_cases,
        "truncated": truncated,
    }


_PYTEST_VERBOSE_RE = re.compile(
    r"::(?P<node>[^\s]+)\s+(?P<status>PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b"
)
_VITEST_VERBOSE_RE = re.compile(r"^\s*(?P<mark>[✓✗×↓])\s+(?P<name>.+?)(?:\s+\d+\s*m?s)?\s*$")
_MAX_OUTPUT_CHARS = 16384


def _normalize_pytest_status(raw: str) -> str:
    upper = raw.upper()
    if upper in {"PASSED", "XPASS"}:
        return "passed"
    if upper in {"SKIPPED", "XFAIL"}:
        return "skipped"
    if upper == "ERROR":
        return "error"
    return "failed"


def _parse_pytest_case_results(output: str) -> dict[str, str]:
    results: dict[str, str] = {}
    for match in _PYTEST_VERBOSE_RE.finditer(output):
        node = match.group("node").strip()
        status = _normalize_pytest_status(match.group("status"))
        if "::" in node:
            results[node.replace("::", ".")] = status
            leaf = node.rsplit("::", 1)[-1]
            results.setdefault(leaf, status)
        else:
            results[node] = status
    return results


def _parse_vitest_case_results(output: str) -> dict[str, str]:
    results: dict[str, str] = {}
    for line in output.splitlines():
        match = _VITEST_VERBOSE_RE.match(line)
        if not match:
            continue
        mark = match.group("mark")
        raw_name = match.group("name").strip()
        if not raw_name:
            continue
        name = raw_name.split(" > ")[-1].strip()
        status = "passed" if mark == "✓" else ("skipped" if mark == "↓" else "failed")
        results[name] = status
        results[raw_name] = status
    return results


def run_workspace_test(
    workspace_root: Path,
    *,
    framework: str,
    relative_path: str,
    case_name: str | None = None,
    timeout_seconds: float = 60.0,
) -> dict[str, Any]:
    """Execute a pytest or Vitest file/case inside `workspace_root` without a shell."""
    if framework not in {"pytest", "vitest"}:
        raise ValueError(f"Unsupported test framework: {framework}")

    raw_rel = str(relative_path or "").strip()
    if not raw_rel:
        raise ValueError("relative_path must not be empty")

    root = workspace_root.resolve()
    candidate = (root / raw_rel).resolve()
    try:
        rel_posix = candidate.relative_to(root).as_posix()
    except ValueError as exc:
        raise ValueError("Test path escapes workspace root") from exc
    if not candidate.is_file():
        raise ValueError(f"Test file not found: {rel_posix}")

    cleaned_case = str(case_name).strip() if case_name else None
    bounded_timeout = max(1.0, min(float(timeout_seconds), 180.0))

    env = dict(os.environ)
    cwd = root
    if framework == "pytest":
        target = f"{rel_posix}::{cleaned_case.replace('.', '::')}" if cleaned_case else rel_posix
        argv = [sys.executable, "-m", "pytest", "-v", "--tb=short", target]
    else:
        existing_node_opts = env.get("NODE_OPTIONS", "")
        if "--no-experimental-webstorage" not in existing_node_opts:
            env["NODE_OPTIONS"] = f"{existing_node_opts} --no-experimental-webstorage".strip()
        vitest_rel = rel_posix
        if rel_posix.startswith("frontend/") and (root / "frontend" / "package.json").is_file():
            cwd = root / "frontend"
            vitest_rel = rel_posix[len("frontend/"):]
        argv = ["npx", "vitest", "run", vitest_rel, "--reporter=verbose"]
        if cleaned_case:
            argv.extend(["-t", cleaned_case])

    started = time.monotonic()
    timed_out = False
    try:
        completed = subprocess.run(
            argv,
            cwd=cwd,
            env=env,
            capture_output=True,
            text=True,
            timeout=bounded_timeout,
            check=False,
        )
        exit_code = int(completed.returncode)
        raw_output = (completed.stdout or "") + ("\n" + completed.stderr if completed.stderr else "")
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        exit_code = -1
        stdout_text = exc.stdout.decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        stderr_text = exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        raw_output = (stdout_text + ("\n" + stderr_text if stderr_text else "")).strip() or f"Timed out after {bounded_timeout:.1f}s"
    except OSError as exc:
        exit_code = -1
        raw_output = str(exc)

    duration_ms = int(round((time.monotonic() - started) * 1000))
    if len(raw_output) > _MAX_OUTPUT_CHARS:
        raw_output = raw_output[:_MAX_OUTPUT_CHARS] + "\n...[truncated]"

    case_results = (
        _parse_pytest_case_results(raw_output)
        if framework == "pytest"
        else _parse_vitest_case_results(raw_output)
    )
    if timed_out:
        status = "timeout"
    elif exit_code == 0:
        status = "passed"
    elif exit_code == 5 and framework == "pytest":
        status = "skipped"
    else:
        status = "failed"

    if cleaned_case and cleaned_case not in case_results:
        case_results[cleaned_case] = status

    return {
        "framework": framework,
        "path": rel_posix,
        "case_name": cleaned_case,
        "status": status,
        "exit_code": exit_code,
        "duration_ms": duration_ms,
        "output": raw_output.strip(),
        "case_results": case_results,
    }
