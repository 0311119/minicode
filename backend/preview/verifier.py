"""Health checks for live preview URLs."""
from __future__ import annotations

import asyncio
import time
from dataclasses import asdict, dataclass
import ipaddress
from typing import Any, TYPE_CHECKING
from urllib.parse import urljoin, urlparse

from backend.permissions.network import (
    actual_peer_network_error,
    assess_network_url,
    connected_peer_ip,
    snapshot_response_extensions,
)

if TYPE_CHECKING:
    from backend.preview.launcher import PreviewLaunchProcess


class PreviewProcessChangedError(RuntimeError):
    pass


class _PreviewURLChangedError(PreviewProcessChangedError):
    pass


@dataclass(frozen=True)
class PreviewVerification:
    url: str
    ok: bool
    status_code: int | None
    elapsed_ms: int
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class _PreviewResponseSnapshot:
    status_code: int
    url: str
    headers: Any
    extensions: dict[str, Any]


async def _get_preview_response(client: Any, url: str) -> Any:
    """Capture the connected peer before httpcore closes a streamed socket."""

    stream_method = getattr(client, "stream", None)
    if callable(stream_method):
        async with stream_method("GET", url) as response:
            return _PreviewResponseSnapshot(
                status_code=int(response.status_code),
                url=str(getattr(response, "url", url) or url),
                headers=response.headers,
                extensions=snapshot_response_extensions(response),
            )
    return await client.get(url)


async def _await_or_process_stopped(
    awaitable: Any,
    process: PreviewLaunchProcess | None,
    *,
    url: str | None = None,
) -> Any:
    """Await a probe step while aborting immediately if the preview process stops."""
    if process is None:
        return await awaitable
    stop_event = getattr(process, "_stop_event", None)
    exit_event = getattr(process, "_exit_event", None)
    if not process.is_active or (stop_event is not None and stop_event.is_set()):
        if asyncio.iscoroutine(awaitable):
            awaitable.close()
        raise PreviewProcessChangedError(
            "Preview process stopped or restarted before verification completed."
        )
    if url is not None and process.effective_url != url:
        if asyncio.iscoroutine(awaitable):
            awaitable.close()
        raise _PreviewURLChangedError("Preview address changed before verification completed.")
    url_event = getattr(process, "_url_changed_event", None) if url is not None else None
    if url_event is not None:
        url_event.clear()
    task = asyncio.ensure_future(awaitable)
    waiters: set[asyncio.Task[Any]] = {task}
    stop_task: asyncio.Task[Any] | None = (
        asyncio.create_task(stop_event.wait()) if stop_event is not None else None
    )
    exit_task: asyncio.Task[Any] | None = (
        asyncio.create_task(exit_event.wait()) if exit_event is not None else None
    )
    url_task: asyncio.Task[Any] | None = (
        asyncio.create_task(url_event.wait()) if url_event is not None else None
    )
    if stop_task is not None:
        waiters.add(stop_task)
    if exit_task is not None:
        waiters.add(exit_task)
    if url_task is not None:
        waiters.add(url_task)
    try:
        done, _ = await asyncio.wait(waiters, return_when=asyncio.FIRST_COMPLETED)
        if task not in done:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            if process.is_active and url_task is not None and url_task in done:
                raise _PreviewURLChangedError("Preview address changed before verification completed.")
            raise PreviewProcessChangedError(
                "Preview process stopped or restarted before verification completed."
            )
        result = task.result()
    finally:
        for watcher in (stop_task, exit_task, url_task):
            if watcher is not None and not watcher.done():
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    if not process.is_active or (stop_event is not None and stop_event.is_set()):
        raise PreviewProcessChangedError(
            "Preview process stopped or restarted before verification completed."
        )
    if url is not None and process.effective_url != url:
        raise _PreviewURLChangedError("Preview address changed before verification completed.")
    return result


async def wait_until_ready(
    url: str,
    *,
    timeout: float | None = None,
    interval: float | None = None,
    process: PreviewLaunchProcess | None = None,
) -> PreviewVerification:
    """Poll until the preview responds or the caller's deadline expires."""
    total_timeout = max(0.0, float(timeout)) if timeout is not None else None
    poll_interval = max(0.0, float(interval)) if interval is not None else 1.0
    started = time.monotonic()
    while True:
        current_url = process.effective_url if process is not None else url
        remaining = total_timeout - (time.monotonic() - started) if total_timeout is not None else None
        try:
            last = await verify_preview_url(current_url, timeout=remaining, process=process)
            if last.ok or total_timeout is None:
                return last
            remaining = total_timeout - (time.monotonic() - started)
            if remaining <= 0:
                return last
            await _await_or_process_stopped(
                asyncio.sleep(min(poll_interval, remaining)), process, url=current_url,
            )
            if time.monotonic() - started >= total_timeout:
                return last
        except _PreviewURLChangedError:
            # A late response from the obsolete URL cannot verify this process.
            # Retrying the current address consumes the same original deadline.
            if total_timeout is not None and time.monotonic() - started >= total_timeout:
                return PreviewVerification(
                    url=process.effective_url if process is not None else url,
                    ok=False, status_code=None, elapsed_ms=int((time.monotonic() - started) * 1000),
                    error="Preview address changed before the readiness deadline.",
                )


