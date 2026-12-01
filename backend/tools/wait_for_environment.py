"""Deferred executor readiness tool: waits for pending turn environments."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from backend.agent.environment_selection import (
    FailedTurnEnvironment,
    StartingTurnEnvironment,
    TurnEnvironment,
)
from backend.tools.base import BaseTool, PermissionLevel, ToolResult, ToolSchema
from backend.tools.contracts import ToolSpec


def _describe_ready(item: TurnEnvironment) -> dict[str, Any]:
    return {
        "environment_id": item.selection.environment_id,
        "status": "ready",
        "cwd": item.selection.cwd,
        "is_remote": item.is_remote,
    }


def _describe_failed(env_id: str, error: str) -> dict[str, Any]:
    return {
        "environment_id": env_id,
        "status": "failed",
        "error": error,
    }


class WaitForEnvironmentTool(BaseTool):
    name = "wait_for_environment"
    description = (
        "Wait for starting execution environments attached to this turn to become ready. "
        "Optionally target a specific environment_id and timeout_seconds."
    )
    requires_execution_environment = False
    mutates_workspace = False
    permission = PermissionLevel.AUTO
    display_label = "Wait for environment"

    def get_schema(self) -> ToolSchema:
        return ToolSchema(
            self.name,
            self.description,
            {
                "type": "object",
                "properties": {
                    "environment_id": {
                        "type": "string",
                        "description": "Optional target environment ID. If omitted, checks all attached turn environments.",
                    },
                    "timeout_seconds": {
                        "type": "number",
                        "description": "Maximum seconds to wait for starting environments (default 30, clamped to 0.1..300).",
                    },
                },
                "additionalProperties": False,
            },
        )

    def get_spec(self) -> ToolSpec:
        return ToolSpec(
            self.name,
            capability="environment.wait",
            toolset="core",
        )

    async def execute(self, args: dict[str, Any], context: Any = None) -> ToolResult:
        requested_id = str(args.get("environment_id") or "").strip() or None
        raw_timeout = args.get("timeout_seconds", 30.0)
        try:
            timeout_seconds = max(0.1, min(float(raw_timeout), 300.0))
        except (TypeError, ValueError):
            return ToolResult("timeout_seconds must be a number", is_error=True)

        snapshot = getattr(getattr(context, "environment_bindings", None), "snapshot", None)
        if snapshot is not None:
            items = list(snapshot.refresh_readiness().environments)
        elif getattr(context, "turn_environment", None) is not None:
            items = [context.turn_environment]
        else:
            items = []

        if requested_id is not None:
            items = [item for item in items if item.selection.environment_id == requested_id]
            if not items:
                return ToolResult(f"unknown turn environment id `{requested_id}`", is_error=True)

        deadline = time.monotonic() + timeout_seconds
        results: list[dict[str, Any]] = []
        has_error = False

        for item in items:
            env_id = item.selection.environment_id
            if isinstance(item, TurnEnvironment):
                results.append(_describe_ready(item))
            elif isinstance(item, FailedTurnEnvironment):
                has_error = True
                results.append(_describe_failed(env_id, item.error))
            elif isinstance(item, StartingTurnEnvironment):
                remaining = max(0.05, deadline - time.monotonic())
                try:
                    await asyncio.wait_for(item.wait_until_ready(), timeout=remaining)
                except asyncio.TimeoutError:
                    results.append(
                        {
                            "environment_id": env_id,
                            "status": "starting",
                            "timed_out": True,
                        }
                    )
                except Exception as exc:
                    has_error = True
                    results.append(_describe_failed(env_id, str(exc)))
                else:
                    refreshed = (
                        snapshot.refresh_readiness().environments
                        if snapshot is not None
                        else ()
                    )
                    resolved = next(
                        (cand for cand in refreshed if cand.selection.environment_id == env_id),
                        None,
                    )
                    if isinstance(resolved, TurnEnvironment):
                        results.append(_describe_ready(resolved))
                    elif isinstance(resolved, FailedTurnEnvironment):
                        has_error = True
                        results.append(_describe_failed(env_id, resolved.error))
                    else:
                        results.append(
                            {
                                "environment_id": env_id,
                                "status": "ready",
                                "cwd": item.selection.cwd,
                            }
                        )

        return ToolResult(
            json.dumps({"environments": results}, ensure_ascii=False),
            is_error=has_error,
        )
