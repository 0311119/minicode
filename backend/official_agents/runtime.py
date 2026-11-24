"""Dispatch official coding agents without translating them into LLM adapters."""
from __future__ import annotations

import importlib.util

_DRIVERS = {
    "codex": ("codex_runtime", "run_codex"),
    "antigravity": ("acp_runtime", "run_acp"),
    "grok": ("acp_runtime", "run_acp"),
    "kiro": ("acp_runtime", "run_acp"),
    "fx": ("acp_runtime", "run_acp"),
    "acp": ("acp_runtime", "run_acp"),
    "claude": ("claude_runtime", "run_claude"),
    "pi": ("pi_runtime", "run_pi"),
    "cursor": ("sdk_runtime", "run_cursor"),
    "muse": ("sdk_runtime", "run_muse"),
    "opencode": ("opencode_runtime", "run_opencode"),
}


def supports_execution(provider: str) -> bool:
    driver = _DRIVERS.get(provider)
    return bool(driver and importlib.util.find_spec(f"backend.official_agents.{driver[0]}"))


async def run_official_turn(spec: dict, **kwargs) -> dict:
    provider = spec["provider"]
    driver = _DRIVERS.get(provider)
    if driver is None or not supports_execution(provider):
        raise ValueError(f"Official agent runtime is unavailable: {provider}")
    if spec.get("reasoning_effort") is not None and provider not in {"codex", "claude", "muse", "antigravity", "grok", "kiro", "fx", "acp"}:
        raise ValueError(f"Reasoning selection is not supported by this official runtime: {provider}")
    module = importlib.import_module(f"backend.official_agents.{driver[0]}")
    return await getattr(module, driver[1])(spec, **kwargs)
