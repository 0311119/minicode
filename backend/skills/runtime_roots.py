"""App-server-owned, replaceable Source skill roots and their live watcher."""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterable
from pathlib import Path
import threading

from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer


class RuntimeSkillRoots:
    def __init__(self, on_changed: Callable[[], Awaitable[None]], *, throttle_seconds: float = 10):
        self.roots: tuple[Path, ...] = ()
        self._owner_watched_roots: dict[str, tuple[Path, ...]] = {}
        self._owner_covered_parents: dict[str, Path] = {}
        self._scheduled_paths: tuple[Path, ...] = ()
        self.revision = 0
        self._on_changed = on_changed
        self._throttle_seconds = throttle_seconds
        self._observer = None
        self._pending: asyncio.Task | None = None
        self._dirty = False
        self._next_allowed = 0.0
        self._loop = asyncio.get_running_loop()
        self._loop_thread_id = threading.get_ident()
        self._closed = False

    @staticmethod
    def _normalize_path(path: Path | str) -> Path:
        return Path(path).expanduser().resolve(strict=False)

    def _all_watched_roots(self) -> tuple[Path, ...]:
        combined: list[Path] = []
        seen: set[Path] = set()
        for root in (*self.roots, *(path for group in self._owner_watched_roots.values() for path in group)):
            if root not in seen:
                seen.add(root)
                combined.append(root)
        return tuple(combined)

    @staticmethod
    def _path_matches_roots(
        path: Path,
        roots: tuple[Path, ...],
        *,
        is_directory: bool = False,
        event_type: str = "",
    ) -> bool:
        for root in roots:
            if path == root or path.is_relative_to(root):
                return True
            # Structural ancestor changes (e.g. removing/renaming `.agents`) invalidate
            # missing or removed skill roots; ignore noisy parent-dir `modified` events.
            if is_directory and event_type != "modified" and root.is_relative_to(path):
                return True
        return False

    def _desired_schedule_paths(self) -> tuple[Path, ...]:
        scheduled: list[Path] = []
        seen: set[Path] = set()

        def existing_dir(target: Path) -> Path:
            path = target
            while not path.is_dir() and path.parent != path:
                path = path.parent
            return path

        for root in self.roots:
            path = existing_dir(root)
            if path.is_dir() and path not in seen:
                seen.add(path)
                scheduled.append(path)

        for owner_id, group in self._owner_watched_roots.items():
            covered = self._owner_covered_parents.get(owner_id)
            for root in group:
                path = existing_dir(root)
                # Avoid double-scheduling the same workspace root on macOS FSEvents
                # when WorkspaceFileWatcher already watches it recursively.
                if covered is not None and path == covered:
                    continue
                if path.is_dir() and path not in seen:
                    seen.add(path)
                    scheduled.append(path)
        return tuple(scheduled)

    def _rebuild_observer(self, *, force: bool = False) -> None:
        if self._closed:
            return
        targets = self._desired_schedule_paths()
        if not force and targets == self._scheduled_paths:
            return
        self._scheduled_paths = targets
        if not targets:
            if self._observer is not None:
                self._observer.unschedule_all()
            return
        if self._observer is None:
            self._observer = Observer()
        self._observer.unschedule_all()
        owner = self

        class Handler(FileSystemEventHandler):
            def on_any_event(self, event):
                if event.event_type not in {"modified", "created", "deleted", "moved"}:
                    return
                paths = [owner._normalize_path(event.src_path)]
                if event.event_type == "moved":
                    paths.append(owner._normalize_path(event.dest_path))
                watched_roots = owner._all_watched_roots()
                is_dir = bool(getattr(event, "is_directory", False))
                if any(
                    owner._path_matches_roots(path, watched_roots, is_directory=is_dir, event_type=event.event_type)
                    for path in paths
                ):
                    owner._loop.call_soon_threadsafe(owner._changed)

        for path in targets:
            self._observer.schedule(Handler(), str(path), recursive=True)
        if not self._observer.is_alive():
            self._observer.start()

    def set_watched_roots(
        self,
        owner_id: str,
        values: Iterable[Path | str],
        *,
        covered_by_workspace_watcher: Path | str | None = None,
    ) -> None:
        """Register or replace passive project skill watch roots without altering extraRoots."""
        if self._closed:
            return
        normalized = tuple(dict.fromkeys(self._normalize_path(value) for value in values))
        covered = (
            self._normalize_path(covered_by_workspace_watcher)
            if covered_by_workspace_watcher is not None and normalized
            else None
        )
        previous = self._owner_watched_roots.get(owner_id, ())
        previous_covered = self._owner_covered_parents.get(owner_id)
        if previous == normalized and previous_covered == covered:
            return
        if normalized:
            self._owner_watched_roots[owner_id] = normalized
            if covered is not None:
                self._owner_covered_parents[owner_id] = covered
            else:
                self._owner_covered_parents.pop(owner_id, None)
        else:
            self._owner_watched_roots.pop(owner_id, None)
            self._owner_covered_parents.pop(owner_id, None)
        self._rebuild_observer()

    def clear_watched_roots(self, owner_id: str) -> None:
        """Unregister watched project skill roots for a session or workspace lifecycle."""
        removed_roots = self._owner_watched_roots.pop(owner_id, None) is not None
        removed_covered = self._owner_covered_parents.pop(owner_id, None) is not None
        if removed_roots or removed_covered:
            self._rebuild_observer()

    def notify_watched_path_changed(
        self,
        path: Path | str,
        *,
        owner_id: str | None = None,
        is_directory: bool | None = None,
        event_type: str = "",
    ) -> bool:
        """Invalidate skills catalog when a workspace file event hits a watched skill root."""
        if self._closed:
            return False
        roots = self._owner_watched_roots.get(owner_id, ()) if owner_id is not None else self._all_watched_roots()
        if not roots:
            return False
        normalized = self._normalize_path(path)
        resolved_is_dir = (
            normalized.is_dir() or (event_type in {"deleted", "moved"} and not normalized.exists())
            if is_directory is None
            else is_directory
        )
        if not self._path_matches_roots(normalized, roots, is_directory=resolved_is_dir, event_type=event_type):
            return False
        self._rebuild_observer()
        if threading.get_ident() == self._loop_thread_id:
            self._changed()
        else:
            self._loop.call_soon_threadsafe(self._changed)
        return True

    async def set_extra_roots(self, values: list[str]) -> None:
        if not isinstance(values, list) or any(not isinstance(value, str) or not Path(value).is_absolute() for value in values):
            raise ValueError("extraRoots must be an array of absolute paths")
        self.roots = tuple(dict.fromkeys(self._normalize_path(value) for value in values))
        if self._pending is not None and not self._pending.done():
            self._pending.cancel()
        self._pending = None
        self._dirty = False
        self._rebuild_observer(force=True)
        self.revision += 1
        await self._on_changed()

    def _changed(self):
        if self._closed:
            return
        self._dirty = True
        if self._pending is not None and not self._pending.done():
            return

        async def notify():
            while self._dirty:
                while (delay := self._next_allowed - self._loop.time()) > 0:
                    await asyncio.sleep(delay)
                self._dirty = False
                self.revision += 1
                self._next_allowed = self._loop.time() + self._throttle_seconds
                await self._on_changed()

        self._pending = asyncio.create_task(notify(), name="skills-extra-roots-changed")

    async def aclose(self):
        self._closed = True
        self._dirty = False
        self._owner_watched_roots.clear()
        self._owner_covered_parents.clear()
        self._scheduled_paths = ()
        if self._pending is not None:
            self._pending.cancel()
        if self._observer is not None:
            self._observer.stop()
            await asyncio.to_thread(self._observer.join)
        if self._pending is not None:
            try:
                await self._pending
            except asyncio.CancelledError:
                pass
