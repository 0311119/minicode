"""Line edit scripts matching similar 2.7.0's Myers / Compact / Replace chain.

Adapted to Python from https://github.com/mitsuhiko/similar/tree/2.7.0.
The original implementation is Apache-2.0; see LICENSE.similar.
The pending-range stack preserves Rust's recursive traversal without depending
on Python's recursion limit. Operations retain the existing unified renderer's
half-open range representation.
"""
from __future__ import annotations

import time
from collections.abc import Sequence

Opcode = tuple[str, int, int, int, int]
Tokens = Sequence[str | int]


def diff_opcodes(old: list[str], new: list[str], *, timeout: float | None = None) -> list[Opcode]:
    # TextDiff establishes its relative deadline after tokenization, before
    # IdentifyDistinct. Ordinary approval/tool-result callers have no deadline.
    deadline = None if timeout is None else time.monotonic() + timeout
    if len(old) > 100 or len(new) > 100:
        identities: dict[str, int] = {}
        old_tokens = [identities.setdefault(row, len(identities)) for row in old]
        new_tokens = [identities.setdefault(row, len(identities)) for row in new]
    else:
        old_tokens, new_tokens = old, new
    ops = _capture_myers(old_tokens, new_tokens, deadline)
    _compact(old_tokens, new_tokens, ops)
    ops = _replace(ops)
    # Native's ChangesIter omits Insert.old_index and Delete.new_index.
    # Compact can leave those unused offsets behind when it moves an edit.
    # Existing Opcode consumers require both cursors, so derive the empty
    # side from consumed lengths while preserving every active range/value.
    old_cursor = new_cursor = 0
    for index, (tag, i1, i2, j1, j2) in enumerate(ops):
        if tag == "insert":
            i1 = i2 = old_cursor
        elif tag == "delete":
            j1 = j2 = new_cursor
        ops[index] = (tag, i1, i2, j1, j2)
        old_cursor, new_cursor = i2, j2
    return ops


def _prefix(old: Tokens, i1: int, i2: int, new: Tokens, j1: int, j2: int) -> int:
    count = 0
    while i1 + count < i2 and j1 + count < j2 and new[j1 + count] == old[i1 + count]:
        count += 1
    return count


def _suffix(old: Tokens, i1: int, i2: int, new: Tokens, j1: int, j2: int) -> int:
    count = 0
    while i2 - count > i1 and j2 - count > j1 and new[j2 - count - 1] == old[i2 - count - 1]:
        count += 1
    return count


