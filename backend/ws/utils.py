"""
Pure utility functions extracted from ws/handler.py.

These functions handle:
  - Permission mode / level normalization
  - Attachment payload normalization
  - Conversation summary building
  - Text helpers (collapse whitespace, truncate)
"""
from __future__ import annotations

from datetime import UTC, datetime
from html import escape

from typing import Any

from backend.conversations.public_projection import project_public_transcript_message
from backend.tools.base import PermissionLevel
from backend.permissions.patterns import normalize_tool_patterns as normalize_tool_patterns

# ── Constants ──────────────────────────────────────────────

CONVERSATION_SUMMARY_MAX_CHARS = 320
USER_INPUT_METADATA_KEYS = ("display_content", "user_message_format", "context_refs", "quoted_message", "code_review", "async_request_id")


def project_public_user_input(data: dict[str, Any]) -> dict[str, Any]:
    """Use the persisted user-message presentation for live queued inputs."""
    keys = ("content", "attachments", *USER_INPUT_METADATA_KEYS)
    message = project_public_transcript_message({
        "role": "user", **{key: data[key] for key in keys if key in data},
    })
    return {key: message[key] for key in (*keys, "metadata") if key in message}


def normalize_user_input_metadata(data: dict[str, Any]) -> dict[str, Any]:
    """Parse the renderer's user-input presentation at command admission."""
    result = {key: data[key] for key in USER_INPUT_METADATA_KEYS if key in data}
    if "async_request_id" in result and not isinstance(result["async_request_id"], str):
        raise ValueError("async_request_id must be a string")
    if "code_review" in result:
        from backend.services.code_review_service import normalize_code_review_scope

        result["code_review"] = normalize_code_review_scope(result["code_review"])
        if "display_content" not in result:
            raise ValueError("Code review input requires its visible request in display_content.")
    if "display_content" in result and not isinstance(result["display_content"], str):
        raise ValueError("display_content must be a string")
    if "user_message_format" in result and result["user_message_format"] not in {"plain", "markdown"}:
        raise ValueError("user_message_format must be 'plain' or 'markdown'")
    if "context_refs" in result:
        refs = result["context_refs"]
        if not isinstance(refs, list):
            raise ValueError("context_refs must be a list")
        for ref in refs:
            if not isinstance(ref, dict) or not isinstance(ref.get("kind"), str) or ref["kind"] not in {
                "file", "folder", "url", "skill", "plugin", "browser_annotation", "diff_comment",
            }:
                raise ValueError("Each context reference must have a supported kind")
            if not isinstance(ref.get("name"), str) or ("path" in ref and not isinstance(ref["path"], str)):
                raise ValueError("Context reference name and path must be strings")
        result["context_refs"] = [dict(ref) for ref in refs]
    if "quoted_message" in result and result["quoted_message"] is not None:
        quote = result["quoted_message"]
        if not isinstance(quote, dict) or any(not isinstance(quote.get(key), str) for key in ("id", "role", "content")):
            raise ValueError("quoted_message requires string id, role and content")
        result["quoted_message"] = {key: quote[key] for key in ("id", "role", "content")}
    return result


# ── Permission helpers ────────────────────────────────────

def normalize_permission_mode(value: str) -> str | None:
    """Accept one wire permission mode, or ``None`` when it is not a mode.

    The token table lives with the permission checker so the wire boundary and
    the policy boundary cannot drift apart; this wrapper only turns the
    checker's rejection into the ``None`` that wire callers expect.
    """
    from backend.permissions.checker import normalize_permission_mode_token

    if not str(value or "").strip():
        return None
    try:
        return normalize_permission_mode_token(value)
    except ValueError:
        return None


def normalize_permission_level(value: Any) -> PermissionLevel | None:
    raw = str(getattr(value, "value", value) or "").strip().lower()
    aliases = {
        "diff_review": "diff",
        "diffreview": "diff",
        "always_deny": "deny",
        "block": "deny",
    }
    normalized = aliases.get(raw, raw)
    for level in PermissionLevel:
        if level.value == normalized:
            return level
    return None


def permission_level_to_token(level: PermissionLevel) -> str:
    return str(level.value)


def normalize_permission_overrides(value: Any) -> dict[str, PermissionLevel]:
    if not isinstance(value, dict):
        return {}

    normalized: dict[str, PermissionLevel] = {}
    for raw_pattern, raw_level in value.items():
        pattern = str(raw_pattern or "").strip()
        if not pattern:
            continue
        level = normalize_permission_level(raw_level)
        if level is None:
            continue
        normalized[pattern] = level
    return normalized


