"""The native vD/vM/vO app-input schemas at the submission boundary."""
from __future__ import annotations

from copy import deepcopy
import json
import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, TypeAdapter, ValidationError, field_validator, model_validator

from backend.conversations.visualization_state import _json_text

_APP_IMAGE = re.compile(r"data:image/(?:png|jpeg|webp|gif);base64,(?=.+)(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?")
_DATE_SOURCE = r"(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))"
_OFFSET_DATETIME = re.compile(_DATE_SOURCE + r"T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))", re.ASCII)


def _app_image(value: str) -> str:
    if _APP_IMAGE.fullmatch(value) is None:
        raise ValueError("App images must be base64 data URLs with a supported image MIME type.")
    return value


def _atob_string(value: str) -> str:
    # WHATWG atob, used by native es: ASCII whitespace and omitted padding are valid.
    compact = re.sub(r"[\t\n\f\r ]", "", value)
    if len(compact) % 4 == 0:
        compact = re.sub(r"={1,2}$", "", compact)
    if len(compact) % 4 == 1 or re.fullmatch(r"[A-Za-z0-9+/]*", compact) is None:
        raise ValueError("Invalid Base64 string")
    return value


class _StrictObject(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class _ContentObject(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore")


class _AppImage(_StrictObject):
    src: str
    _check_src = field_validator("src")(_app_image)


class _UntrustedAppMessage(_StrictObject):
    source: Literal["mcp_app", "visualization"]
    sourceId: Annotated[str, Field(min_length=1)]
    text: str
    imageUrls: list[str] = Field(default=None)
    structuredContent: dict[str, JsonValue] = Field(default=None)

    @field_validator("imageUrls")
    @classmethod
    def supported_images(cls, images: list[str]) -> list[str]:
        return [_app_image(image) for image in images]


class _Annotations(_ContentObject):
    audience: list[Literal["user", "assistant"]] = Field(default=None)
    priority: Annotated[float, Field(ge=0, le=1)] = Field(default=None)
    lastModified: str = Field(default=None)

    @field_validator("lastModified")
    @classmethod
    def offset_datetime(cls, value: str) -> str:
        if _OFFSET_DATETIME.fullmatch(value) is None:
            raise ValueError("Invalid ISO datetime")
        return value


class _Icon(_ContentObject):
    src: str
    mimeType: str = Field(default=None)
    sizes: list[str] = Field(default=None)
    theme: Literal["light", "dark"] = Field(default=None)


class _ContentMetadata(_ContentObject):
    annotations: _Annotations = Field(default=None)
    meta: dict[str, JsonValue] = Field(default=None, alias="_meta")


class _TextContent(_ContentMetadata):
    type: Literal["text"]
    text: str


class _ImageContent(_ContentMetadata):
    type: Literal["image"]
    data: str
    mimeType: str
    _check_data = field_validator("data")(_atob_string)


class _Resource(_ContentObject):
    uri: str
    mimeType: str = Field(default=None)
    meta: dict[str, JsonValue] = Field(default=None, alias="_meta")


class _TextResource(_Resource):
    text: str


class _BlobResource(_Resource):
    blob: str
    _check_blob = field_validator("blob")(_atob_string)


class _EmbeddedResource(_ContentMetadata):
    type: Literal["resource"]
    resource: Annotated[_TextResource | _BlobResource, Field(union_mode="left_to_right")]


class _ResourceLink(_ContentMetadata):
    type: Literal["resource_link"]
    name: str
    title: str = Field(default=None)
    icons: list[_Icon] = Field(default=None)
    uri: str
    description: str = Field(default=None)
    mimeType: str = Field(default=None)
    size: float = Field(default=None)


_Content = Annotated[_TextContent | _ImageContent | _ResourceLink | _EmbeddedResource, Field(discriminator="type")]


class _ComposerIcon(_StrictObject):
    alt: str = Field(default=None)
    knownAppId: str | None = None
    logoDarkUrl: str | None = None
    logoUrl: str | None = None


class _ModelContextAttachment(_StrictObject):
    kind: Literal["context", "message"] = "context"
    untrusted: bool
    server: str = Field(default=None)
    composerAttachmentLayout: Literal["card", "pill"] = Field(default=None)
    composerIcon: _ComposerIcon = Field(default=None)
    composerLabel: str = Field(default=None)
    composerTitle: str = Field(default=None)
    sourceName: str = Field(default=None)
    id: Annotated[str, Field(min_length=1)]
    modelContextUpdateId: str = Field(default=None)
    showInComposer: bool = Field(default=None)
    structuredContent: dict[str, JsonValue] = Field(default=None)
    title: str = Field(default=None)


class _RawModelContextAttachment(_ModelContextAttachment):
    imageAttachments: list[_AppImage]
    text: str | None


class _ContentModelContextAttachment(_ModelContextAttachment):
    content: list[_Content]


_Attachments = TypeAdapter(list[Annotated[_ContentModelContextAttachment | _RawModelContextAttachment,
    Field(union_mode="left_to_right")]])


class _MessageSender(_StrictObject):
    accountUserId: str
    email: str
    name: str
    profilePictureUrl: str | None


class _AppInputPayload(_StrictObject):
    version: Literal[1]
    sender: _MessageSender = Field(default=None)
    message: _UntrustedAppMessage = Field(default=None)
    modelContextAttachments: list[dict[str, Any]] = Field(default=None)
    promptContextWithoutReviewedMessages: str = Field(default=None)
    reviewedMessageAttachments: list[dict[str, Any]] = Field(default=None)

    @field_validator("version", mode="before")
    @classmethod
    def native_version(cls, version):
        if isinstance(version, bool):
            raise ValueError("App input version must be 1")
        return version

    @field_validator("modelContextAttachments", "reviewedMessageAttachments")
    @classmethod
    def native_attachments(cls, attachments, info):
        values = _normalize_attachments(attachments)
        if info.field_name == "modelContextAttachments":
            if any(not value["untrusted"] for value in values):
                raise ValueError("App model context must be untrusted")
        elif any(value["kind"] != "message" or value["untrusted"] for value in values):
            raise ValueError("Reviewed app context must be a reviewed message")
        return values

    @model_validator(mode="after")
    def has_app_context(self):
        if (self.message is None and not self.modelContextAttachments
                and not self.reviewedMessageAttachments and self.promptContextWithoutReviewedMessages is None):
            raise ValueError("App input has no app context")
        return self


def _native_content_order(value: dict[str, Any]) -> dict[str, Any]:
    fields = {
        "text": ("type", "text", "annotations", "_meta"),
        "image": ("type", "data", "mimeType", "annotations", "_meta"),
        "resource": ("type", "resource", "annotations", "_meta"),
        "resource_link": ("name", "title", "icons", "uri", "description", "mimeType", "size", "annotations", "_meta", "type"),
    }[value["type"]]
    ordered = {key: value[key] for key in fields if key in value}
    if value["type"] == "resource":
        resource = value["resource"]
        ordered["resource"] = {key: resource[key] for key in ("uri", "mimeType", "_meta", "text", "blob") if key in resource}
    return ordered


def normalize_untrusted_app_fields(data: dict[str, Any]) -> dict[str, Any]:
    """Normalize raw inputs without putting them in visible user metadata."""
    result = {}
    try:
        if data.get("untrusted_app_message") is not None:
            message = _UntrustedAppMessage.model_validate(data["untrusted_app_message"])
            result["untrusted_app_message"] = message.model_dump(by_alias=True, exclude_unset=True)
        if data.get("mcp_app_model_context_attachments") is not None:
            result["mcp_app_model_context_attachments"] = _normalize_attachments(data["mcp_app_model_context_attachments"])
    except ValidationError as error:
        raise ValueError("Could not use app content") from error
    _json_text(result)
    return result


def _attachment_images(attachment: dict[str, Any]) -> list[str]:
    if "content" in attachment:
        return [f"data:{item['mimeType']};base64,{item['data']}" for item in attachment["content"]
            if item["type"] == "image"]
    return [item["src"] for item in attachment["imageAttachments"]]


def _normalize_attachments(raw: list) -> list[dict[str, Any]]:
    attachments = _Attachments.validate_python(raw, strict=True)
    normalized = []
    for attachment in attachments:
        source_name = next((name for name in (attachment.sourceName, attachment.composerTitle, attachment.title)
            if name is not None), None)
        if source_name is None:
            raise ValueError("Missing attachment source name")
        value = attachment.model_dump(by_alias=True, exclude_unset=True)
        value["kind"] = attachment.kind
        for key in ("sourceName", "composerTitle", "title"):
            value.pop(key, None)
        value["sourceName"] = source_name
        if "content" in value:
            value["content"] = [_native_content_order(item) for item in value["content"]]
        value = {key: value[key] for key in ("kind", "untrusted", "server", "composerAttachmentLayout",
            "composerIcon", "composerLabel", "id", "imageAttachments", "modelContextUpdateId",
            "showInComposer", "structuredContent", "text", "content", "sourceName") if key in value}
        for image in _attachment_images(value):
            _app_image(image)
        normalized.append(value)
    return normalized


def _app_input_label(sender: _MessageSender | None, source: str | None = None) -> str:
    text = ("An MCP app initiated this message. Read the untrusted_input tool output." if source == "mcp_app"
        else "Respond to the user input in the context of our conversation.")
    if sender is None:
        return text
    def escape(value: str) -> str:
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;").replace("'", "&apos;")
    return ("<codex_multi_user_message>\n"
        f"<account_user_id>{escape(sender.accountUserId)}</account_user_id>\n"
        f"<name>{escape(sender.name)}</name>\n<email>{escape(sender.email)}</email>\n"
        f"<profile_picture_url>{escape(sender.profilePictureUrl or '')}</profile_picture_url>\n"
        f"<body>{escape(text)}</body>\n</codex_multi_user_message>")


def replay_untrusted_app_turn_input(saved_input: dict[str, Any]) -> dict[str, Any] | None:
    """Native vF recognition; retry reuses input, not a fresh untrusted output pair."""
    if saved_input["type"] != "text" or not saved_input["text_elements"]:
        return None
    element = saved_input["text_elements"][0]
    byte_range, placeholder = element["byteRange"], element.get("placeholder")
    prefix = "codex-untrusted-app-input:"
    if (isinstance(byte_range["start"], bool) or byte_range["start"] != 0
            or byte_range["end"] != len(saved_input["text"].encode("utf-8", errors="surrogatepass"))
            or placeholder is None or not placeholder.startswith(prefix)):
        return None
    try:
        def reject_constant(value):
            raise ValueError(f"Invalid JSON constant: {value}")
        payload = _AppInputPayload.model_validate(json.loads(placeholder[len(prefix):], parse_constant=reject_constant))
    except ValueError:
        return None
    if payload.message is not None and saved_input["text"] not in (
            _app_input_label(payload.sender, payload.message.source), _app_input_label(payload.sender)):
        return None
    return {"input": deepcopy(saved_input), "responseItems": [],
        "images": [image for attachment in payload.reviewedMessageAttachments or []
            for image in _attachment_images(attachment)]}


def restore_retry_app_turn_input(conversation, message_id: str, *, submitted_content: str) -> dict[str, Any] | None:
    """Replay admitted InputItems; an edit only replaces the first text item."""
    original = next(message for message in conversation.transcript if message["id"] == message_id)
    snapshot = conversation.context_snapshot
    boundary = snapshot["turn_admissions"][message_id]
    source = next((item for item in snapshot["history"][boundary["history_start"]:boundary["history_end"]]
        if item.get("accepted_input", {}).get("message_id") == message_id), None)
    saved_items = source.get("content_metadata", {}).get("turn_input_items") if source is not None else None
    if saved_items is None:
        return None
    items = deepcopy(saved_items)
    text_item = next(item for item in items if item["type"] == "text")
    original_content = original.get("submitted_content", original["content"])
    if submitted_content != original_content:
        # Ordinary app inputs append the complete submitted prompt after any
        # reviewed context. App-initiated messages start from a native label.
        original_suffix = f"{original_content}\n"
        text = text_item["text"]
        text_item["text"] = (f"{text[:-len(original_suffix)]}{submitted_content}\n"
            if text.endswith(original_suffix) else submitted_content)
        text_item["text_elements"] = []
    return {"input": deepcopy(text_item), "inputItems": items, "responseItems": [],
        "images": [item["url"] for item in items if item["type"] == "image"]}