def _middle(old: Tokens, i1: int, i2: int, new: Tokens, j1: int, j2: int,
            vf: list[int], vb: list[int], offset: int, deadline: float | None) -> tuple[int, int] | None:
    n, m = i2 - i1, j2 - j1
    delta = n - m
    odd = delta & 1 == 1
    vf[offset + 1] = vb[offset + 1] = 0
    for depth in range((n + m + 1) // 2 + 1):
        if deadline is not None and time.monotonic() > deadline:
            break
        for diagonal in range(depth, -depth - 1, -2):
            slot = offset + diagonal
            x = vf[slot + 1] if diagonal == -depth or (diagonal != depth and vf[slot - 1] < vf[slot + 1]) else vf[slot - 1] + 1
            y = x - diagonal
            x0, y0 = x, y
            if x < n and y < m:
                x += _prefix(old, i1 + x, i2, new, j1 + y, j2)
            vf[slot] = x
            if odd and abs(diagonal - delta) <= depth - 1 and x + vb[offset - (diagonal - delta)] >= n:
                return i1 + x0, j1 + y0
        for diagonal in range(depth, -depth - 1, -2):
            slot = offset + diagonal
            x = vb[slot + 1] if diagonal == -depth or (diagonal != depth and vb[slot - 1] < vb[slot + 1]) else vb[slot - 1] + 1
            y = x - diagonal
            if x < n and y < m:
                advance = _suffix(old, i1, i1 + n - x, new, j1, j1 + m - y)
                x += advance
                y += advance
            vb[slot] = x
            if not odd and abs(diagonal - delta) <= depth and x + vf[offset - (diagonal - delta)] >= n:
                return i1 + n - x, j1 + m - y
    return None


def _capture_myers(old: Tokens, new: Tokens, deadline: float | None) -> list[Opcode]:
    offset = (len(old) + len(new) + 1) // 2 + 1
    vf, vb = [0] * (2 * offset), [0] * (2 * offset)
    pending: list[Opcode] = [("range", 0, len(old), 0, len(new))]
    ops: list[Opcode] = []
    while pending:
        tag, i1, i2, j1, j2 = pending.pop()
        if tag == "equal":
            ops.append((tag, i1, i2, j1, j2))
            continue
        prefix = _prefix(old, i1, i2, new, j1, j2)
        if prefix:
            ops.append(("equal", i1, i1 + prefix, j1, j1 + prefix))
        i1, j1 = i1 + prefix, j1 + prefix
        suffix = _suffix(old, i1, i2, new, j1, j2)
        if suffix:
            pending.append(("equal", i2 - suffix, i2, j2 - suffix, j2))
        i2, j2 = i2 - suffix, j2 - suffix
        if i1 == i2 and j1 == j2:
            continue
        if j1 == j2:
            ops.append(("delete", i1, i2, j1, j1))
        elif i1 == i2:
            ops.append(("insert", i1, i1, j1, j2))
        else:
            middle = _middle(old, i1, i2, new, j1, j2, vf, vb, offset, deadline)
            if middle is None:
                # Like Native's expired-deadline result, only the still
                # unmatched interior is replaced; known equal regions survive.
                ops.extend((("delete", i1, i2, j1, j1), ("insert", i1, i1, j1, j2)))
            else:
                x, y = middle
                pending.extend((("range", x, i2, y, j2), ("range", i1, x, j1, y)))
    return ops


def _adjust(op: Opcode, offset: int = 0, size: int = 0) -> Opcode:
    tag, i1, i2, j1, j2 = op
    return (tag, i1 + offset, i2 + offset + (size if tag != "insert" else 0),
            j1 + offset, j2 + offset + (size if tag != "delete" else 0))


def _shift_up(old: Tokens, new: Tokens, ops: list[Opcode], pointer: int) -> int:
    while pointer:
        previous, current = ops[pointer - 1], ops[pointer]
        tag, i1, i2, j1, j2 = current
        if previous[0] == "equal":
            # similar compares this new range for both Insert and Delete.
            # A Delete's new range is empty, so it cannot cross real context.
            amount = _suffix(old, previous[1], previous[2], new, j1, j2)
            if amount:
                if pointer + 1 < len(ops) and ops[pointer + 1][0] == "equal":
                    ops[pointer + 1] = _adjust(ops[pointer + 1], -amount, amount)
                else:
                    ops.insert(pointer + 1, ("equal", previous[2] - amount, previous[2], j2 - amount, j2))
                ops[pointer] = _adjust(current, -amount)
                ops[pointer - 1] = _adjust(previous, size=-amount)
            elif previous[1] != previous[2]:
                break
            if ops[pointer - 1][1] == ops[pointer - 1][2]:
                del ops[pointer - 1]
                pointer -= 1
        elif previous[0] != tag:
            ops[pointer - 1], ops[pointer] = current, previous
            pointer -= 1
        else:
            ops[pointer - 1] = _adjust(previous, size=j2 - j1 if tag == "insert" else i2 - i1)
            del ops[pointer]
            pointer -= 1
    return pointer


def _shift_down(old: Tokens, new: Tokens, ops: list[Opcode], pointer: int) -> int:
    while pointer + 1 < len(ops):
        current, following = ops[pointer], ops[pointer + 1]
        tag, i1, i2, j1, j2 = current
        if following[0] == "equal":
            amount = _prefix(old, following[1], following[2], new, j1, j2)
            if amount:
                if pointer and ops[pointer - 1][0] == "equal":
                    ops[pointer - 1] = _adjust(ops[pointer - 1], size=amount)
                else:
                    ops.insert(pointer, ("equal", following[1], following[1] + amount, j1, j1 + amount))
                    pointer += 1
                ops[pointer] = _adjust(current, amount)
                ops[pointer + 1] = _adjust(following, amount, -amount)
            elif following[1] != following[2]:
                break
            if ops[pointer + 1][1] == ops[pointer + 1][2]:
                del ops[pointer + 1]
        elif following[0] != tag:
            ops[pointer], ops[pointer + 1] = following, current
            pointer += 1
        else:
            ops[pointer] = _adjust(current, size=following[4] - following[3] if tag == "insert" else following[2] - following[1])
            del ops[pointer + 1]
    return pointer


def _compact(old: Tokens, new: Tokens, ops: list[Opcode]) -> None:
    for tag in ("delete", "insert"):
        pointer = 0
        while pointer < len(ops):
            if ops[pointer][0] == tag:
                pointer = _shift_up(old, new, ops, pointer)
                pointer = _shift_down(old, new, ops, pointer)
            pointer += 1


def _replace(ops: list[Opcode]) -> list[Opcode]:
    result: list[Opcode] = []
    equal: Opcode | None = None
    deleted: Opcode | None = None
    inserted: Opcode | None = None

    def flush_equal() -> None:
        nonlocal equal
        if equal is not None:
            result.append(equal)
            equal = None

    def flush_changes() -> None:
        nonlocal deleted, inserted
        if deleted is not None:
            result.append(("replace", deleted[1], deleted[2], inserted[3], inserted[4]) if inserted is not None else deleted)
        elif inserted is not None:
            result.append(inserted)
        deleted = inserted = None

    for op in ops:
        if op[0] == "equal":
            flush_changes()
            equal = _adjust(equal, size=op[2] - op[1]) if equal is not None else op
        else:
            flush_equal()
            if op[0] == "delete":
                deleted = _adjust(deleted, size=op[2] - op[1]) if deleted is not None else op
            else:
                inserted = _adjust(inserted, size=op[4] - op[3]) if inserted is not None else op
    flush_equal()
    flush_changes()
    return result
