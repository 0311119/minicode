"""Review-only adapter for one explicitly owned, present-empty macOS policy.

Importing this module does not import MiniCode, install the adapter, or start
anything. Installation is a separately authorized audit action in a fresh owned
source copy. The unchanged filesystem/network/process fence remains mandatory.
"""

from __future__ import annotations

import hashlib
import re
import stat
import sys
from dataclasses import dataclass
from pathlib import Path
from types import FunctionType, ModuleType
from typing import Any, Callable

PREPARATION_ROOT = Path(
    "/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/"
    "app-host-preparation"
)
MANAGED_SOURCE_SHA256 = (
    "ad0848401b22cc015f9bb825fc3b89bfdc96c97a01283dc455b7749fb10d06ca"
)
EMPTY_PLATFORM_POLICY = (
    b'<?xml version="1.0" encoding="UTF-8"?>\n'
    b'<plist version="1.0">\n'
    b'<dict/>\n'
    b'</plist>\n'
)
POLICY_SHA256 = hashlib.sha256(EMPTY_PLATFORM_POLICY).hexdigest()
PLATFORM_CALL_BUDGET = 2


class OwnedPlatformPolicyError(RuntimeError):
    """Audit preparation failed; never substitute an empty success for it."""


def _plain_owned_file(runtime_root: Path, candidate: Path) -> Path:
    """Reject path escape and symlinks without resolving an external target."""
    if not candidate.is_absolute() or ".." in candidate.parts:
        raise OwnedPlatformPolicyError("Owned input requires a plain absolute path")
    try:
        relative = candidate.relative_to(runtime_root)
    except ValueError as exc:
        raise OwnedPlatformPolicyError("Input is outside this owned attempt") from exc
    cursor = runtime_root
    for part in relative.parts[:-1]:
        cursor = cursor / part
        mode = cursor.lstat().st_mode
        if not stat.S_ISDIR(mode):
            raise OwnedPlatformPolicyError(f"Owned parent is not a plain directory: {cursor}")
    if not stat.S_ISREG(candidate.lstat().st_mode):
        raise OwnedPlatformPolicyError(f"Owned input is not a plain regular file: {candidate}")
    return candidate


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _source_function(module: ModuleType, name: str, source_file: Path) -> Callable[..., Any]:
    function = getattr(module, name, None)
    if (
        not isinstance(function, FunctionType)
        or function.__name__ != name
        or function.__module__ != "backend.managed_settings"
        or Path(function.__code__.co_filename) != source_file
    ):
        raise OwnedPlatformPolicyError(f"Unexpected or already replaced source leaf: {name}")
    return function


@dataclass
class Installation:
    """Own only this module binding; restore without overwriting other changes."""

    module: ModuleType
    original: Callable[..., Any]
    replacement: Callable[..., Any]
    events: list[dict[str, Any]]

    def restore(self) -> None:
        if getattr(self.module, "_load_admin_platform_settings", None) is not self.replacement:
            raise OwnedPlatformPolicyError("Adapter binding changed; refusing to overwrite it")
        self.module._load_admin_platform_settings = self.original


def install_owned_platform_policy(
    *,
    managed_module: ModuleType,
    runtime_root: Path,
    expected_adapter_sha256: str,
    reviewed_plan_authorized: bool = False,
) -> Installation:
    """Install one audited source fixture, never a new production config option.

    The caller must establish the unchanged I/O fence first, import
    backend.managed_settings from this attempt's owned source copy, then call
    this function only after separate review authorization. A True argument
    alone is not authorization. No backend.main import belongs to this probe.
    """
    if reviewed_plan_authorized is not True:
        raise OwnedPlatformPolicyError("This preparation has no execution authorization")
    if sys.platform != "darwin":
        raise OwnedPlatformPolicyError("This fixture plan is only for the actual macOS host")
    runtime_root = Path(runtime_root)
    if (
        not runtime_root.is_absolute()
        or runtime_root.parent != PREPARATION_ROOT
        or re.fullmatch(r"attempt-[A-Za-z0-9_-]+", runtime_root.name) is None
    ):
        raise OwnedPlatformPolicyError("Use one fresh attempt directly below the reviewed scope")
    for directory in (PREPARATION_ROOT, runtime_root):
        if not stat.S_ISDIR(directory.lstat().st_mode):
            raise OwnedPlatformPolicyError(f"Owned root is not a plain directory: {directory}")
    if re.fullmatch(r"[0-9a-f]{64}", expected_adapter_sha256) is None:
        raise OwnedPlatformPolicyError("An independently pinned adapter digest is required")

    adapter_file = _plain_owned_file(
        runtime_root, runtime_root / "isolation" / "owned_platform_policy.py"
    )
    source_file = _plain_owned_file(
        runtime_root, runtime_root / "source" / "backend" / "managed_settings.py"
    )
    policy_file = _plain_owned_file(
        runtime_root, runtime_root / "config-inputs" / "platform-policy.plist"
    )
    if Path(__file__) != adapter_file or _digest(adapter_file) != expected_adapter_sha256:
        raise OwnedPlatformPolicyError("Adapter is not the pinned owned copy")
    if (
        not isinstance(managed_module, ModuleType)
        or managed_module.__name__ != "backend.managed_settings"
        or Path(str(getattr(managed_module, "__file__", ""))) != source_file
        or _digest(source_file) != MANAGED_SOURCE_SHA256
    ):
        raise OwnedPlatformPolicyError("Managed source is not the unchanged pinned owned copy")
    if _digest(policy_file) != POLICY_SHA256:
        raise OwnedPlatformPolicyError("Policy bytes are not the reviewed present-empty fixture")

    original = _source_function(managed_module, "_load_admin_platform_settings", source_file)
    parse_plist = _source_function(managed_module, "_load_plist_settings", source_file)
    events: list[dict[str, Any]] = []
    calls = 0

    def read_owned_platform_policy() -> Any:
        nonlocal calls
        calls += 1
        if calls > PLATFORM_CALL_BUDGET:
            events.append({"event": "platform-fixture-budget-rejected", "call": calls})
            raise OwnedPlatformPolicyError("Platform source call budget exhausted; stop this probe")
        _plain_owned_file(runtime_root, policy_file)
        if _digest(policy_file) != POLICY_SHA256 or _digest(source_file) != MANAGED_SOURCE_SHA256:
            raise OwnedPlatformPolicyError("Owned fixture or source changed before read")

        # The production parser and validation are unchanged. Its actual owned
        # source location remains visible; no system source is impersonated.
        result = parse_plist(policy_file)
        event = {
            "event": "explicit-owned-platform-policy-read",
            "call": calls,
            "path": str(policy_file),
            "sha256": POLICY_SHA256,
            "source_kind": result.source_kind,
            "source_location": result.source_location,
            "present": result.present,
            "configured": result.configured,
            "validation_errors": list(result.validation_errors),
        }
        events.append(event)
        if _digest(policy_file) != POLICY_SHA256:
            raise OwnedPlatformPolicyError("Policy changed during the production parse")
        if (
            result.source_kind != "plist"
            or result.source_location != str(policy_file)
            or result.present is not True
            or result.configured is not False
            or dict(result.settings) != {}
            or result.validation_errors
        ):
            raise OwnedPlatformPolicyError(
                "Production parser did not yield the declared present-empty policy; "
                "preserve this preparation failure"
            )
        return result

    managed_module._load_admin_platform_settings = read_owned_platform_policy
    return Installation(managed_module, original, read_owned_platform_policy, events)


if __name__ == "__main__":
    raise SystemExit("Review-only module: no probe runner or execution authorization.")
