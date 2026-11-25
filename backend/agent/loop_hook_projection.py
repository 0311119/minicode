"""Project preflight hook results into canonical turn context and events."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import uuid4

from backend.agent.message import AgentEvent


def hook_feedback_events(
    hook_results: Sequence[Any | None],
    *,
    default_event_name: str = "",
) -> list[AgentEvent]:
    """Build timeline hook_response items for sync hook failures and status messages.

    Never reads ``additional_contexts`` or raw model-injected stdout so private
    model instructions stay inside the model context boundary.
    """
    events: list[AgentEvent] = []
    for hook_result in hook_results:
        if hook_result is None:
            continue
        summaries = tuple(getattr(hook_result, "run_summaries", ()) or ())
        emitted_for_result = 0
        for summary_item in summaries:
            if not isinstance(summary_item, dict):
                continue
            raw_status = str(summary_item.get("status") or "succeeded").strip().lower()
            status_message = str(summary_item.get("status_message") or "").strip()
            if raw_status not in {"failed", "blocked", "stopped"} and not status_message:
                continue
            event_name = str(summary_item.get("event") or default_event_name or "").strip()
            title = status_message or (f"{event_name} hook" if event_name else "Sync hook")
            exit_code = summary_item.get("exit_code")
            item_status = "failed" if raw_status == "failed" else "completed"
            short_summary = (
                (f"Hook exited {exit_code}" if exit_code not in (None, 0) else "Hook failed")
                if raw_status == "failed"
                else "Hook blocked"
                if raw_status == "blocked"
                else "Hook stopped"
                if raw_status == "stopped"
                else "Hook completed"
            )
            detail_parts: list[str] = []
            for key in ("error", "stderr"):
                value = str(summary_item.get(key) or "").strip()
                if value and value not in detail_parts:
                    detail_parts.append(value)
            if not detail_parts:
                if raw_status == "failed":
                    detail_parts.append(
                        f"{title} exited with code {exit_code}"
                        if exit_code not in (None, 0)
                        else f"{title} failed"
                    )
                else:
                    detail_parts.append(status_message or short_summary)
            events.append(
                AgentEvent.agent_item(
                    id=f"hook_sync_{uuid4().hex[:12]}",
                    kind="hook_response",
                    content="\n\n".join(detail_parts),
                    role="runtime",
                    source="hook",
                    status=item_status,
                    title=title,
                    summary=short_summary,
                    visibility="timeline",
                    default_collapsed=(item_status != "failed"),
                    source_level=str(summary_item.get("source") or "settings"),
                    reason=raw_status,
                )
            )
            emitted_for_result += 1

        if emitted_for_result == 0:
            raw_errors = [
                str(err).strip()
                for err in (getattr(hook_result, "errors", ()) or ())
                if str(err).strip()
            ]
            if raw_errors:
                title = f"{default_event_name} hook" if default_event_name else "Sync hook"
                events.append(
                    AgentEvent.agent_item(
                        id=f"hook_sync_{uuid4().hex[:12]}",
                        kind="hook_response",
                        content="\n\n".join(dict.fromkeys(raw_errors)),
                        role="runtime",
                        source="hook",
                        status="failed",
                        title=title,
                        summary="Hook failed",
                        visibility="timeline",
                        default_collapsed=False,
                        source_level="settings",
                        reason="failed",
                    )
                )
    return events


def apply_hook_results(
    *,
    context: Any,
    user_message: str,
    hook_results: tuple[Any | None, ...],
) -> list[AgentEvent]:
    """Apply hook context once and return visible system and hook feedback events."""
    events: list[AgentEvent] = []
    for hook_result in hook_results:
        if hook_result is None:
            continue
        context.append_hook_contexts(hook_result.additional_contexts)
        system_message = str(
            getattr(hook_result, "system_message", "") or ""
        ).strip()
        if system_message:
            events.append(AgentEvent(type="system_notice", data={"content": system_message}))
        initial_user_message = str(
            getattr(hook_result, "initial_user_message", "") or ""
        ).strip()
        if initial_user_message and initial_user_message != str(user_message or "").strip():
            context.append_user_context(initial_user_message)
    events.extend(hook_feedback_events(hook_results))
    return events


__all__ = ["apply_hook_results", "hook_feedback_events"]
