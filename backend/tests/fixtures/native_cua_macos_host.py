"""Controlled macOS native wire fixture; no AX, capture or input API is imported."""
import json
import os
from pathlib import Path
import signal
import sys
import threading


PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII="
IDENTITY = {"pid": 91, "created": 123.5, "executable": "/fixture/Mac Editor.app/Contents/MacOS/editor",
    "bundle_id": "fixture.mac.editor", "app_id": "fixture.mac.editor", "name": "Fixture Mac Editor"}


def emit(value):
    print(json.dumps(value), flush=True)


def record(value):
    with Path(os.environ["MINICODE_CUA_FIXTURE_LOG"]).open("a", encoding="utf-8") as stream:
        stream.write(json.dumps({"native_mac": True, "pid": os.getpid(), **value}) + "\n")


def main():
    ready = {"ready": True, "implementation": os.environ.get("MINICODE_CUA_FIXTURE_IMPLEMENTATION", "minicode-macos"),
        "platform": "darwin", "pid": os.getpid(), "parentPid": os.getppid(), "architecture": "controlled-wire"}
    if sys.argv[1:] == ["--probe"]:
        emit(ready)
        return
    pins = {}
    large_image = None
    release_image = threading.Event()

    def cancelled(_signal, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, cancelled)
    record({"ready": ready})
    emit(ready)
    try:
        for line in sys.stdin:
            request = json.loads(line)
            method, args = request["method"], request["args"]
            record({"method": method, "args": args})
            if method == "list_windows":
                result = [{"window_id": "11", "pid": 91, "title": "Controlled Mac window", "bundle_id": IDENTITY["bundle_id"]}]
            elif method == "identity":
                result = IDENTITY
            elif method == "summary":
                result = {"title": "Controlled Mac window", "bounds": {"x": 30, "y": 40, "width": 100, "height": 80}}
            elif method == "pin":
                pins[args["target"]] = {"window_id": args["window_id"], "approved": False}
                result = None
            else:
                pin = pins[args["target"]]
                assert pin["window_id"] == args["window_id"]
                result = None
                if method == "unpin":
                    del pins[args["target"]]
                elif method == "authorize":
                    pin["approved"] = True
                elif method != "check_pin":
                    assert pin["approved"]
                    if method == "get_state":
                        result = {"title": "Controlled Mac window", "bounds": {"x": 30, "y": 40, "width": 100, "height": 80},
                            "axTree": {"role": "AXWindow", "children": [{"role": "AXTextArea", "value": "unsaved fixture draft"}]}}
                    elif method == "screenshot":
                        result = {"mimeType": "image/png", "data": PNG, "width": 1, "height": 1}
                        if os.environ.get("MINICODE_CUA_FIXTURE_BLOCK") == "1":
                            def write_large_image():
                                release_image.wait()
                                emit({"id": request["id"], "result": {**result, "data": "x" * 8_000_000}})
                            large_image = threading.Thread(target=write_large_image)
                            large_image.start()
                            record({"blocked": True, "originalParentPid": os.getppid()})
                            threading.Event().wait()
            emit({"id": request["id"], "result": result})
    finally:
        release_image.set()
        if large_image is not None:
            large_image.join()
        pins.clear()
        receipt = {"nativeClosed": True, "implementation": "minicode-macos", "pid": os.getpid(),
            "parentPid": os.getppid(), "remainingTargetCount": 0, "releaseEventCount": 0}
        record({"closed": receipt})
        emit(receipt)


if __name__ == "__main__":
    main()
