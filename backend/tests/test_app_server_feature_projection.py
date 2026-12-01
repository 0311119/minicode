from __future__ import annotations

import asyncio
import json

import pytest

from backend.app_server.protocol import JsonRpcSession
from backend.app_server.service import AppServerService


class QueueTransport:
    def __init__(self):
        self.incoming = asyncio.Queue()
        self.outgoing = asyncio.Queue()

    async def read_message(self):
        return await self.incoming.get()

    async def write_message(self, message):
        await self.outgoing.put(json.loads(message))

    async def close(self):
        pass


@pytest.mark.asyncio
@pytest.mark.parametrize("environment_value, expected", [(None, False), ("true", True), ("false", False)])
async def test_experimental_feature_rpc_reports_effective_enabled_value(monkeypatch, tmp_path, environment_value, expected):
    settings = tmp_path / "settings.json"
    settings.write_text(json.dumps({"features": {"global_search": False, "agent_editor": True}}))
    monkeypatch.setattr("backend.config_helpers.SETTINGS_FILE", settings)
    if environment_value is None:
        monkeypatch.delenv("MINICODE_FEATURE_GLOBAL_SEARCH", raising=False)
    else:
        monkeypatch.setenv("MINICODE_FEATURE_GLOBAL_SEARCH", environment_value)
    monkeypatch.delenv("MINICODE_FEATURE_AGENT_EDITOR", raising=False)
    monkeypatch.delenv("MINICODE_FEATURE_AGENT_TRACE_EXPORT_V1", raising=False)

    transport = QueueTransport()
    session = JsonRpcSession(transport)
    service = AppServerService(default_workspace=tmp_path)
    service.bind(session)
    serving = asyncio.create_task(session.serve_forever())

    async def request(request_id, method):
        await transport.incoming.put(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": {}}))
        response = await asyncio.wait_for(transport.outgoing.get(), 5)
        assert response["id"] == request_id
        assert "error" not in response, response
        return response["result"]

    try:
        await request(1, "initialize")
        await request(2, "initialized")
        result = await request(3, "experimentalFeature/list")
        features = {item["name"]: item["enabled"] for item in result["data"]}
        assert features["global_search"] is expected
        assert features["agent_editor"] is True
        assert features["agent_trace_export_v1"] is False
        assert result["nextCursor"] is None
    finally:
        await transport.incoming.put(None)
        await asyncio.wait_for(serving, 5)
        await service.shutdown()
