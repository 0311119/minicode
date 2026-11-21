from pathlib import Path

import pytest
from fastapi import Response

from backend.api import routes_llm
from backend.api.models import PersonalizationUpdateRequest


def test_personalization_settings_round_trip_and_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Local user instructions use MiniCode's own file and have no save limit.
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


@pytest.mark.parametrize("instructions", ["x" * 65537, "九" * 25000],
                         ids=["ascii-above-cloud-limit", "utf8-above-cloud-limit"])
def test_personalization_settings_accepts_instructions_above_project_budget(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    instructions: str,
) -> None:
    instructions_file = tmp_path / "INSTRUCTIONS.md"
    clears = []
    monkeypatch.setattr(routes_llm, "USER_INSTRUCTIONS_FILE", instructions_file)
    monkeypatch.setattr(routes_llm, "clear_guideline_cache", lambda: clears.append(True))
    response = Response()
    saved = routes_llm.update_personalization_settings_api(
        PersonalizationUpdateRequest(instructions=instructions), response,
    )
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert instructions_file.read_bytes() == instructions.encode("utf-8")
    assert saved == {"instructions": instructions, "path": str(instructions_file), "exists": True}
    get_response = Response()
    assert routes_llm.get_personalization_settings_api(get_response) == saved
    assert get_response.headers["Cache-Control"] == "no-store"
    assert clears == [True]
