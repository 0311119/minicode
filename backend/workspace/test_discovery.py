"""Static workspace test discovery for pytest and Vitest suites."""

from __future__ import annotations

import ast
import os
from pathlib import Path
import re
import shlex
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
