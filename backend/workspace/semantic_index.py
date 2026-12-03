"""Local hybrid BM25 + TF-IDF semantic codebase indexer and retriever."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
import threading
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
        ".next",
        ".turbo",
    }
)
_SOURCE_EXTENSIONS = frozenset(
    {
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mts",
        ".cts",
        ".go",
        ".rs",
        ".java",
        ".kt",
        ".swift",
        ".rb",
        ".php",
        ".c",
        ".cc",
        ".cpp",
        ".h",
        ".hpp",
        ".cs",
        ".sql",
        ".sh",
        ".zsh",
        ".md",
        ".json",
        ".yaml",
        ".yml",
        ".toml",
    }
)
_MAX_FILE_BYTES = 256 * 1024
_MAX_INDEX_FILES = 6000
_CHUNK_MAX_LINES = 45
_CHUNK_OVERLAP_LINES = 10
_TEST_PATH_RE = re.compile(r"(?:^|/)(?:tests?|__tests__)/|\.(?:test|spec)\.|_test\.py$|/test_[^/]+\.py$")

_SYMBOL_BOUNDARY_RE = re.compile(
    r"""^[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:def|class|function|interface|type|enum|struct|impl|fn|func|pub\s+(?:async\s+)?fn|pub\s+(?:struct|enum|trait))\s+([A-Za-z_][A-Za-z0-9_]*)"""
)
_IDENT_RE = re.compile(r"[A-Za-z0-9_]+")
_CAMEL_BOUNDARY_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")


def split_code_tokens(text: str) -> list[str]:
    """Tokenize identifiers and prose into normalized camelCase/snake_case terms."""
    tokens: list[str] = []
    for raw in _IDENT_RE.findall(text):
        lower_full = raw.lower()
        if len(lower_full) >= 2:
            tokens.append(lower_full)
        for part in raw.split("_"):
            if not part:
                continue
            for camel in _CAMEL_BOUNDARY_RE.split(part):
                norm = camel.lower()
                if len(norm) >= 2 and norm != lower_full:
                    tokens.append(norm)
    return tokens


@dataclass(frozen=True, slots=True)
class CodeChunk:
    path: str
    start_line: int
    end_line: int
    symbol: str
    text: str
    tf: dict[str, int]
    length: int
    path_symbol_tokens: frozenset[str]


def _chunk_source_file(rel_path: str, source: str) -> list[CodeChunk]:
    lines = source.splitlines()
    if not lines:
        return []

    boundaries: list[tuple[int, str]] = []
    for idx, line in enumerate(lines):
        m = _SYMBOL_BOUNDARY_RE.match(line)
        if m:
            boundaries.append((idx, m.group(1)))

    spans: list[tuple[int, int, str]] = []
    if not boundaries:
        spans.append((0, len(lines), Path(rel_path).name))
    else:
        if boundaries[0][0] > 0:
            spans.append((0, boundaries[0][0], Path(rel_path).name))
        for b_idx, (start, symbol) in enumerate(boundaries):
            end = boundaries[b_idx + 1][0] if b_idx + 1 < len(boundaries) else len(lines)
            spans.append((start, end, symbol))

    chunks: list[CodeChunk] = []
    for span_start, span_end, symbol in spans:
        cur = span_start
        while cur < span_end:
            win_end = min(span_end, cur + _CHUNK_MAX_LINES)
            snippet_lines = lines[cur:win_end]
            snippet = "\n".join(snippet_lines).strip("\n")
            if snippet.strip():
                path_sym_tokens = frozenset(split_code_tokens(f"{rel_path} {symbol}"))
                chunk_tokens = split_code_tokens(f"{rel_path} {symbol}\n{snippet}")
                if chunk_tokens:
                    tf = dict(Counter(chunk_tokens))
                    chunks.append(
                        CodeChunk(
                            path=rel_path,
                            start_line=cur + 1,
                            end_line=win_end,
                            symbol=symbol,
                            text=snippet,
                            tf=tf,
                            length=len(chunk_tokens),
                            path_symbol_tokens=path_sym_tokens,
                        )
                    )
            if win_end >= span_end:
                break
            cur = max(cur + 1, win_end - _CHUNK_OVERLAP_LINES)
    return chunks


class _WorkspaceSemanticIndex:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.lock = threading.Lock()
        self.file_stats: dict[str, tuple[int, int]] = {}
        self.file_chunks: dict[str, list[CodeChunk]] = {}
        self.all_chunks: list[CodeChunk] = []
        self.df: dict[str, int] = {}
        self.avg_dl: float = 1.0
        self.chunk_norms: list[float] = []

    def refresh(self) -> None:
        discovered: dict[str, tuple[int, int]] = {}
        paths_scanned = 0
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = sorted(
                d for d in dirnames if d not in _IGNORED_DIRS and not d.startswith(".git")
            )
            for filename in sorted(filenames):
                full = Path(dirpath) / filename
                if full.suffix.lower() not in _SOURCE_EXTENSIONS:
                    continue
                paths_scanned += 1
                if paths_scanned > _MAX_INDEX_FILES:
                    break
                try:
                    st = full.stat()
                except OSError:
                    continue
                if st.st_size == 0 or st.st_size > _MAX_FILE_BYTES:
                    continue
                rel = full.relative_to(self.root).as_posix()
                discovered[rel] = (st.st_mtime_ns, st.st_size)
            if paths_scanned > _MAX_INDEX_FILES:
                break

        changed = False
        removed = set(self.file_stats) - set(discovered)
        for rel in removed:
            self.file_stats.pop(rel, None)
            self.file_chunks.pop(rel, None)
            changed = True

        for rel, sig in discovered.items():
            if self.file_stats.get(rel) == sig:
                continue
            try:
                source = (self.root / rel).read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            self.file_stats[rel] = sig
            self.file_chunks[rel] = _chunk_source_file(rel, source)
            changed = True

        if not changed and self.all_chunks:
            return

        all_chunks: list[CodeChunk] = []
        df_counter: Counter[str] = Counter()
        total_len = 0
        for rel in sorted(self.file_chunks):
            for chunk in self.file_chunks[rel]:
                all_chunks.append(chunk)
                total_len += chunk.length
                for tok in chunk.tf:
                    df_counter[tok] += 1

        n_docs = max(1, len(all_chunks))
        df = dict(df_counter)
        avg_dl = total_len / n_docs if all_chunks else 1.0
        chunk_norms: list[float] = []
        for chunk in all_chunks:
            sq = 0.0
            for tok, cnt in chunk.tf.items():
                idf = math.log((n_docs + 1.0) / (df.get(tok, 0) + 1.0)) + 1.0
                w = (1.0 + math.log(cnt)) * idf
                sq += w * w
            chunk_norms.append(math.sqrt(sq) or 1.0)

        self.all_chunks = all_chunks
        self.df = df
        self.avg_dl = avg_dl
        self.chunk_norms = chunk_norms

    def search(self, query: str, *, limit: int = 8) -> dict[str, Any]:
        with self.lock:
            self.refresh()
            chunks = self.all_chunks
            df = self.df
            avg_dl = self.avg_dl or 1.0
            norms = self.chunk_norms
            file_count = len(self.file_chunks)

        query_tokens = split_code_tokens(query)
        if not query_tokens or not chunks:
            return {
                "query": query,
                "indexed_files": file_count,
                "indexed_chunks": len(chunks),
                "hits": [],
            }

        n_docs = len(chunks)
        q_tf = Counter(query_tokens)
        q_weights: dict[str, float] = {}
        q_norm_sq = 0.0
        for tok, cnt in q_tf.items():
            if tok not in df:
                continue
            idf = math.log((n_docs + 1.0) / (df[tok] + 1.0)) + 1.0
            w = (1.0 + math.log(cnt)) * idf
            q_weights[tok] = w
            q_norm_sq += w * w
        q_norm = math.sqrt(q_norm_sq) or 1.0
        unique_q = set(query_tokens)

        k1 = 1.5
        b = 0.75
        scored: list[tuple[float, CodeChunk]] = []
        for idx, chunk in enumerate(chunks):
            overlap = unique_q.intersection(chunk.tf)
            if not overlap:
                continue
            bm25 = 0.0
            dot = 0.0
            dl_norm = 1.0 - b + b * (chunk.length / avg_dl)
            for tok in overlap:
                cnt = chunk.tf[tok]
                doc_freq = df.get(tok, 0)
                bm25_idf = math.log((n_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0)
                bm25 += bm25_idf * ((cnt * (k1 + 1.0)) / (cnt + k1 * dl_norm))
                if tok in q_weights:
                    tf_idf_idf = math.log((n_docs + 1.0) / (doc_freq + 1.0)) + 1.0
                    d_w = (1.0 + math.log(cnt)) * tf_idf_idf
                    dot += d_w * q_weights[tok]
            cosine = dot / (q_norm * norms[idx])
            path_sym_hits = len(unique_q.intersection(chunk.path_symbol_tokens))
            path_boost = (path_sym_hits / max(1, len(unique_q))) * 1.5
            score = bm25 + cosine * 3.0 + path_boost
            if _TEST_PATH_RE.search(chunk.path):
                score *= 0.78
            scored.append((score, chunk))

        scored.sort(key=lambda item: (-item[0], item[1].path, item[1].start_line))
        top_hits: list[dict[str, Any]] = []
        for score, chunk in scored[: max(1, min(limit, 20))]:
            top_hits.append(
                {
                    "path": chunk.path,
                    "start_line": chunk.start_line,
                    "end_line": chunk.end_line,
                    "symbol": chunk.symbol,
                    "score": round(score, 4),
                    "snippet": chunk.text,
                }
            )
        return {
            "query": query,
            "indexed_files": file_count,
            "indexed_chunks": len(chunks),
            "hits": top_hits,
        }


_INDEX_LOCK = threading.Lock()
_INDEXES: dict[str, _WorkspaceSemanticIndex] = {}


def search_workspace_semantic(
    workspace_root: Path,
    query: str,
    *,
    limit: int = 8,
) -> dict[str, Any]:
    """Search a local workspace using incremental BM25 + TF-IDF hybrid scoring."""
    resolved = workspace_root.resolve()
    key = str(resolved)
    with _INDEX_LOCK:
        index = _INDEXES.get(key)
        if index is None:
            if len(_INDEXES) >= 8:
                _INDEXES.pop(next(iter(_INDEXES)), None)
            index = _WorkspaceSemanticIndex(resolved)
            _INDEXES[key] = index
    return index.search(query, limit=limit)
