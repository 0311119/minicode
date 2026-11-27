"""PTY transport under the command owner's existing sandbox and lifecycle."""
from __future__ import annotations

import asyncio
import errno
import json
import os
import struct
import sys
from contextlib import ExitStack
from pathlib import Path

from backend.subprocesses import spawn_exec, spawn_shell


class _UnixPtyStdin:
    """Async write interface over a single shared non-blocking Unix PTY master fd."""

    def __init__(self, channel: _UnixPtyChannel):
        self._channel = channel

    def write(self, data: bytes | bytearray | memoryview) -> None:
        self._channel.write(data)

    async def drain(self) -> None:
        await self._channel.drain()

    def close(self) -> None:
        self._channel.close_stdin()

    def is_closing(self) -> bool:
        return self._channel.is_stdin_closing()

    async def wait_closed(self) -> None:
        await self._channel.wait_closed()

    def fileno(self) -> int:
        return self._channel.fileno()

    def get_extra_info(self, name: str, default=None):
        if name == "pipe":
            return self
        return default


class _UnixPtyChannel:
    """Own a single non-blocking PTY master fd so libuv/uvloop never steals reads via a duplicate write pipe."""

    def __init__(self, loop: asyncio.AbstractEventLoop, master_fd: int):
        self._loop = loop
        self._fd: int | None = master_fd
        self.reader = asyncio.StreamReader()
        self.stdin = _UnixPtyStdin(self)
        self._reader_active = False
        self._writer_active = False
        self._reader_done = False
        self._stdin_closed = False
        self._write_buf = bytearray()
        self._write_error: BaseException | None = None
        self._drain_waiters: list[asyncio.Future[None]] = []
        self._closed_future: asyncio.Future[None] = loop.create_future()

    def start_reader(self) -> None:
        if self._fd is None or self._reader_active or self._reader_done:
            return
        self._loop.add_reader(self._fd, self._on_readable)
        self._reader_active = True

    def _stop_reader(self) -> None:
        if self._reader_active and self._fd is not None and not self._loop.is_closed():
            self._loop.remove_reader(self._fd)
        self._reader_active = False

    def _start_writer(self) -> None:
        if self._fd is None or self._writer_active or self._reader_done:
            return
        self._loop.add_writer(self._fd, self._on_writable)
        self._writer_active = True

    def _stop_writer(self) -> None:
        if self._writer_active and self._fd is not None and not self._loop.is_closed():
            self._loop.remove_writer(self._fd)
        self._writer_active = False

    def _wake_drain_waiters(self, exc: BaseException | None = None) -> None:
        if not self._drain_waiters:
            return
        waiters = self._drain_waiters
        self._drain_waiters = []
        for waiter in waiters:
            if waiter.done():
                continue
            if exc is None:
                waiter.set_result(None)
            else:
                waiter.set_exception(exc)

    def _finish_reader(self, exc: BaseException | None) -> None:
        self._stop_reader()
        self._reader_done = True
        if exc is None:
            self.reader.feed_eof()
        else:
            self.reader.set_exception(exc)
        if self._write_buf or self._drain_waiters:
            self._stop_writer()
            self._write_buf.clear()
            err = exc if isinstance(exc, OSError) else BrokenPipeError("PTY slave closed")
            if self._write_error is None:
                self._write_error = err
            self._wake_drain_waiters(err)
        self._maybe_close_fd()

    def _on_readable(self) -> None:
        if self._fd is None or self._reader_done:
            return
        try:
            while True:
                chunk = os.read(self._fd, 65536)
                if not chunk:
                    self._finish_reader(None)
                    return
                self.reader.feed_data(chunk)
        except BlockingIOError:
            return
        except OSError as exc:
            # A Unix PTY reports EIO (and occasionally ENXIO on teardown) when its last slave closes.
            self._finish_reader(None if exc.errno in (errno.EIO, errno.ENXIO) else exc)

    def _on_writable(self) -> None:
        if self._fd is None or not self._write_buf:
            self._stop_writer()
            self._wake_drain_waiters()
            self._maybe_close_fd()
            return
        try:
            while self._write_buf:
                written = os.write(self._fd, self._write_buf)
                if written <= 0:
                    return
                del self._write_buf[:written]
        except BlockingIOError:
            return
        except OSError as exc:
            self._stop_writer()
            self._write_buf.clear()
            err = BrokenPipeError(exc.errno, exc.strerror) if exc.errno in (errno.EPIPE, errno.EIO, errno.EBADF, errno.ENXIO) else exc
            if self._write_error is None:
                self._write_error = err
            self._wake_drain_waiters(err)
            self._maybe_close_fd()
            return
        self._stop_writer()
        self._wake_drain_waiters()
        self._maybe_close_fd()

    def write(self, data: bytes | bytearray | memoryview) -> None:
        view = memoryview(data)
        if not view or self._stdin_closed or self._fd is None or self._write_error is not None:
            return
        if self._reader_done:
            self._write_error = BrokenPipeError("PTY slave closed")
            return
        if self._write_buf:
            self._write_buf.extend(view)
            return
        try:
            written = os.write(self._fd, view)
        except BlockingIOError:
            self._write_buf.extend(view)
            self._start_writer()
            return
        except OSError as exc:
            err = BrokenPipeError(exc.errno, exc.strerror) if exc.errno in (errno.EPIPE, errno.EIO, errno.EBADF, errno.ENXIO) else exc
            self._write_error = err
            self._wake_drain_waiters(err)
            return
        if written < len(view):
            self._write_buf.extend(view[written:])
            self._start_writer()

    async def drain(self) -> None:
        if self._write_error is not None:
            raise self._write_error
        await asyncio.sleep(0)
        if self._write_error is not None:
            raise self._write_error
        if not self._write_buf:
            return
        waiter = self._loop.create_future()
        self._drain_waiters.append(waiter)
        try:
            await waiter
        finally:
            if waiter in self._drain_waiters:
                self._drain_waiters.remove(waiter)

    def is_stdin_closing(self) -> bool:
        return self._stdin_closed or self._reader_done or self._fd is None

    def close_stdin(self) -> None:
        self._stdin_closed = True
        if self._reader_done:
            self._stop_writer()
            self._write_buf.clear()
            self._wake_drain_waiters(BrokenPipeError("PTY slave closed"))
        self._maybe_close_fd()

    async def wait_closed(self) -> None:
        await asyncio.shield(self._closed_future)

    def fileno(self) -> int:
        if self._fd is None:
            raise OSError(errno.EBADF, "PTY master fd is closed")
        return self._fd

    def _maybe_close_fd(self) -> None:
        if self._fd is None or not self._reader_done or not self._stdin_closed or self._write_buf:
            return
        self._close_fd_now()

    def abort(self) -> None:
        self._stdin_closed = True
        self._reader_done = True
        self._write_buf.clear()
        self._wake_drain_waiters(BrokenPipeError("PTY aborted"))
        self._close_fd_now()

    def _close_fd_now(self) -> None:
        self._stop_reader()
        self._stop_writer()
        fd = self._fd
        if fd is not None:
            self._fd = None
            try:
                os.close(fd)
            except OSError:
                pass
        if not self._closed_future.done():
            self._closed_future.set_result(None)

    def __del__(self) -> None:
        fd = getattr(self, "_fd", None)
        if fd is not None:
            try:
                if not self._loop.is_closed():
                    if self._reader_active:
                        self._loop.remove_reader(fd)
                    if self._writer_active:
                        self._loop.remove_writer(fd)
            except Exception:
                pass
            self._fd = None
            try:
                os.close(fd)
            except OSError:
                pass


