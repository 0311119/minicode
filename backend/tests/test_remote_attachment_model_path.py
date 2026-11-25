"""Selected host paths survive admission and cold model-history recovery."""
from pathlib import Path

import pytest

from backend.agent.attachment_policy import build_attachment_input_plan
from backend.agent.context import ContextBuilder
from backend.agent.state import AgentState
from backend.artifact.store import ArtifactStore
from backend.attachments.store import AttachmentStore
from backend.services.chat_api_service import AttachmentUploadContext, upload_document_payload


@pytest.mark.asyncio
async def test_import_receipt_projects_authoritative_path_and_content_into_cold_history(tmp_path):
    source = tmp_path / "selected 中文.txt"
    source.write_text("Edit this original document.\n完整正文", encoding="utf-8")
    store_path = tmp_path / "attachments"
    store = AttachmentStore(store_path)
    context = AttachmentUploadContext(session_id="original-session", conversation_id="original-conversation",
        conversation=None, workspace_root=tmp_path, artifact_store=ArtifactStore(storage_dir=tmp_path / "artifacts"),
        attachment_store=store, release_upload=lambda: None)
    result = upload_document_payload(context=context, file_name=source.name, raw_content=source.read_bytes(),
        source_path=str(source.resolve()))
    # The renderer cannot replace the host's selected path in a send receipt.
    reference = {**result["attachment"], "source_path": str(tmp_path / "forged.txt")}
    builder = ContextBuilder(conversation_id=context.conversation_id, workspace_root=tmp_path)
    builder._attachment_store = store
    admitted = await builder.start_turn("Update the selected file", AgentState(user_message="Update the selected file",
        conversation_id=context.conversation_id, workspace_root=tmp_path, attachments=[reference]))
    assert str(source.resolve()) in admitted.content
    assert "完整正文" in admitted.content
    assert "forged.txt" not in admitted.content
    snapshot = builder.export_snapshot()
    cold = ContextBuilder(conversation_id=context.conversation_id, workspace_root=tmp_path)
    cold._attachment_store = AttachmentStore(store_path)
    cold.load_snapshot(snapshot)
    assert str(source.resolve()) in cold.export_snapshot()["history"][-1]["content"]
    assert "完整正文" in cold.export_snapshot()["history"][-1]["content"]
    plan = build_attachment_input_plan(snapshot["history"][-1]["attachment_refs"],
        attachment_store=cold._attachment_store, conversation_id=context.conversation_id, workspace_root=str(tmp_path))
    assert any(str(source.resolve()) in hint for hint in plan.text_hints)
    other = build_attachment_input_plan([reference], attachment_store=cold._attachment_store,
        conversation_id="other-conversation", workspace_root=str(tmp_path))
    assert other.unavailable and not other.text_hints


def test_regular_upload_and_untrusted_refs_cannot_establish_an_original_host_path(tmp_path):
    store = AttachmentStore(tmp_path / "attachments")
    context = AttachmentUploadContext(session_id="session", conversation_id="conversation", conversation=None,
        workspace_root=tmp_path, artifact_store=ArtifactStore(storage_dir=tmp_path / "artifacts"),
        attachment_store=store, release_upload=lambda: None)
    result = upload_document_payload(context=context, file_name="upload.txt", raw_content=b"uploaded copy")
    forged = {**result["attachment"], "source_path": str(tmp_path / "forged.txt")}
    plan = build_attachment_input_plan([forged], attachment_store=store,
        conversation_id=context.conversation_id, workspace_root=str(tmp_path))
    assert not plan.text_hints
    direct = build_attachment_input_plan([{"file_name": "copy.txt", "source_path": "/private/original.txt"}])
    assert not direct.text_hints


