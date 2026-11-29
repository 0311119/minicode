from dataclasses import replace

import pytest

from backend.artifact.store import ArtifactStore
from backend.config import PermissionSettings
from backend.permissions.checker import PermissionChecker
from backend.permissions.context import PermissionContext
from backend.tools.base import PermissionLevel
from backend.tools.plan_tool import ExitPlanModeTool
from backend.tools.read_file import ReadFileTool
from backend.tools.write_file import WriteFileTool


@pytest.mark.parametrize("source", ["content_rule", "session_override", "static_policy"])
@pytest.mark.parametrize("approval_policy,expected", [("on-request", "ask"), ("never", "deny")])
@pytest.mark.parametrize("requirements_source", ["", "managed/requirements.toml"])
def test_plan_read_preserves_explicit_approval_rules(tmp_path, source, approval_policy, expected, requirements_source):
    settings = PermissionSettings()
    overrides = {}
    if source == "content_rule":
        settings = replace(settings, content_ask_rules=["read_file(note.txt)"])
    elif source == "session_override":
        overrides["read_file"] = PermissionLevel.CONFIRM
    else:
        settings = replace(settings, require_confirm=["read_file"])
    checker = PermissionChecker(settings, tmp_path)
    tool = ReadFileTool(ArtifactStore(storage_dir=tmp_path / "artifacts"))
    decision = checker.evaluate(tool.name, {"file_path": "note.txt"}, tool=tool,
        context=PermissionContext(mode="plan", workspace_root=tmp_path,
            session_overrides=overrides, approval_policy=approval_policy, requirements_source=requirements_source))
    assert decision.decision == expected
    assert decision.matched_rule_source == (source if expected == "ask" else "managed_requirements" if requirements_source else "approval_policy")
    if requirements_source:
        assert decision.scope["requirements_source"] == requirements_source
    else:
        assert "requirements_source" not in decision.scope


def test_plan_keeps_read_defaults_and_exit_confirmation(tmp_path):
    checker = PermissionChecker(PermissionSettings(), tmp_path)
    context = PermissionContext(mode="plan", workspace_root=tmp_path)
    reader = ReadFileTool(ArtifactStore(storage_dir=tmp_path / "artifacts"))
    assert checker.evaluate(reader.name, {"file_path": "note.txt"}, tool=reader, context=context).decision == "allow"
    exit_tool = ExitPlanModeTool(tmp_path)
    assert checker.evaluate(exit_tool.name, {}, tool=exit_tool, context=context).decision == "ask"


def test_plan_file_exception_keeps_content_ask_without_enabling_other_writes(tmp_path):
    plan_path = tmp_path / "plan.md"
    context = PermissionContext(mode="plan", workspace_root=tmp_path,
        filesystem_constraints={"plan_files": [str(plan_path)]})
    tool = WriteFileTool()
    args = {"file_path": str(plan_path), "content": "# Plan"}
    default = PermissionChecker(PermissionSettings(), tmp_path)
    assert default.evaluate(tool.name, args, tool=tool, context=context).decision == "allow"
    restricted = PermissionChecker(PermissionSettings(content_ask_rules=["write_file"]), tmp_path)
    assert restricted.evaluate(tool.name, args, tool=tool, context=context).decision == "ask"
    assert restricted.evaluate(tool.name, {**args, "file_path": str(tmp_path / "other.md")},
        tool=tool, context=context).decision == "deny"