class PtyProcess:
    def __init__(self, process, stdout, stdin):
        self._process = process
        self.stdout = stdout
        self.stdin = stdin
        self.stderr = None

    @property
    def pid(self):
        return self._process.pid

    @property
    def returncode(self):
        return self._process.returncode

    async def wait(self):
        exit_code = await self._process.wait()
        self.stdin.close()
        return exit_code

    def poll(self):
        return self.returncode

    def kill(self):
        self._process.kill()

    def terminate(self):
        self._process.terminate()

    async def resize(self, cols: int, rows: int):
        import fcntl
        import termios

        pipe = self.stdin.get_extra_info("pipe")
        fcntl.ioctl(pipe.fileno(), termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        return True


class _WindowsPtyControl:
    def __init__(self, owner: ExitStack):
        import msvcrt
        import subprocess

        request_read, request_write = os.pipe()
        self._request_read = owner.enter_context(os.fdopen(request_read, "rb", buffering=0))
        self._request_write = owner.enter_context(os.fdopen(request_write, "wb", buffering=0))
        response_read, response_write = os.pipe()
        self._response_read = owner.enter_context(os.fdopen(response_read, "rb"))
        self._response_write = owner.enter_context(os.fdopen(response_write, "wb", buffering=0))
        os.set_inheritable(request_read, True)
        os.set_inheritable(response_write, True)
        self.handles = (msvcrt.get_osfhandle(request_read), msvcrt.get_osfhandle(response_write))
        self.startupinfo = subprocess.STARTUPINFO(lpAttributeList={"handle_list": list(self.handles)})
        self._lock = asyncio.Lock()

    def release_child_ends(self):
        self._request_read.close()
        self._response_write.close()

    def _resize(self, cols: int, rows: int):
        self._request_write.write(struct.pack("!HH", cols, rows))
        response = self._response_read.readline()
        if not response:
            raise EOFError("the original Windows PTY resize channel closed")
        result = json.loads(response)
        if "error" in result:
            raise RuntimeError(result["error"])
        return result["resized"]

    async def resize(self, cols: int, rows: int):
        from backend.async_cleanup import to_thread_cancel_safe

        async with self._lock:
            return await to_thread_cancel_safe(self._resize, cols, rows)

    async def close(self):
        async with self._lock:
            self._request_write.close()
            self._response_read.close()


class _WindowsPtyProcess(PtyProcess):
    def __init__(self, process, control):
        super().__init__(process, process.stdout, process.stdin)
        self.stderr = process.stderr
        self._control = control

    async def resize(self, cols: int, rows: int):
        return await self._control.resize(cols, rows)

    async def wait(self):
        exit_code = await super().wait()
        await self._control.close()
        return exit_code


def _make_attach_controlling_terminal(slave_fd: int, slave_rdev: int):
    def _attach_controlling_terminal() -> None:
        import fcntl
        import termios

        # Under uvloop, preexec_fn executes before libuv creates the new session
        # or redirects fd 0..2 to the PTY slave, unlike selector asyncio.
        if os.getsid(0) != os.getpid():
            os.setsid()
        target_fd = slave_fd
        try:
            if os.isatty(0) and os.fstat(0).st_rdev == slave_rdev:
                target_fd = 0
        except OSError:
            pass
        fcntl.ioctl(target_fd, termios.TIOCSCTTY, 0)

    return _attach_controlling_terminal


async def spawn_pty(command: str | list[str], *, cwd: str | Path | None, env: dict[str, str],
        pass_fds: tuple[int, ...] = (), on_exit=None, creationflags: int | None = None, on_created=None,
        resizable: bool = False):
    if sys.platform == "win32":
        from backend.sandbox.windows_native import pty_command

        argv = command if isinstance(command, list) else [env.get("COMSPEC", "cmd.exe"), "/c", command]
        # Source codex-utils-pty owns ConPTY and its Job Object. The Python owner
        # still owns the wrapper process, captured output and exact tree cancel.
        kwargs = {"creationflags": creationflags} if creationflags is not None else {}
        if resizable:
            with ExitStack() as owner:
                control = _WindowsPtyControl(owner)
                process = await spawn_exec(*pty_command(argv, cwd=cwd, control_handles=control.handles),
                    cwd=str(cwd) if cwd else None, env=env, on_exit=on_exit,
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                    startupinfo=control.startupinfo, **kwargs)
                control.release_child_ends()
                if on_created is not None:
                    on_created(process)
                owner.pop_all()
                return _WindowsPtyProcess(process, control)
        process = await spawn_exec(*pty_command(argv, cwd=cwd), cwd=str(cwd) if cwd else None,
                                env=env, on_exit=on_exit, stdin=asyncio.subprocess.PIPE,
                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, **kwargs)
        if on_created is not None:
            on_created(process)
        return process

    import fcntl
    import struct
    import termios

    master, slave = os.openpty()
    channel = None
    handed_off = False
    try:
        os.set_blocking(master, False)
        slave_rdev = os.fstat(slave).st_rdev
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
        kwargs = {"cwd": str(cwd) if cwd else None, "env": env, "stdin": slave, "stdout": slave,
                  "stderr": slave, "preexec_fn": _make_attach_controlling_terminal(slave, slave_rdev),
                  "on_exit": on_exit}
        if pass_fds:
            kwargs["pass_fds"] = pass_fds
        loop = asyncio.get_running_loop()
        channel = _UnixPtyChannel(loop, master)
        channel.start_reader()
        process = (await spawn_exec(*command, **kwargs) if isinstance(command, list)
                   else await spawn_shell(command, **kwargs))
        handed_off = True
        return PtyProcess(process, channel.reader, channel.stdin)
    finally:
        os.close(slave)
        if not handed_off:
            if channel is not None:
                channel.abort()
            else:
                os.close(master)