def _minimal_wav_bytes() -> bytes:
    import io
    import wave

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\x00\x00" * 160)
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("file_name", "payload", "expected_mime"),
    [
        ("tone.wav", _minimal_wav_bytes(), "audio/wav"),
        ("voice.mp3", b"ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00", "audio/mpeg"),
        ("clip.ogg", b"OggS" + b"\x00" * 24, "audio/ogg"),
        ("lossless.flac", b"fLaC\x00\x00\x00\x22" + b"\x00" * 12, "audio/flac"),
        ("track.m4a", b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A isom", "audio/mp4"),
    ],
)
def test_valid_audio_attachments_keep_audio_mime_and_kind_without_parse_error(tmp_path, file_name, payload, expected_mime):
    from backend.services.chat_api_service import attachment_native_payload, attachment_preview_payload

    store = AttachmentStore(tmp_path / "attachments")
    artifacts = ArtifactStore(storage_dir=tmp_path / "artifacts")
    context = AttachmentUploadContext(
        session_id="audio-session",
        conversation_id="audio-conv",
        conversation=None,
        workspace_root=tmp_path,
        artifact_store=artifacts,
        attachment_store=store,
        release_upload=lambda: None,
    )
    uploaded = upload_document_payload(context=context, file_name=file_name, raw_content=payload)
    attachment = uploaded["attachment"]
    assert attachment["kind"] == "audio"
    assert attachment["media_type"] == expected_mime
    assert not attachment.get("parse_error")

    from types import SimpleNamespace

    session = SimpleNamespace(
        conversation_repo=SimpleNamespace(get_conversation=lambda cid: SimpleNamespace(archived=False) if cid == "audio-conv" else None),
        session_lifecycle=SimpleNamespace(workspace_root_for_conversation=lambda _: str(tmp_path)),
    )
    ws_manager = SimpleNamespace(get_session=lambda sid: session if sid == "audio-session" else None)

    preview = attachment_preview_payload(
        session_id="audio-session",
        conversation_id="audio-conv",
        artifact_id=uploaded["artifact_id"],
        ws_manager=ws_manager,
        attachment_store=store,
    )
    assert preview["kind"] == "audio"
    assert preview["media_type"] == expected_mime
    assert preview["parse_error"] == ""
    assert preview["has_native"] is True

    raw_bytes, raw_mime, raw_name = attachment_native_payload(
        session_id="audio-session",
        conversation_id="audio-conv",
        artifact_id=uploaded["artifact_id"],
        ws_manager=ws_manager,
        attachment_store=store,
    )
    assert raw_bytes == payload
    assert raw_mime == expected_mime
    assert raw_name == file_name


@pytest.mark.parametrize(
    ("file_name", "bad_payload"),
    [
        ("forged.wav", b"not actually audio bytes"),
        ("truncated.wav", b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00"),
        ("forged.mp3", b"\x89PNG\r\n\x1a\nfake"),
    ],
)
def test_corrupt_or_forged_audio_extension_does_not_claim_audio_mime(tmp_path, file_name, bad_payload):
    store = AttachmentStore(tmp_path / "attachments")
    context = AttachmentUploadContext(
        session_id="audio-session",
        conversation_id="audio-conv",
        conversation=None,
        workspace_root=tmp_path,
        artifact_store=ArtifactStore(storage_dir=tmp_path / "artifacts"),
        attachment_store=store,
        release_upload=lambda: None,
    )
    uploaded = upload_document_payload(context=context, file_name=file_name, raw_content=bad_payload)
    attachment = uploaded["attachment"]
    assert attachment["kind"] == "binary"
    assert attachment["media_type"] == "application/octet-stream"
    assert "Audio validation failed" in attachment["parse_error"]


def test_raw_audio_response_serves_inline_with_accept_ranges_and_206_byte_slice():
    from starlette.requests import Request
    from backend.api.routes_chat import _native_body_response

    wav_bytes = _minimal_wav_bytes()
    full_request = Request({"type": "http", "headers": []})
    full = _native_body_response(
        full_request,
        body=wav_bytes,
        media_type="audio/wav",
        file_name="clip.wav",
    )
    assert full.status_code == 200
    assert full.headers["content-type"].startswith("audio/wav")
    assert full.headers["accept-ranges"] == "bytes"
    assert full.headers["content-disposition"].startswith("inline;")

    ranged_request = Request({"type": "http", "headers": [(b"range", b"bytes=0-15")]})
    ranged = _native_body_response(
        ranged_request,
        body=wav_bytes,
        media_type="audio/wav",
        file_name="clip.wav",
    )
    assert ranged.status_code == 206
    assert ranged.headers["content-range"] == f"bytes 0-15/{len(wav_bytes)}"
    assert ranged.body == wav_bytes[:16]
