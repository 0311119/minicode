from __future__ import annotations

import pytest

from backend.agent.context import ContextBuilder
from backend.agent.state import AgentState
from backend.config import LLMSettings
from backend.llm.base import LLMMessage
from backend.llm.openai_adapter import OpenAIAdapter, _openai_chat_messages


@pytest.mark.asyncio
@pytest.mark.parametrize("detail", [None, "auto", "low", "high", "original"])
@pytest.mark.parametrize("stored", [False, True])
async def test_image_detail_survives_snapshot_hydration_and_actual_provider_projection(tmp_path, detail, stored):
    image = {"media_type": "image/png", "data": "aW1hZ2U="}
    if detail is not None:
        image["detail"] = detail
    refs = []
    if stored:
        image["artifact_id"] = "owned-image"
        refs = [{"artifact_id": "owned-image", "kind": "image", "media_type": "image/png", "file_name": "owned.png"}]
    builder = ContextBuilder(conversation_id="owner", workspace_root=tmp_path)
    builder._history_store.append(LLMMessage("user", "Look at the actual pixels", images=[image], attachment_refs=refs))
    adapter = OpenAIAdapter(LLMSettings(api_key="", provider="openai", wire_api="responses"))
    try:
        expected_responses = adapter._build_responses_input(builder._history)
        expected_chat = _openai_chat_messages(builder._history)
        snapshot = builder.export_snapshot()
        assert snapshot["history"][0]["images"][0].get("detail") == detail
        restored = ContextBuilder(conversation_id="owner", workspace_root=tmp_path)
        restored.load_snapshot(snapshot)
        if stored:
            class Store:
                def get_payload(self, artifact_id, *, conversation_id, workspace_root):
                    assert (artifact_id, conversation_id, workspace_root) == ("owned-image", "owner", str(tmp_path))
                    return {"native_data": "aW1hZ2U=", "metadata": {"attachment": refs[0]}}
            restored._attachment_store = Store()
            restored._rehydrate_attachment_refs(AgentState(user_message="continue", conversation_id="owner"), tmp_path)
        assert restored._history[0].images == builder._history[0].images
        assert adapter._build_responses_input(restored._history) == expected_responses
        assert _openai_chat_messages(restored._history) == expected_chat
    finally:
        await adapter.aclose()


def test_view_image_registration_schema_and_detail_policy(tmp_path) -> None:
    from types import SimpleNamespace
    from backend.agent.tool_schema_derivation import effective_toolset_policy
    from backend.artifact.store import ArtifactStore
    from backend.config import AppConfig, FeatureFlags
    from backend.services.tool_registry_factory import build_tool_registry
    from backend.tools.toolsets import ToolsetPolicy

    artifacts = ArtifactStore(storage_dir=tmp_path / "artifacts")
    enabled_registry = build_tool_registry(
        artifacts,
        workspace_root=tmp_path,
        config=AppConfig(llm=LLMSettings(api_key=""), feature_flags=FeatureFlags({"view_image": True})),
    )
    view_tool = enabled_registry.get_tool("view_image")
    assert view_tool is not None
    assert view_tool.activity_kind == "imageView"
    assert view_tool.result_kind == "image_view"

    disabled_registry = build_tool_registry(
        artifacts,
        workspace_root=tmp_path,
        config=AppConfig(llm=LLMSettings(api_key=""), feature_flags=FeatureFlags({"view_image": False})),
    )
    assert disabled_registry.get_tool("view_image") is None

    no_original_schema = view_tool.model_schema_for_policy(ToolsetPolicy(supports_image_detail_original=False))
    assert "detail" not in no_original_schema.parameters["properties"]

    with_original_schema = view_tool.model_schema_for_policy(ToolsetPolicy(supports_image_detail_original=True))
    assert with_original_schema.parameters["properties"]["detail"]["enum"] == ["high", "original"]

    derived = effective_toolset_policy(
        base_policy=None,
        tool_registry=enabled_registry,
        disabled_tools=set(),
        requires_explicit_workspace=False,
        workspace_root=tmp_path,
        permission_mode="auto",
        model_info=SimpleNamespace(supports_image_detail_original=True, input=("text", "image"), extra={}),
        config_snapshot=AppConfig(llm=LLMSettings(api_key="")),
    )
    assert derived.supports_image_detail_original is True
    schemas = enabled_registry.get_schemas(toolset_policy=derived)
    view_wire = next(item for item in schemas if item["function"]["name"] == "view_image")
    assert "detail" in view_wire["function"]["parameters"]["properties"]


