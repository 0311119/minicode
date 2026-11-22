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
