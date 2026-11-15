"""One preview representation for current files and selected Git versions."""
from __future__ import annotations

from fastapi import HTTPException

from backend.documents.service import parse_document_preview
from backend.media_types import media_type_for_path


def workspace_file_preview_payload(file_name: str, path: str, raw_content: bytes) -> dict[str, object]:
    try:
        parsed = parse_document_preview(file_name, raw_content)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    content = str(parsed.get("full_text") or "")
    visible_content = content[:2 * 1024 * 1024]
    media = str(parsed.get("media_type") or media_type_for_path(file_name))
    return {
        "file_name": file_name, "path": path, "media_type": media,
        "kind": str(parsed.get("kind") or "document"), "size_bytes": len(raw_content),
        "summary": str(parsed.get("summary") or ""), "parse_error": str(parsed.get("parse_error") or ""),
        "parse_warning": str(parsed.get("parse_warning") or ""), "content": visible_content,
        "content_chars": len(content), "truncated": len(visible_content) < len(content),
        "has_native": media.startswith("image/") or media == "application/pdf",
    }