def test_plan_file_tool_schema_exposure_and_fail_closed_execution_checks(tmp_path):
    from backend.permissions.environment_scope import (
        EnvironmentPermissionScope,
        FileSystemAccessMode,
        FileSystemPath,
        FileSystemSandboxEntry,
        FileSystemSandboxPolicy,
        FileSystemSpecialPath,
        PermissionProfile,
    )
    from backend.tools.command_tool import RunCommandTool
    from backend.tools.edit_file import EditFileTool
    from backend.tools.registry import ToolRegistry

    plan_path = (tmp_path / "plans" / "owner-plan.md").resolve()
    other_plan = (tmp_path / "plans" / "other-plan.md").resolve()
    workspace_file = (tmp_path / "app.py").resolve()
    cwd_uri = tmp_path.resolve().as_uri()
    writable_scope = EnvironmentPermissionScope(
        "local",
        PermissionProfile.managed(FileSystemSandboxPolicy.restricted([
            FileSystemSandboxEntry(FileSystemPath.special(FileSystemSpecialPath.ROOT), FileSystemAccessMode.READ),
            FileSystemSandboxEntry(FileSystemPath("path", plan_path.as_uri()), FileSystemAccessMode.WRITE),
        ])),
        cwd_uri,
        (cwd_uri,),
        "darwin",
    )
    readonly_scope = EnvironmentPermissionScope(
        "local",
        PermissionProfile.managed(FileSystemSandboxPolicy.restricted([
            FileSystemSandboxEntry(FileSystemPath.special(FileSystemSpecialPath.ROOT), FileSystemAccessMode.READ),
        ])),
        cwd_uri,
        (cwd_uri,),
        "darwin",
    )

    registry = ToolRegistry()
    write_tool = WriteFileTool()
    edit_tool = EditFileTool()
    artifacts = ArtifactStore(storage_dir=tmp_path / "artifacts")
    read_tool = ReadFileTool(artifacts)
    cmd_tool = RunCommandTool(artifacts)
    exit_tool = ExitPlanModeTool(tmp_path)
    for item in (write_tool, edit_tool, read_tool, cmd_tool, exit_tool):
        registry.register(item)

    checker = PermissionChecker(PermissionSettings(), tmp_path)
    plan_ctx = PermissionContext(
        mode="plan",
        workspace_root=tmp_path,
        filesystem_constraints={"plan_files": [str(plan_path)]},
        environment_scope=writable_scope,
    )
    views = {view.name: view for view in registry.build_schema_views(permission_checker=checker, permission_context=plan_ctx)}
    assert views["write_file"].exposure != "hidden"
    assert views["edit_file"].exposure != "hidden"
    assert views["read_file"].exposure != "hidden"
    assert views["exit_plan_mode"].exposure != "hidden"
    assert views["run_command"].exposure == "hidden"

    # Without plan_files, with read-only scope, or with explicit deny rules, edit/write stay hidden.
    empty_plan_ctx = PermissionContext(mode="plan", workspace_root=tmp_path, environment_scope=readonly_scope)
    empty_views = {view.name: view for view in registry.build_schema_views(permission_checker=checker, permission_context=empty_plan_ctx)}
    assert empty_views["write_file"].exposure == "hidden"
    assert empty_views["edit_file"].exposure == "hidden"

    blocked_scope_ctx = PermissionContext(
        mode="plan",
        workspace_root=tmp_path,
        filesystem_constraints={"plan_files": [str(plan_path)]},
        environment_scope=readonly_scope,
    )
    blocked_views = {view.name: view for view in registry.build_schema_views(permission_checker=checker, permission_context=blocked_scope_ctx)}
    assert blocked_views["write_file"].exposure == "hidden"
    assert blocked_views["edit_file"].exposure == "hidden"

    content_denied_checker = PermissionChecker(
        PermissionSettings(content_deny_rules=[f"write_file({plan_path})"]),
        tmp_path,
    )
    denied_views = {view.name: view for view in registry.build_schema_views(permission_checker=content_denied_checker, permission_context=plan_ctx)}
    assert denied_views["write_file"].exposure == "hidden"
    assert denied_views["edit_file"].exposure != "hidden"

    # Real runtime call checks remain strict against empty args, workspace files, and foreign plans.
    assert checker.evaluate("write_file", {}, tool=write_tool, context=plan_ctx).decision == "deny"
    assert checker.evaluate("edit_file", {}, tool=edit_tool, context=plan_ctx).decision == "deny"
    assert checker.evaluate("write_file", {"file_path": str(workspace_file), "content": "x"}, tool=write_tool, context=plan_ctx).decision == "deny"
    assert checker.evaluate("write_file", {"file_path": str(other_plan), "content": "x"}, tool=write_tool, context=plan_ctx).decision == "deny"
    assert checker.evaluate("write_file", {"file_path": str(plan_path), "content": "x"}, tool=write_tool, context=plan_ctx).decision == "allow"
    assert checker.evaluate("edit_file", {"file_path": str(plan_path), "old_string": "a", "new_string": "b"}, tool=edit_tool, context=plan_ctx).decision == "allow"
