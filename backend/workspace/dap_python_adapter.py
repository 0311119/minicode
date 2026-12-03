"""Minimal standard DAP stdio adapter powered by Python's built-in bdb."""

from __future__ import annotations

import bdb
import json
import os
from pathlib import Path
import sys
import threading
import traceback
from typing import Any


_ADAPTER_FILE = os.path.realpath(__file__)
_STDLIB_PREFIXES = (
    os.path.realpath(os.path.dirname(bdb.__file__)),
)


def _safe_repr(value: Any, limit: int = 240) -> str:
    try:
        text = repr(value)
    except Exception as exc:
        text = f"<unrepresentable: {exc}>"
    if len(text) > limit:
        return text[: limit - 3] + "..."
    return text


class _DapStreamRedirector:
    def __init__(self, category: str, emitter) -> None:
        self._category = category
        self._emit = emitter
        self._buf = ""

    def write(self, data: str) -> int:
        if not data:
            return 0
        self._buf += data
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            self._emit("output", {"category": self._category, "output": line + "\n"})
        return len(data)

    def flush(self) -> None:
        if self._buf:
            self._emit("output", {"category": self._category, "output": self._buf})
            self._buf = ""


class _MiniCodeBdb(bdb.Bdb):
    def __init__(self, adapter: "PythonDapAdapter") -> None:
        super().__init__()
        self._adapter = adapter

    def _is_user_frame(self, frame: Any) -> bool:
        filename = os.path.realpath(frame.f_code.co_filename)
        if filename == _ADAPTER_FILE:
            return False
        if self._adapter.program_path and filename == self._adapter.program_path:
            return True
        for prefix in _STDLIB_PREFIXES:
            if filename.startswith(prefix + os.sep) and (
                filename.endswith("bdb.py")
                or filename.endswith("threading.py")
                or filename.endswith("runpy.py")
            ):
                return False
        return True

    def user_line(self, frame: Any) -> None:
        if not self._is_user_frame(frame):
            return
        filename = self.canonic(frame.f_code.co_filename)
        hit_break = bool(self.break_here(frame))
        if self._adapter.consume_initial_skip() and not hit_break:
            self.set_continue()
            return
        reason = "breakpoint" if hit_break else self._adapter.stop_reason
        self._adapter.on_paused(frame, reason=reason, description=f"Paused at {filename}:{frame.f_lineno}")

    def user_exception(self, frame: Any, exc_info: Any) -> None:
        if not self._is_user_frame(frame):
            return
        exc_type, exc_val, _ = exc_info
        if exc_type is bdb.BdbQuit:
            return
        self._adapter.on_paused(
            frame,
            reason="exception",
            description=f"{getattr(exc_type, '__name__', 'Exception')}: {exc_val}",
        )


