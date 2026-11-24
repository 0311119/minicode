"""MiniCode's independent macOS receiver, using its own native window helper.

The Python session owns app approval and the original thread/turn. The native
process owns retained AX windows, window screenshots and targeted input.
Starting the helper never requests a macOS permission or enumerates a desktop.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys

from backend.mcp.native_cua_session import NativeCuaSession


IMPLEMENTATION = "minicode-macos"


def native_macos_helper_path() -> Path:
    architecture = {"arm64": "aarch64", "x86_64": "x86_64"}[platform.machine()]
    return Path(__file__).parent / "resources" / (architecture + "-apple-darwin") / "cua-macos"


def probe_native_macos(helper_path: Path | None = None):
    if sys.platform != "darwin":
        raise RuntimeError("MiniCode macOS Computer Use requires a macOS receiving interpreter")
    helper_path = helper_path if helper_path is not None else native_macos_helper_path()
    result = subprocess.run([str(helper_path), "--probe"], capture_output=True, text=True, check=True, timeout=10)
    receipt = json.loads(result.stdout)
    if (receipt["implementation"] != IMPLEMENTATION or receipt["platform"] != "darwin"
            or receipt["parentPid"] != os.getpid() or not receipt["ready"]):
        raise ConnectionError("The native executable did not confirm MiniCode's macOS receiver")
    return receipt


class MacDesktop:
    def __init__(self, helper_path):
        self.process = subprocess.Popen([str(helper_path)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
        self.sequence, self.closed, self.close_receipt = 0, False, None
        try:
            self.native_receipt = json.loads(self.process.stdout.readline())
            if (self.native_receipt["implementation"] != IMPLEMENTATION
                    or self.native_receipt["platform"] != "darwin"
                    or self.native_receipt["pid"] != self.process.pid
                    or self.native_receipt["parentPid"] != os.getpid()
                    or not self.native_receipt["ready"]):
                raise ConnectionError("The original native helper did not confirm its macOS process identity")
        except BaseException:
            self.close("native startup failed")
            raise

    def request(self, method, args):
        if self.closed:
            raise ConnectionError("The original macOS native receiving process is closed")
        self.sequence += 1
        self.process.stdin.write(json.dumps({"id": self.sequence, "method": method, "args": args}) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise ConnectionError("The original macOS native helper exited before replying")
        reply = json.loads(line)
        if reply["id"] != self.sequence:
            raise ConnectionError("macOS native reply belongs to another original request")
        if "error" in reply:
            raise RuntimeError(reply["error"])
        return reply["result"]

    def windows(self):
        return self.request("list_windows", {})

    def identity(self, hwnd):
        return self.request("identity", {"window_id": str(hwnd)})

    def summary(self, hwnd):
        return self.request("summary", {"window_id": str(hwnd)})

    def pin(self, hwnd, token):
        self.request("pin", {"window_id": str(hwnd), "target": token})

    def check_pin(self, hwnd, token):
        self.request("check_pin", {"window_id": str(hwnd), "target": token})

    def unpin(self, hwnd, token):
        if not self.closed:
            self.request("unpin", {"window_id": str(hwnd), "target": token})

    def authorize(self, hwnd, token):
        self.request("authorize", {"window_id": str(hwnd), "target": token})

    def state(self, hwnd, token):
        return self.request("get_state", {"window_id": str(hwnd), "target": token})

    def capture_target(self, hwnd, token):
        return self.request("screenshot", {"window_id": str(hwnd), "target": token})

    def input(self, hwnd, method, args, check_target):
        check_target()
        return self.request(method, {**args, "window_id": str(hwnd)})

    def close(self, reason):
        if self.closed:
            return self.close_receipt
        if self.process.poll() is None:
            self.process.terminate()
        # Drain the same original stdout/stderr while awaiting process close;
        # a large in-flight window image cannot block cancellation shutdown.
        output, errors = self.process.communicate()
        self.closed = True
        native_closed = next((json.loads(line) for line in output.splitlines()
            if '"nativeClosed"' in line), None)
        self.close_receipt = {"implementation": IMPLEMENTATION, "pid": self.process.pid,
            "code": self.process.returncode, "reason": reason, "native": native_closed, "stderr": errors}
        print(json.dumps({"native_cua_close": self.close_receipt}), file=sys.stderr, flush=True)
        if (self.process.returncode != 0 or native_closed is None
                or native_closed["pid"] != self.process.pid or native_closed["remainingTargetCount"] != 0):
            raise ConnectionError("Original macOS native process did not confirm cleanup: " + json.dumps(self.close_receipt))
        return self.close_receipt


def main():
    if sys.platform != "darwin":
        raise RuntimeError("MiniCode macOS Computer Use requires the actual macOS receiving interpreter")
    cleanups = json.loads(sys.argv[1])
    if cleanups:
        raise ValueError("macOS window nonces are owned by their original native process and cannot be transferred")
    desktop = MacDesktop(Path(sys.argv[3]))
    approval_store = None
    if sys.argv[2]:
        from backend.mcp.cua_approval_store import NativeAppApprovalStore
        approval_store = NativeAppApprovalStore(Path(sys.argv[2]))
    session = NativeCuaSession(desktop, approval_store)

    def terminate_original_receiver(_signal, _frame):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, terminate_original_receiver)
    print(json.dumps({"ready": True, "implementation": IMPLEMENTATION, "platform": sys.platform,
        "native": desktop.native_receipt, "cleanedTargetCount": 0}), flush=True)
    try:
        for line in sys.stdin:
            request = json.loads(line)
            try:
                result = session.dispatch(request["method"], request["args"], request["owner"])
                response = {"id": request["id"], "result": result}
            except Exception as error:
                response = {"id": request["id"], "error": f"{type(error).__name__}: {error}"}
            print(json.dumps(response), flush=True)
    finally:
        try:
            desktop.close("original receiving helper closed")
        finally:
            session.close()


if __name__ == "__main__":
    main()