def serialize_permission_overrides(overrides: dict[str, PermissionLevel]) -> dict[str, str]:
    return {pattern: permission_level_to_token(level) for pattern, level in overrides.items()}


# ── Text helpers ──────────────────────────────────────────

def collapse_whitespace(value: str) -> str:
    return " ".join(str(value or "").replace("`", "").split()).strip()


def truncate_middle(value: str, max_chars: int) -> str:
    text = value.strip()
    if max_chars <= 0 or len(text) <= max_chars:
        return text
    if max_chars <= 5:
        return text[:max_chars]

    separator = " ... "
    available = max_chars - len(separator)
    head = max(1, available // 2)
    tail = max(1, available - head)
    return f"{text[:head]}{separator}{text[-tail:]}"


# ── Attachment helpers ────────────────────────────────────

def build_attachment_summary(attachments: list[dict[str, Any]]) -> str:
    labels: list[str] = []
    for attachment in attachments[:3]:
        file_name = str(attachment.get("file_name", "")).strip()
        if not file_name:
            continue
        kind = str(attachment.get("kind", "")).strip() or "document"
        labels.append(f"{file_name} ({kind})")

    if not labels:
        return ""

    suffix = ""
    if len(attachments) > len(labels):
        suffix = f" +{len(attachments) - len(labels)} more"
    return f"Attachments: {', '.join(labels)}{suffix}"


def normalize_attachment_payloads(raw_attachments: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_attachments, list):
        raise ValueError("attachments must be a list of uploaded attachment references")

    normalized: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in raw_attachments:
        if not isinstance(item, dict):
            raise ValueError("Each attachment must be an object")
        artifact_id = item.get("artifact_id", "")
        file_name = item.get("file_name", "")
        if not isinstance(artifact_id, str) or not isinstance(file_name, str):
            raise ValueError("Attachment artifact_id and file_name must be strings")
        artifact_id = artifact_id.strip()
        file_name = file_name.strip()
        doc_id = str(item.get("doc_id", "")).strip()
        if not artifact_id or not file_name:
            raise ValueError("Each attachment requires artifact_id and file_name")
        if artifact_id in seen_ids:
            continue
        seen_ids.add(artifact_id)
        for field_name in ("size_bytes", "source_char_count"):
            value = item.get(field_name, 0)
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError(f"Attachment {field_name} must be a nonnegative integer")
        entry = {
            "id": str(item.get("id", "")).strip() or f"att_{artifact_id}",
            "kind": str(item.get("kind", "")).strip() or "document",
            "file_name": file_name,
            "media_type": str(item.get("media_type", "")).strip() or "text/plain",
            "artifact_id": artifact_id,
            "doc_id": doc_id,
            "size_bytes": item.get("size_bytes", 0),
            "title": str(item.get("title", "")).strip(),
            "summary": str(item.get("summary", "")).strip(),
            "input_source": str(item.get("input_source", "")).strip(),
            "source_char_count": item.get("source_char_count", 0),
        }
        source_image = item.get("sourceImage")
        if isinstance(source_image, dict) and isinstance(source_image.get("transparentBackground"), bool):
            entry["sourceImage"] = {"transparentBackground": source_image["transparentBackground"]}
        # Uploaded media is resolved from AttachmentStore by artifact_id. Raw
        # base64 is deliberately not accepted on the WebSocket boundary.
        parse_error = str(item.get("parse_error", "")).strip()
        if parse_error:
            entry["parse_error"] = parse_error
        normalized.append(entry)
    return normalized


def build_effective_user_message(
    user_message: str,
    attachments: list[dict[str, Any]],
) -> str:
    content = user_message.strip()
    if not attachments:
        return content

    lines = []
    for attachment in attachments:
        parse_error = str(attachment.get("parse_error") or "").strip()
        kind = str(attachment.get("kind") or "document").strip() or "document"
        status = ", text_extraction=failed" if parse_error else ""
        attributes = {
            "file_name": attachment["file_name"], "kind": kind,
            "doc_id": attachment["doc_id"], "artifact_id": attachment["artifact_id"],
            "status": status.lstrip(", "),
        }
        lines.append("<attachment " + " ".join(
            f'{name}="{escape(value, quote=True)}"' for name, value in attributes.items()
        ) + " />")
    attachment_block = (
        "<attachments>\n" + "\n".join(lines) + "\n</attachments>"
    )
    if content:
        return f"{content}\n\n{attachment_block}"
    return attachment_block


# ── Conversation summary ──────────────────────────────────

def build_conversation_summary(
    *,
    user_message: str,
    attachments: list[dict[str, Any]],
    assistant_content: str,
    compaction_summary: str = "",
) -> str:
    parts: list[str] = []

    compacted = collapse_whitespace(compaction_summary)
    if compacted:
        parts.append(f"Earlier: {truncate_middle(compacted, 96)}")

    normalized_user_message = collapse_whitespace(user_message)
    if normalized_user_message:
        parts.append(f"User: {truncate_middle(normalized_user_message, 72)}")

    attachment_summary = build_attachment_summary(attachments)
    if attachment_summary:
        parts.append(attachment_summary)

    normalized_assistant_content = collapse_whitespace(assistant_content)
    if normalized_assistant_content:
        assistant_limit = 176 if attachment_summary else 220
        parts.append(
            f"Assistant: {truncate_middle(normalized_assistant_content, assistant_limit)}"
        )

    return truncate_middle(" | ".join(part for part in parts if part), CONVERSATION_SUMMARY_MAX_CHARS)


def build_summary_from_transcript(
    transcript: list[dict[str, Any]],
    *,
    compaction_summary: str = "",
) -> str:
    latest_user: dict[str, Any] | None = None
    latest_assistant: dict[str, Any] | None = None

    for message in transcript:
        role = str(message.get("role", "")).strip()
        if role == "user":
            latest_user = message
            latest_assistant = None
        elif role == "assistant" and latest_user is not None:
            latest_assistant = message

    if latest_user is None or latest_assistant is None:
        return ""

    return build_conversation_summary(
        user_message=str(latest_user.get("content", "")),
        attachments=normalize_attachment_payloads(latest_user.get("attachments", [])),
        assistant_content=str(latest_assistant.get("content", "")),
        compaction_summary=compaction_summary,
    )


def build_conversation_summary_updated_payload(
    conversation: Any,
    *,
    conversation_id: str,
    fallback_title: str = "New chat",
    summary_override: str | None = None,
    updated_at_override: str | None = None,
    memory_mode_override: str | None = None,
    memory_polluted_override: bool | None = None,
    memory_pollution_sources_override: list[str] | tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Build a schema-complete ``conversation.summary.updated`` event payload."""
    raw_summary = (
        summary_override
        if summary_override is not None
        else getattr(conversation, "summary", "")
    )
    summary_text = "" if raw_summary is None else str(raw_summary)

    raw_title = getattr(conversation, "title", "") or fallback_title or "New chat"
    title_text = str(raw_title).strip() or "New chat"

    raw_updated_at = str(
        updated_at_override
        or getattr(conversation, "updated_at", "")
        or ""
    ).strip()
    updated_at = raw_updated_at
    if updated_at:
        try:
            datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
        except ValueError:
            updated_at = ""
    if not updated_at:
        updated_at = datetime.now(UTC).isoformat()

    memory_polluted = bool(
        memory_polluted_override
        if memory_polluted_override is not None
        else getattr(conversation, "memory_polluted", False)
    )
    raw_memory_mode = str(
        memory_mode_override
        if memory_mode_override is not None
        else (getattr(conversation, "memory_mode", "") or "")
    ).strip()
    if raw_memory_mode not in {"enabled", "disabled", "polluted"}:
        raw_memory_mode = "polluted" if memory_polluted else "enabled"

    raw_sources = (
        memory_pollution_sources_override
        if memory_pollution_sources_override is not None
        else getattr(conversation, "memory_pollution_sources", ())
    )
    memory_pollution_sources = [
        cleaned
        for item in (raw_sources or ())
        if (cleaned := str(item or "").strip())
    ]

    payload: dict[str, Any] = {
        "type": "conversation.summary.updated",
        "conversation_id": str(conversation_id),
        "summary": summary_text,
        "title": title_text,
        "updated_at": updated_at,
        "memory_mode": raw_memory_mode,
        "memory_polluted": memory_polluted,
        "memory_pollution_sources": memory_pollution_sources,
    }
    revision = getattr(conversation, "revision", None)
    if isinstance(revision, int) and not isinstance(revision, bool) and revision >= 0:
        payload["revision"] = revision
    has_unread_turn = getattr(conversation, "has_unread_turn", None)
    if isinstance(has_unread_turn, bool):
        payload["has_unread_turn"] = has_unread_turn
    read_state = getattr(conversation, "read_state", None)
    if isinstance(read_state, dict) and read_state:
        payload["read_state"] = dict(read_state)
    thread_source = str(getattr(conversation, "thread_source", "") or "").strip()
    if thread_source:
        payload["thread_source"] = thread_source
    return payload


_UNSET_STEER_FIELD = object()


def find_steer_configuration_mismatch(
    session: Any,
    conversation_id: str,
    data: dict[str, Any],
    *,
    stream_state: dict[str, Any] | None = None,
    accepted_conversation: Any | None = None,
    requested_agent_mode: Any = _UNSET_STEER_FIELD,
    requested_permission_mode: Any = _UNSET_STEER_FIELD,
    requested_workspace_root: Any = _UNSET_STEER_FIELD,
) -> str:
    """Return the first execution setting on a steer payload that diverges from the active turn."""
    if requested_agent_mode is _UNSET_STEER_FIELD:
        requested_agent_mode = None
        if "agent_mode" in data and "code_review" not in data:
            raw_agent_mode = data.get("agent_mode")
            if raw_agent_mode is not None and not (isinstance(raw_agent_mode, str) and not raw_agent_mode.strip()):
                from backend.conversations.models import normalize_conversation_agent_mode

                try:
                    requested_agent_mode = normalize_conversation_agent_mode(raw_agent_mode)
                except ValueError:
                    return "agent_mode"

    if requested_permission_mode is _UNSET_STEER_FIELD:
        requested_permission_mode = None
        raw_permission_mode = data.get("permission_mode")
        if raw_permission_mode is not None and not (
            isinstance(raw_permission_mode, str) and not raw_permission_mode.strip()
        ):
            requested_permission_mode = normalize_permission_mode(str(raw_permission_mode))
            if requested_permission_mode is None:
                return "permission_mode"

    if requested_workspace_root is _UNSET_STEER_FIELD:
        requested_workspace_root = str(data.get("workspace_root") or "").strip()

    if requested_agent_mode is None and requested_permission_mode is None and not requested_workspace_root:
        return ""

    if stream_state is None:
        stream_state = (getattr(session, "_conversation_streams", {}) or {}).get(conversation_id) or {}
    if accepted_conversation is None and conversation_id and (
        requested_permission_mode is not None
        or requested_workspace_root
        or stream_state.get("agent_mode") is None
    ):
        repo = getattr(session, "conversation_repo", None)
        if repo is not None:
            accepted_conversation = repo.get_execution_context(conversation_id)

    active_agent_mode = stream_state.get("agent_mode")
    if active_agent_mode is None and accepted_conversation is not None:
        active_agent_mode = getattr(accepted_conversation, "agent_mode", None)
    if requested_agent_mode is not None and requested_agent_mode != active_agent_mode:
        return "agent_mode"
    if (
        requested_permission_mode is not None
        and accepted_conversation is not None
        and requested_permission_mode != accepted_conversation.permission_mode
    ):
        return "permission_mode"
    if requested_workspace_root:
        from backend.services.workspace_service import (
            conversation_execution_path,
            parse_user_message_workspace_request,
            workspace_path_needs_activation,
        )
        from backend.workspace.executor_paths import ExecutorPath

        if accepted_conversation is None:
            return "workspace_root"
        if requested_workspace_root.startswith("file:"):
            current_workspace = conversation_execution_path(accepted_conversation)
            try:
                if (
                    not current_workspace.startswith("file:")
                    or ExecutorPath.parse(requested_workspace_root) != ExecutorPath.parse(current_workspace)
                ):
                    return "workspace_root"
            except ValueError:
                return "workspace_root"
        else:
            workspace_request = parse_user_message_workspace_request(
                requested_workspace_root, conversation_id=conversation_id,
            )
            current_workspace = session.session_lifecycle.workspace_root_for_conversation(accepted_conversation)
            if (
                workspace_request.error_event is not None
                or current_workspace is None
                or workspace_path_needs_activation(workspace_request.project_path, current_workspace)
            ):
                return "workspace_root"
    return ""
