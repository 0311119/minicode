from pathlib import Path

import pytest
from fastapi import Response

from backend.agent import instruction_discovery
from backend.api import routes_llm
from backend.api.models import PersonalizationUpdateRequest


def test_personalization_settings_round_trip_and_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Local user instructions use MiniCode's config-home INSTRUCTIONS.md without a save limit.
    # The project's instruction-read budget does not constrain this route.
    instructions_file = tmp_path / ".minicode" / "INSTRUCTIONS.md"
    clear_cache = []
    monkeypatch.setattr(routes_llm, "USER_INSTRUCTIONS_FILE", instructions_file)
    monkeypatch.setattr(routes_llm, "clear_guideline_cache", lambda: clear_cache.append(True))

    initial = routes_llm.get_personalization_settings_api(Response())
    assert initial == {
        "instructions": "",
        "path": str(instructions_file),
        "exists": False,
    }

    saved = routes_llm.update_personalization_settings_api(
        PersonalizationUpdateRequest(instructions="先复用现有结构\r\n再统一测试"),
        Response(),
    )
    assert instructions_file.read_text(encoding="utf-8") == "先复用现有结构\n再统一测试"
    assert saved["instructions"] == "先复用现有结构\n再统一测试"
    assert saved["exists"] is True

    cleared = routes_llm.update_personalization_settings_api(
        PersonalizationUpdateRequest(instructions="  \n"),
        Response(),
    )
    assert cleared["instructions"] == ""
    assert cleared["exists"] is False
    assert not instructions_file.exists()
    assert clear_cache == [True, True]


@pytest.mark.parametrize("instructions", [
    pytest.param("x" * 65537, id="ascii-above-cloud-limit"),
    pytest.param("九" * 25000, id="utf8-above-cloud-limit"),
    pytest.param("真实本地指令需要完整保存。\n" * 2500 + "末尾继续适用", id="full-multiline-local-instructions"),
])
def test_personalization_settings_save_and_discover_full_local_instructions(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    instructions: str,
) -> None:
    user_dir = tmp_path / ".minicode"
    instructions_file = user_dir / "INSTRUCTIONS.md"
    workspace = tmp_path / "workspace"
    (workspace / ".git").mkdir(parents=True)
    (workspace / ".minicode").mkdir()
    project_file = workspace / ".minicode" / "INSTRUCTIONS.md"
    project_instructions = "Project guidance keeps its independent byte budget."
    project_file.write_text(project_instructions, encoding="utf-8")
    clears = []
    monkeypatch.setattr(routes_llm, "USER_INSTRUCTIONS_FILE", instructions_file)
    monkeypatch.setattr(routes_llm, "clear_guideline_cache", lambda: clears.append(True))
    monkeypatch.setattr(instruction_discovery, "get_minicode_config_home_dir", lambda: user_dir)
    monkeypatch.setattr(instruction_discovery, "_get_managed_minicode_dir", lambda: tmp_path / "managed")
    authored = instructions
    assert len(authored.encode("utf-8")) > 65536

    response = Response()
    saved = routes_llm.update_personalization_settings_api(
        PersonalizationUpdateRequest(instructions=authored), response,
    )
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert instructions_file.read_bytes() == authored.encode("utf-8")
    assert instructions_file.read_text(encoding="utf-8") == authored
    assert saved == {"instructions": authored, "path": str(instructions_file), "exists": True}
    get_response = Response()
    assert routes_llm.get_personalization_settings_api(get_response) == saved
    assert get_response.headers["Cache-Control"] == "no-store"
    assert clears == [True]

    bundle = instruction_discovery.load_project_guideline_bundle(workspace, project_doc_max_bytes=16)
    user = next(block for block in bundle.blocks if block.source_kind == "user_instruction")
    project = next(block for block in bundle.blocks if block.source_kind == "project_instruction")
    assert user.path == instructions_file
    assert user.content == authored
    assert project.path == project_file
    assert project.content == project_instructions[:16]
    assert authored in bundle.rendered_markdown