@pytest.mark.asyncio
async def test_view_image_execution_validation_and_public_projection(tmp_path) -> None:
    import base64
    from io import BytesIO
    from types import SimpleNamespace
    from PIL import Image
    from backend.agent.guardian.runtime import GuardianViewImageTool
    from backend.agent.message import ToolCallEvent
    from backend.agent.tool_events import tool_call_start_event
    from backend.agent.tool_projection import display_summary_for_result
    from backend.conversations.public_projection import project_public_tool_call
    from backend.llm.capabilities import ProviderCapabilities
    from backend.permissions.context import PermissionContext, ToolExecutionContext
    from backend.tools.registry import ToolRegistry
    from backend.tools.view_image import (
        VIEW_IMAGE_INVALID_MESSAGE,
        VIEW_IMAGE_UNSUPPORTED_MESSAGE,
        ViewImageTool,
    )

    image_buf = BytesIO()
    Image.new("RGB", (4, 5), "green").save(image_buf, format="PNG")
    png_bytes = image_buf.getvalue()
    # Extensionless image file and fake .png non-image file
    extless = tmp_path / "snapshot_without_ext"
    extless.write_bytes(png_bytes)
    fake_png = tmp_path / "fake.png"
    fake_png.write_text("not an image", encoding="utf-8")

    tool = ViewImageTool()
    registry = ToolRegistry()
    registry.register(tool)

    # Non-vision model rejected immediately before filesystem read
    no_vision_exec = SimpleNamespace(
        model_info=SimpleNamespace(input=("text",), supports_image_detail_original=False),
        config=SimpleNamespace(llm=SimpleNamespace(input_modalities=("text",), supports_image_detail_original=False)),
    )
    no_vision_ctx = ToolExecutionContext(
        permission=PermissionContext(),
        workspace_root=tmp_path,
        model_execution=no_vision_exec,
        llm=SimpleNamespace(capabilities=ProviderCapabilities(vision=False)),
    )
    denied_result = await tool.execute({"path": "snapshot_without_ext"}, no_vision_ctx)
    assert denied_result.is_error is True
    assert denied_result.content == VIEW_IMAGE_UNSUPPORTED_MESSAGE

    # Invalid image bytes rejected regardless of .png suffix
    vision_exec = SimpleNamespace(
        model_info=SimpleNamespace(input=("text", "image"), supports_image_detail_original=True),
        config=SimpleNamespace(llm=SimpleNamespace(input_modalities=("text", "image"), supports_image_detail_original=True)),
    )
    vision_ctx = ToolExecutionContext(
        permission=PermissionContext(),
        workspace_root=tmp_path,
        model_execution=vision_exec,
        llm=SimpleNamespace(capabilities=ProviderCapabilities(vision=True)),
    )
    invalid_result = await tool.execute({"path": "fake.png"}, vision_ctx)
    assert invalid_result.is_error is True
    assert invalid_result.content == VIEW_IMAGE_INVALID_MESSAGE

    bad_detail = await tool.execute({"path": "snapshot_without_ext", "detail": "low"}, vision_ctx)
    assert bad_detail.is_error is True
    assert "only supports `high` or `original`" in bad_detail.content

    # Original detail respected when model supports it
    ok_original = await tool.execute({"path": "snapshot_without_ext", "detail": "original"}, vision_ctx)
    assert not ok_original.is_error
    assert ok_original.images[0]["media_type"] == "image/png"
    assert ok_original.images[0]["detail"] == "original"
    assert base64.b64decode(ok_original.images[0]["data"]) == png_bytes
    assert ok_original.runtime_metadata["code_mode_result"] == {
        "image_url": f"data:image/png;base64,{ok_original.images[0]['data']}",
        "detail": "original",
    }
    assert ok_original.display_summary == str(extless.resolve())
    assert ok_original.output_files == [
        {
            "path": str(extless.resolve()),
            "name": "snapshot_without_ext",
            "mime_type": "image/png",
            "size": len(png_bytes),
            "is_image": True,
        }
    ]

    # Projection verification without base64 leak
    tc = ToolCallEvent(id="call-img-1", name="view_image", arguments={"path": "snapshot_without_ext", "detail": "original"})
    start_ev = tool_call_start_event(
        tc,
        started_epoch=1.0,
        iteration_id="iter:1",
        tool_registry=registry,
        workspace_root=tmp_path,
    )
    assert start_ev.data["activity_kind"] == "imageView"
    assert start_ev.data["result_kind"] == "image_view"
    summary = display_summary_for_result(tc, ok_original, status="success", tool_registry=registry)
    assert summary == str(extless.resolve())
    projected = project_public_tool_call(
        {
            **start_ev.data,
            "status": "success",
            "displaySummary": summary,
            "outputFiles": ok_original.output_files,
        }
    )
    assert projected["activityKind"] == "imageView"
    assert projected["resultKind"] == "image_view"
    assert projected["displaySummary"] == str(extless.resolve())
    assert projected["outputFiles"][0]["isImage"] is True
    assert ok_original.images[0]["data"] not in repr(projected)

    # Downgrades detail="original" to "high" when model lacks original detail capability
    standard_exec = SimpleNamespace(
        model_info=SimpleNamespace(input=("text", "image"), supports_image_detail_original=False),
        config=SimpleNamespace(llm=SimpleNamespace(input_modalities=("text", "image"), supports_image_detail_original=False)),
    )
    standard_ctx = ToolExecutionContext(permission=PermissionContext(), workspace_root=tmp_path, model_execution=standard_exec)
    ok_high = await tool.execute({"path": "snapshot_without_ext", "detail": "original"}, standard_ctx)
    assert not ok_high.is_error
    assert ok_high.images[0]["detail"] == "high"

    # GuardianViewImageTool propagates effective detail
    from backend.sandbox.policy import sandbox_policy_from_config_snapshot

    guardian_policy = sandbox_policy_from_config_snapshot(tmp_path, sandbox_mode="read-only")
    guardian_res = await GuardianViewImageTool(guardian_policy).execute({"path": "snapshot_without_ext", "detail": "original"}, vision_ctx)
    assert not guardian_res.is_error
    assert guardian_res.images[0]["detail"] == "original"
    assert guardian_res.images[0]["media_type"] == "image/png"
