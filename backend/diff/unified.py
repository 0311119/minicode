"""Unified text diffs shared by approval previews and committed tool results."""
from __future__ import annotations

from collections.abc import Iterator

from backend.diff.myers import diff_opcodes

Opcode = tuple[str, int, int, int, int]


def split_diff_lines(content: str) -> list[str]:
    # Git patch lines are separated by LF; other Unicode separators are data.
    lines = content.split("\n")
    return [line + "\n" for line in lines[:-1]] + ([lines[-1]] if lines[-1] else [])


def iter_unified_diff(
    old_content: str,
    new_content: str,
    *,
    fromfile: str,
    tofile: str,
    context_lines: int = 3,
    timeout: float | None = None,
) -> Iterator[str]:
    old_lines = split_diff_lines(old_content)
    new_lines = split_diff_lines(new_content)
    opcodes = diff_opcodes(old_lines, new_lines, timeout=timeout)
    if not opcodes:
        return
    header_written = False
    for group in _group_opcodes(opcodes, context_lines):
        if not header_written:
            yield f"--- {fromfile}\n"
            yield f"+++ {tofile}\n"
            header_written = True
        old_range = _format_range(group[0][1], group[-1][2])
        new_range = _format_range(group[0][3], group[-1][4])
        yield f"@@ -{old_range} +{new_range} @@\n"
        for tag, i1, i2, j1, j2 in group:
            if tag == "equal":
                chunks = [(" ", old_lines[i1:i2])]
            elif tag == "replace":
                chunks = [("-", old_lines[i1:i2]), ("+", new_lines[j1:j2])]
            elif tag == "delete":
                chunks = [("-", old_lines[i1:i2])]
            else:
                chunks = [("+", new_lines[j1:j2])]
            for marker, rows in chunks:
                for row in rows:
                    yield marker + row if row.endswith("\n") else marker + row + "\n"
                    if not row.endswith("\n"):
                        yield "\\ No newline at end of file\n"


def _group_opcodes(opcodes: list[Opcode], context: int) -> Iterator[list[Opcode]]:
    # Standard unified-diff grouping: retain context at each outer boundary
    # and split equal runs longer than two context windows between changes.
    if opcodes[0][0] == "equal":
        tag, i1, i2, j1, j2 = opcodes[0]
        opcodes[0] = tag, max(i1, i2 - context), i2, max(j1, j2 - context), j2
    if opcodes[-1][0] == "equal":
        tag, i1, i2, j1, j2 = opcodes[-1]
        opcodes[-1] = tag, i1, min(i2, i1 + context), j1, min(j2, j1 + context)
    group: list[Opcode] = []
    for tag, i1, i2, j1, j2 in opcodes:
        if tag == "equal" and i2 - i1 > context * 2:
            group.append((tag, i1, min(i2, i1 + context), j1, min(j2, j1 + context)))
            yield group
            group = []
            i1, j1 = max(i1, i2 - context), max(j1, j2 - context)
        group.append((tag, i1, i2, j1, j2))
    if group and not (len(group) == 1 and group[0][0] == "equal"):
        yield group


def _format_range(start: int, stop: int) -> str:
    count = stop - start
    if count == 1:
        return str(start + 1)
    return f"{start if count == 0 else start + 1},{count}"


def count_unified_diff_changes(patch: str) -> tuple[int, int]:
    additions = 0
    deletions = 0
    in_hunk = False
    for line in patch.split("\n"):
        if line.startswith("diff --git "):
            in_hunk = False
        elif line.startswith("@@ "):
            in_hunk = True
        elif in_hunk:
            if line.startswith("+"):
                additions += 1
            elif line.startswith("-"):
                deletions += 1
    return additions, deletions