def test_global_agents_migration_preserves_legacy_and_uses_same_prompt_owner(tmp_path, monkeypatch):
    from backend.agent.user_instructions import canonical_user_instructions_path

    user_dir = tmp_path / "user"
    user_dir.mkdir()
    canonical = canonical_user_instructions_path(user_dir)
    legacy = user_dir / "INSTRUCTIONS.md"
    legacy.write_text("Legacy authored guidance", encoding="utf-8")
    workspace = tmp_path / "project"
    workspace.mkdir()
    (workspace / ".git").mkdir()
    project = workspace / "AGENTS.md"
    project.write_text("Independent project guidance", encoding="utf-8")
    monkeypatch.setattr(routes_llm, "USER_INSTRUCTIONS_FILE", canonical)
    monkeypatch.setattr(instruction_discovery, "get_minicode_config_home_dir", lambda: user_dir)
    monkeypatch.setattr(instruction_discovery, "_get_managed_minicode_dir", lambda: tmp_path / "managed")
    instruction_discovery.clear_guideline_cache()

    initial = routes_llm.get_personalization_settings_api(Response())
    assert initial == {"path": str(canonical), "instructions": "Legacy authored guidance", "exists": True}
    assert not canonical.exists()
    bundle = instruction_discovery.load_project_guideline_bundle(workspace)
    assert next(block.path for block in bundle.blocks if block.source_kind == "user_instruction") == legacy

    saved = routes_llm.update_personalization_settings_api(
        PersonalizationUpdateRequest(instructions="Canonical guidance"), Response(),
    )
    assert saved == {"path": str(canonical), "instructions": "Canonical guidance", "exists": True}
    assert legacy.read_text() == "Legacy authored guidance"
    bundle = instruction_discovery.load_project_guideline_bundle(workspace)
    user = next(block for block in bundle.blocks if block.source_kind == "user_instruction")
    assert user.path == canonical
    assert user.content == "Canonical guidance"
    assert "Legacy authored guidance" not in bundle.rendered_markdown
    assert "Independent project guidance" in bundle.rendered_markdown

    cleared = routes_llm.update_personalization_settings_api(
        PersonalizationUpdateRequest(instructions=" \n"), Response(),
    )
    assert cleared == {"path": str(canonical), "instructions": "", "exists": True}
    assert canonical.read_text() == ""
    assert legacy.read_text() == "Legacy authored guidance"
    assert project.read_text() == "Independent project guidance"
    bundle = instruction_discovery.load_project_guideline_bundle(workspace)
    assert "Legacy authored guidance" not in bundle.rendered_markdown
    assert "Canonical guidance" not in bundle.rendered_markdown
    assert "Independent project guidance" in bundle.rendered_markdown


def test_existing_global_agents_wins_without_touching_either_file(tmp_path, monkeypatch):
    canonical = tmp_path / "AGENTS.md"
    canonical.write_text("Already canonical", encoding="utf-8")
    legacy = tmp_path / "INSTRUCTIONS.md"
    legacy.write_text("Keep legacy bytes", encoding="utf-8")
    monkeypatch.setattr(routes_llm, "USER_INSTRUCTIONS_FILE", canonical)
    assert routes_llm.get_personalization_settings_api(Response())["instructions"] == "Already canonical"
    assert legacy.read_text() == "Keep legacy bytes"


def test_global_agents_without_legacy_retains_empty_delete_behavior(tmp_path, monkeypatch):
    canonical = tmp_path / "AGENTS.md"
    monkeypatch.setattr(routes_llm, "USER_INSTRUCTIONS_FILE", canonical)
    routes_llm.update_personalization_settings_api(PersonalizationUpdateRequest(instructions="Guidance"), Response())
    assert canonical.read_text() == "Guidance"
    assert routes_llm.update_personalization_settings_api(PersonalizationUpdateRequest(instructions=""), Response())["exists"] is False
    assert not canonical.exists()