async def verify_preview_url(
    url: str,
    timeout: float | None = None,
    *,
    process: PreviewLaunchProcess | None = None,
) -> PreviewVerification:
    return await _await_or_process_stopped(
        _verify_preview_url_http(url, timeout),
        process,
        url=url,
    )


async def _verify_preview_url_http(url: str, timeout: float | None) -> PreviewVerification:
    started = time.perf_counter()
    allowed, reason = await asyncio.to_thread(_preview_target_allowed, url)
    if not allowed:
        return PreviewVerification(
            url=url,
            ok=False,
            status_code=None,
            elapsed_ms=0,
            error=reason,
        )
    try:
        import httpx

        request_timeout = 10.0 if timeout is None else max(0.1, float(timeout))
        async with httpx.AsyncClient(
            timeout=request_timeout,
            follow_redirects=False,
            trust_env=False,
        ) as client:
            current = url
            response = None
            visited: set[str] = set()
            redirects = 0
            while True:
                if current in visited:
                    raise RuntimeError("Preview redirect loop detected")
                visited.add(current)
                # Re-resolve immediately before every network operation.  This
                # does not replace a socket-level IP pin, but it closes the
                # common stale-assessment path and applies the same policy to
                # every redirect hop instead of trusting the first DNS result.
                allowed, reason = await asyncio.to_thread(_preview_target_allowed, current)
                if not allowed:
                    raise RuntimeError(reason)
                response = await _get_preview_response(client, current)
                peer_error = _response_peer_network_error(response, current)
                if peer_error:
                    raise RuntimeError(peer_error)
                response_url = str(getattr(response, "url", current) or current)
                allowed, reason = await asyncio.to_thread(
                    _preview_target_allowed,
                    response_url,
                )
                if not allowed:
                    raise RuntimeError(reason)
                if response.status_code not in {301, 302, 303, 307, 308}:
                    break
                if redirects >= client.max_redirects:
                    raise RuntimeError("Too many preview redirects")
                location = response.headers.get("location")
                if not location:
                    break
                redirect_url = urljoin(current, location)
                if _url_origin(redirect_url) != _url_origin(current):
                    raise RuntimeError("Preview verification will not follow a cross-origin redirect")
                current = redirect_url
                redirects += 1
            if response is None:
                raise RuntimeError("Preview verification returned no response")
        elapsed = int((time.perf_counter() - started) * 1000)
        return PreviewVerification(
            url=url,
            ok=response.status_code < 500,
            status_code=response.status_code,
            elapsed_ms=elapsed,
            error="" if response.status_code < 500 else f"HTTP {response.status_code}",
        )
    except Exception as exc:
        elapsed = int((time.perf_counter() - started) * 1000)
        error = str(exc) or exc.__class__.__name__
        return PreviewVerification(
            url=url,
            ok=False,
            status_code=None,
            elapsed_ms=elapsed,
            error=error,
        )


def _preview_target_allowed(url: str) -> tuple[bool, str]:
    parsed = urlparse(str(url or "").strip())
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
        return False, "Only http(s) preview URLs with a host can be verified"
    try:
        parsed.port
    except ValueError:
        return False, "Preview URL port is invalid"
    host = parsed.hostname.strip().lower().rstrip(".")
    if host in {"localhost", "localhost.localdomain"} or host.endswith(".localhost"):
        return True, ""
    try:
        if ipaddress.ip_address(host).is_loopback:
            return True, ""
    except ValueError:
        pass
    assessment = assess_network_url(url)
    if assessment.allowed:
        return True, ""
    return False, f"Preview target is blocked: {assessment.reason}"


def _url_origin(url: str) -> tuple[str, str, int] | None:
    parsed = urlparse(str(url or "").strip())
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if scheme not in {"http", "https"} or not host:
        return None
    try:
        port = parsed.port or (443 if scheme == "https" else 80)
    except ValueError:
        return None
    return scheme, host, int(port)


def _response_peer_network_error(response: Any, target_url: str) -> str:
    """Detect DNS rebinding after httpx has opened the socket.

    Localhost/loopback previews are intentional and remain valid.  For a
    public hostname, a direct peer in loopback/private/link-local/reserved
    space is rejected even when the preflight DNS lookup was public.
    """

    parsed = urlparse(str(target_url or "").strip())
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if host in {"localhost", "localhost.localdomain"} or host.endswith(".localhost"):
        return ""
    try:
        if ipaddress.ip_address(host).is_loopback:
            return ""
    except ValueError:
        pass
    error = actual_peer_network_error(response, target_url)
    if error.startswith("Network connection resolved a public hostname"):
        peer_ip = connected_peer_ip(response) or "unknown"
        return f"Preview connection resolved a public hostname to a local or private peer ({peer_ip})"
    if error.startswith("Network connection peer could not be verified"):
        return "Preview connection peer could not be verified (transport hid the socket peer)"
    return error
