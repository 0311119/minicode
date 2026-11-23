"""OpenCode's official local HTTP/SSE SDK, hosted by an owned CLI process."""
from __future__ import annotations

import asyncio

from backend.official_agents.sdk_runtime import _invoke_sdk


async def run_opencode(spec: dict, **kwargs) -> dict:
    return await _invoke_sdk("opencode", spec, **kwargs)


async def probe_opencode(spec: dict) -> dict:
    return await asyncio.wait_for(_invoke_sdk("opencode", spec, action="probe"), 35)
