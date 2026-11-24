"""Local visualization resources owned by a committed desktop thread."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
import errno
import re

from backend.workspace.executor_fs_helper import execute
from backend.workspace.executor_paths import ExecutorPath


def is_visualization_not_found(error: Exception) -> bool:
    if isinstance(error, OSError) and error.errno in {errno.ENOENT, errno.ENOTDIR}:
        return True
    text = str(error)
    code = re.search(r"\(os error (\d+)\)$", text)
    if code is not None:
        return code[1] in {"2", "3"} or text.endswith("Not a directory (os error 20)")
    named = re.search(r"(?:^|: )(E[A-Z0-9]+): ", text)
    if named is not None:
        return named[1] in {"ENOENT", "ENOTDIR"}
    return any(value in text for value in ("ENOENT", "No such file or directory", "Not a directory")) or bool(
        re.search(r"\(os error (?:2|3)\)", text))


@dataclass(frozen=True)
class LocalVisualizationResource:
    thread_id: str
    created_at: str
    directory_uri: str


def remove_local_visualization_directory(resource: LocalVisualizationResource) -> None:
    if not resource.directory_uri:
        return
    directory = ExecutorPath.parse(resource.directory_uri)
    boundary = directory
    for _ in range(5):
        boundary = boundary.parent
    date = datetime.fromisoformat(resource.created_at).astimezone(UTC).strftime("%Y/%m/%d")
    expected = boundary.joinpath("visualizations/" + date + "/" + resource.thread_id)
    if expected != directory:
        raise ValueError("The saved visualization URI does not identify this thread's canonical directory")
    # This is the existing local host filesystem primitive used beneath
    # LocalExecutorFileSystem. The URI is host-committed metadata; a model
    # tool's path or sandbox request never reaches this cleanup entry.
    current = directory
    while True:
        metadata = execute({"operation": "getMetadata", "path": current.native, "followSymlinks": False}, {})
        if not metadata["isDirectory"] or metadata["isSymlink"]:
            return
        if current == boundary:
            break
        current = current.parent
    execute({"operation": "remove", "path": directory.native, "recursive": True, "force": True}, {})