class PythonDapAdapter:
    def __init__(self, stdin_stream, stdout_stream) -> None:
        self._in = stdin_stream
        self._out = stdout_stream
        self._write_lock = threading.Lock()
        self._seq = 1
        self._bdb = _MiniCodeBdb(self)
        self.program_path: str = ""
        self._program_args: list[str] = []
        self._program_cwd: str = os.getcwd()
        self._stop_on_entry: bool = False
        self._initial_skip: bool = False
        self.stop_reason: str = "step"
        self._resume_event = threading.Event()
        self._state_lock = threading.Lock()
        self._frames_by_id: dict[int, Any] = {}
        self._ordered_frames: list[Any] = []
        self._next_frame_id = 1
        self._var_refs: dict[int, list[dict[str, Any]]] = {}
        self._var_objects: dict[int, Any] = {}
        self._next_var_ref = 100
        self._target_thread: threading.Thread | None = None
        self._running = True
        self._quitting = False

    def consume_initial_skip(self) -> bool:
        with self._state_lock:
            if self._initial_skip:
                self._initial_skip = False
                return True
            return False

    def _next_seq(self) -> int:
        seq = self._seq
        self._seq += 1
        return seq

    def send_raw(self, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        header = f"Content-Length: {len(body)}\r\n\r\n".encode("ascii")
        with self._write_lock:
            self._out.write(header + body)
            self._out.flush()

    def send_event(self, event: str, body: dict[str, Any] | None = None) -> None:
        msg: dict[str, Any] = {
            "seq": self._next_seq(),
            "type": "event",
            "event": event,
        }
        if body is not None:
            msg["body"] = body
        self.send_raw(msg)

    def send_response(
        self,
        request: dict[str, Any],
        *,
        success: bool = True,
        body: dict[str, Any] | None = None,
        message: str | None = None,
    ) -> None:
        resp: dict[str, Any] = {
            "seq": self._next_seq(),
            "type": "response",
            "request_seq": request["seq"],
            "success": success,
            "command": request["command"],
        }
        if body is not None:
            resp["body"] = body
        if message is not None:
            resp["message"] = message
        self.send_raw(resp)

    def read_message(self) -> dict[str, Any] | None:
        content_length: int | None = None
        while True:
            line = self._in.readline()
            if not line:
                return None
            if line in (b"\r\n", b"\n"):
                break
            text = line.decode("ascii", errors="ignore").strip()
            if text.lower().startswith("content-length:"):
                content_length = int(text.split(":", 1)[1].strip())
        if content_length is None or content_length <= 0:
            return None
        raw = self._in.read(content_length)
        if not raw:
            return None
        return json.loads(raw.decode("utf-8"))

    def on_paused(self, frame: Any, *, reason: str, description: str) -> None:
        if self._quitting:
            self._bdb.set_quit()
            return
        with self._state_lock:
            self._frames_by_id.clear()
            self._ordered_frames.clear()
            self._var_refs.clear()
            self._var_objects.clear()
            cur = frame
            collected: list[Any] = []
            while cur is not None:
                if self._bdb._is_user_frame(cur):
                    collected.append(cur)
                cur = cur.f_back
            for f in collected:
                fid = self._next_frame_id
                self._next_frame_id += 1
                self._frames_by_id[fid] = f
                self._ordered_frames.append((fid, f))
            self._resume_event.clear()

        self.send_event(
            "stopped",
            {
                "reason": reason,
                "description": description,
                "threadId": 1,
                "allThreadsStopped": True,
            },
        )
        self._resume_event.wait()
        if self._quitting:
            self._bdb.set_quit()

    def _run_program(self) -> None:
        stdout_redir = _DapStreamRedirector("stdout", self.send_event)
        stderr_redir = _DapStreamRedirector("stderr", self.send_event)
        old_stdout, old_stderr = sys.stdout, sys.stderr
        old_argv = list(sys.argv)
        exit_code = 0
        try:
            sys.stdout = stdout_redir  # type: ignore[assignment]
            sys.stderr = stderr_redir  # type: ignore[assignment]
            sys.argv = [self.program_path, *self._program_args]
            if self._program_cwd and os.path.isdir(self._program_cwd):
                os.chdir(self._program_cwd)
            prog_dir = os.path.dirname(self.program_path)
            if prog_dir and prog_dir not in sys.path:
                sys.path.insert(0, prog_dir)
            source = Path(self.program_path).read_text(encoding="utf-8")
            code = compile(source, self.program_path, "exec")
            env: dict[str, Any] = {
                "__name__": "__main__",
                "__file__": self.program_path,
                "__package__": None,
            }
            self._bdb.run(code, env, env)
        except bdb.BdbQuit:
            exit_code = 0
        except Exception:
            exit_code = 1
            self.send_event("output", {"category": "stderr", "output": traceback.format_exc()})
        finally:
            stdout_redir.flush()
            stderr_redir.flush()
            sys.stdout = old_stdout
            sys.stderr = old_stderr
            sys.argv = old_argv
            self.send_event("exited", {"exitCode": exit_code})
            self.send_event("terminated", {})

    def handle_request(self, req: dict[str, Any]) -> None:
        cmd = req.get("command", "")
        args = req.get("arguments") or {}

        if cmd == "initialize":
            self.send_response(
                req,
                body={
                    "supportsConfigurationDoneRequest": True,
                    "supportsEvaluateForHovers": True,
                    "supportsTerminateRequest": True,
                },
            )
            self.send_event("initialized")
            return

        if cmd == "launch":
            program = str(args.get("program") or "").strip()
            if not program:
                self.send_response(req, success=False, message="program is required")
                return
            resolved = os.path.realpath(program)
            if not os.path.isfile(resolved):
                self.send_response(req, success=False, message=f"program not found: {resolved}")
                return
            self.program_path = self._bdb.canonic(resolved)
            self._program_args = [str(a) for a in (args.get("args") or [])]
            self._program_cwd = str(args.get("cwd") or os.path.dirname(resolved))
            self._stop_on_entry = bool(args.get("stopOnEntry", False))
            self.send_response(req)
            return

        if cmd == "setBreakpoints":
            source_path = str((args.get("source") or {}).get("path") or "").strip()
            if not source_path:
                self.send_response(req, body={"breakpoints": []})
                return
            canon = self._bdb.canonic(os.path.realpath(source_path))
            self._bdb.clear_all_file_breaks(canon)
            verified_bps: list[dict[str, Any]] = []
            for bp in args.get("breakpoints") or []:
                line = int(bp.get("line") or 0)
                condition = str(bp.get("condition") or "").strip() or None
                if line < 1:
                    verified_bps.append({"verified": False, "line": line})
                    continue
                err = self._bdb.set_break(canon, line, cond=condition)
                verified_bps.append(
                    {
                        "verified": err is None,
                        "line": line,
                        **({"message": err} if err else {}),
                    }
                )
            self.send_response(req, body={"breakpoints": verified_bps})
            return

        if cmd == "configurationDone":
            self.send_response(req)
            if self._target_thread is None:
                with self._state_lock:
                    self._initial_skip = not self._stop_on_entry
                    self.stop_reason = "entry" if self._stop_on_entry else "breakpoint"
                self._target_thread = threading.Thread(
                    target=self._run_program,
                    name="minicode-dap-target",
                    daemon=True,
                )
                self._target_thread.start()
            return

        if cmd == "threads":
            self.send_response(req, body={"threads": [{"id": 1, "name": "MainThread"}]})
            return

        if cmd == "stackTrace":
            frames: list[dict[str, Any]] = []
            with self._state_lock:
                for fid, f in self._ordered_frames:
                    frames.append(
                        {
                            "id": fid,
                            "name": f.f_code.co_name,
                            "source": {"path": self._bdb.canonic(f.f_code.co_filename)},
                            "line": int(f.f_lineno),
                            "column": 1,
                        }
                    )
            self.send_response(req, body={"stackFrames": frames, "totalFrames": len(frames)})
            return

        if cmd == "scopes":
            frame_id = int(args.get("frameId") or 0)
            with self._state_lock:
                frame = self._frames_by_id.get(frame_id)
                if frame is None and self._ordered_frames:
                    frame = self._ordered_frames[0][1]
                vars_list: list[dict[str, Any]] = []
                if frame is not None:
                    for name, val in list(frame.f_locals.items())[:80]:
                        if name.startswith("__") and name.endswith("__"):
                            continue
                        vars_list.append(self._make_var_entry(str(name), val))
                ref = self._next_var_ref
                self._next_var_ref += 1
                self._var_refs[ref] = vars_list
            self.send_response(
                req,
                body={
                    "scopes": [
                        {
                            "name": "Locals",
                            "variablesReference": ref,
                            "expensive": False,
                        }
                    ]
                },
            )
            return

        if cmd == "variables":
            ref = int(args.get("variablesReference") or 0)
            with self._state_lock:
                if ref in self._var_refs:
                    items = list(self._var_refs[ref])
                elif ref in self._var_objects:
                    items = self._expand_object_locked(self._var_objects[ref])
                    self._var_refs[ref] = items
                else:
                    items = []
            self.send_response(req, body={"variables": items})
            return

        if cmd == "evaluate":
            expr = str(args.get("expression") or "").strip()
            frame_id = args.get("frameId")
            with self._state_lock:
                frame = (
                    self._frames_by_id.get(int(frame_id))
                    if frame_id is not None
                    else (self._ordered_frames[0][1] if self._ordered_frames else None)
                )
            if frame is None:
                self.send_response(req, success=False, message="No active paused frame")
                return
            try:
                val = eval(expr, frame.f_globals, frame.f_locals)
                self.send_response(
                    req,
                    body={
                        "result": _safe_repr(val, limit=512),
                        "type": type(val).__name__,
                        "variablesReference": 0,
                    },
                )
            except Exception as exc:
                self.send_response(req, success=False, message=f"{type(exc).__name__}: {exc}")
            return

        if cmd in {"continue", "next", "stepIn", "stepOut"}:
            with self._state_lock:
                top_frame = self._ordered_frames[0][1] if self._ordered_frames else None
                if cmd == "continue":
                    self.stop_reason = "breakpoint"
                    self._bdb.set_continue()
                elif cmd == "next":
                    self.stop_reason = "step"
                    if top_frame is not None:
                        self._bdb.set_next(top_frame)
                    else:
                        self._bdb.set_step()
                elif cmd == "stepIn":
                    self.stop_reason = "step"
                    self._bdb.set_step()
                elif cmd == "stepOut":
                    self.stop_reason = "step"
                    if top_frame is not None:
                        self._bdb.set_return(top_frame)
                    else:
                        self._bdb.set_continue()
            self.send_response(req, body={"allThreadsContinued": True} if cmd == "continue" else {})
            self._resume_event.set()
            return

        if cmd in {"terminate", "disconnect"}:
            self._quitting = True
            self._bdb.set_quit()
            self._resume_event.set()
            self.send_response(req)
            if cmd == "disconnect":
                self._running = False
            return

        self.send_response(req, success=False, message=f"Unsupported DAP command: {cmd}")

    def _is_expandable(self, val: Any) -> bool:
        if isinstance(val, (dict, list, tuple, set)):
            return len(val) > 0
        if isinstance(val, (str, bytes, int, float, bool, type(None))):
            return False
        if callable(val) and not hasattr(val, "__dict__"):
            return False
        return hasattr(val, "__dict__") and bool(vars(val))

    def _make_var_entry(self, name: str, val: Any) -> dict[str, Any]:
        var_ref = 0
        if self._is_expandable(val):
            var_ref = self._next_var_ref
            self._next_var_ref += 1
            self._var_objects[var_ref] = val
        return {
            "name": name,
            "value": _safe_repr(val),
            "type": type(val).__name__,
            "variablesReference": var_ref,
        }

    def _expand_object_locked(self, obj: Any) -> list[dict[str, Any]]:
        children: list[dict[str, Any]] = []
        if isinstance(obj, dict):
            for k, v in list(obj.items())[:50]:
                children.append(self._make_var_entry(_safe_repr(k, limit=60), v))
        elif isinstance(obj, (list, tuple, set)):
            for idx, v in enumerate(list(obj)[:50]):
                children.append(self._make_var_entry(f"[{idx}]", v))
        elif hasattr(obj, "__dict__"):
            for k, v in list(vars(obj).items())[:50]:
                if str(k).startswith("__"):
                    continue
                children.append(self._make_var_entry(str(k), v))
        return children

    def serve_forever(self) -> None:
        while self._running:
            msg = self.read_message()
            if msg is None:
                self._quitting = True
                self._bdb.set_quit()
                self._resume_event.set()
                break
            if msg.get("type") == "request":
                self.handle_request(msg)


def main() -> None:
    adapter = PythonDapAdapter(sys.stdin.buffer, sys.stdout.buffer)
    adapter.serve_forever()


if __name__ == "__main__":
    main()
