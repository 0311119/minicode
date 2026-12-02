from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from backend.app_server.protocol import INVALID_PARAMS, JsonRpcSession
from backend.app_server.service import AppServerService
from backend.conversations.repository import ConversationRepository


class _QueueTransport:
    def __init__(self) -> None:
        self.incoming: asyncio.Queue[str | None] = asyncio.Queue()
        self.outgoing: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    async def read_message(self) -> str | None:
        return await self.incoming.get()

    async def write_message(self, message: str) -> None:
        await self.outgoing.put(json.loads(message))

    async def close(self) -> None:
        pass


class _RpcHarness:
    def __init__(self, service: AppServerService) -> None:
        self.transport = _QueueTransport()
        self.session = JsonRpcSession(self.transport)
        service.bind(self.session)
        self._task = asyncio.create_task(self.session.serve_forever())
        self._next_id = 1

    async def init(self) -> None:
        await self.rpc("initialize", {"clientInfo": {"name": "test", "version": "1.0"}})
        await self.transport.incoming.put(
            json.dumps({"jsonrpc": "2.0", "method": "initialized", "params": {}})
        )
        await asyncio.sleep(0.01)

    async def rpc_raw(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        req_id = self._next_id
        self._next_id += 1
        await self.transport.incoming.put(
            json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
        )
        deadline = asyncio.get_running_loop().time() + 5.0
        while True:
            remaining = max(0.05, deadline - asyncio.get_running_loop().time())
            msg = await asyncio.wait_for(self.transport.outgoing.get(), timeout=remaining)
            if msg.get("id") == req_id:
                return msg

    async def rpc(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        msg = await self.rpc_raw(method, params)
        if "error" in msg:
            raise AssertionError(f"RPC {method} failed: {msg['error']}")
        return msg["result"]

    async def close(self) -> None:
        await self.transport.incoming.put(None)
        await self._task


def _make_service(tmp_path: Path) -> tuple[AppServerService, ConversationRepository]:
    repo = ConversationRepository(tmp_path / "conversations")
    service = AppServerService(
        repository=repo,
        default_workspace=tmp_path,
    )
    return service, repo


@pytest.mark.asyncio
async def test_thread_list_default_archived_and_transitions(tmp_path: Path) -> None:
    service, _repo = _make_service(tmp_path)
    rpc = _RpcHarness(service)
    try:
        await rpc.init()
        ws = str(tmp_path)
        t1 = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]
        t2 = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]
        t3 = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]
        await rpc.rpc("thread/name/set", {"threadId": t1, "name": "Alpha"})
        await rpc.rpc("thread/name/set", {"threadId": t2, "name": "Beta"})
        await rpc.rpc("thread/name/set", {"threadId": t3, "name": "Gamma"})

        await rpc.rpc("thread/archive", {"threadId": t2})

        omitted = await rpc.rpc("thread/list", {})
        explicit_null = await rpc.rpc("thread/list", {"archived": None})
        explicit_false = await rpc.rpc("thread/list", {"archived": False})
        explicit_true = await rpc.rpc("thread/list", {"archived": True})

        assert {row["id"] for row in omitted["data"]} == {t1, t3}
        assert {row["id"] for row in explicit_null["data"]} == {t1, t3}
        assert {row["id"] for row in explicit_false["data"]} == {t1, t3}
        assert [row["id"] for row in explicit_true["data"]] == [t2]
        assert explicit_true["data"][0]["archived"] is True

        await rpc.rpc("thread/unarchive", {"threadId": t2})
        after_unarchive_active = await rpc.rpc("thread/list", {})
        after_unarchive_archived = await rpc.rpc("thread/list", {"archived": True})
        assert {row["id"] for row in after_unarchive_active["data"]} == {t1, t2, t3}
        assert after_unarchive_archived["data"] == []

        bad = await rpc.rpc_raw("thread/list", {"archived": "false"})
        assert bad["error"]["code"] == INVALID_PARAMS
    finally:
        await rpc.close()


@pytest.mark.asyncio
async def test_thread_list_pagination_sorting_and_cursors(tmp_path: Path) -> None:
    service, _repo = _make_service(tmp_path)
    rpc = _RpcHarness(service)
    try:
        await rpc.init()
        ws = str(tmp_path)
        # Create 3 threads rapidly (often within the same wall-clock second)
        t1 = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]
        await asyncio.sleep(0.002)
        t2 = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]
        await asyncio.sleep(0.002)
        t3 = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]

        # Rename in non-creation order (t2 -> t3 -> t1) so updated_at differs from created_at
        await asyncio.sleep(0.002)
        await rpc.rpc("thread/name/set", {"threadId": t2, "name": "Beta"})
        await asyncio.sleep(0.002)
        await rpc.rpc("thread/name/set", {"threadId": t3, "name": "Gamma"})
        await asyncio.sleep(0.002)
        await rpc.rpc("thread/name/set", {"threadId": t1, "name": "Alpha"})

        async def _collect_all(sort_key: str, sort_direction: str) -> tuple[list[str], list[dict[str, Any]]]:
            ids: list[str] = []
            pages: list[dict[str, Any]] = []
            cursor: str | None = None
            while True:
                params: dict[str, Any] = {
                    "limit": 1,
                    "sortKey": sort_key,
                    "sortDirection": sort_direction,
                }
                if cursor is not None:
                    params["cursor"] = cursor
                page = await rpc.rpc("thread/list", params)
                pages.append(page)
                ids.extend(row["id"] for row in page["data"])
                cursor = page["nextCursor"]
                if cursor is None:
                    break
            return ids, pages

        created_desc, created_desc_pages = await _collect_all("created_at", "desc")
        created_asc, _ = await _collect_all("created_at", "asc")
        updated_desc, _ = await _collect_all("updated_at", "desc")
        updated_asc, _ = await _collect_all("updated_at", "asc")

        assert created_desc == [t3, t2, t1]
        assert created_asc == [t1, t2, t3]
        assert updated_desc == [t1, t3, t2]
        assert updated_asc == [t2, t3, t1]

        # Each intermediate page carries nextCursor & backwardsCursor; final page has nextCursor=None
        assert created_desc_pages[0]["nextCursor"] is not None
        assert created_desc_pages[1]["nextCursor"] is not None
        assert created_desc_pages[2]["nextCursor"] is None
        assert created_desc_pages[1]["backwardsCursor"] is not None

        # Using page 2's backwardsCursor in opposite direction walks inclusively back to page 1
        reversed_from_page2 = await rpc.rpc(
            "thread/list",
            {
                "sortKey": "created_at",
                "sortDirection": "asc",
                "cursor": created_desc_pages[1]["backwardsCursor"],
                "limit": 10,
            },
        )
        assert [row["id"] for row in reversed_from_page2["data"]] == [t2, t3]

        # Malformed cursor and sortKey-mismatched cursor fail with INVALID_PARAMS
        bad_cursor = await rpc.rpc_raw("thread/list", {"cursor": "not-a-valid-cursor"})
        assert bad_cursor["error"]["code"] == INVALID_PARAMS

        mismatched = await rpc.rpc_raw(
            "thread/list",
            {"sortKey": "updated_at", "cursor": created_desc_pages[0]["nextCursor"]},
        )
        assert mismatched["error"]["code"] == INVALID_PARAMS

        bad_sort = await rpc.rpc_raw("thread/list", {"sortKey": "unknown_key"})
        assert bad_sort["error"]["code"] == INVALID_PARAMS
    finally:
        await rpc.close()


@pytest.mark.asyncio
async def test_thread_list_query_filters_and_combined_pagination(tmp_path: Path) -> None:
    service, repo = _make_service(tmp_path)
    rpc = _RpcHarness(service)
    try:
        await rpc.init()
        ws_a = tmp_path / "repo-a"
        ws_b = tmp_path / "repo-b"
        ws_a.mkdir()
        ws_b.mkdir()

        t1 = (
            await rpc.rpc(
                "thread/start",
                {"cwd": str(ws_a), "modelProvider": "openai", "model": "gpt-5.4"},
            )
        )["thread"]["id"]
        await asyncio.sleep(0.002)
        t2 = (
            await rpc.rpc(
                "thread/start",
                {"cwd": str(ws_b), "modelProvider": "anthropic", "model": "claude-sonnet"},
            )
        )["thread"]["id"]
        await asyncio.sleep(0.002)
        t3 = (
            await rpc.rpc(
                "thread/start",
                {"cwd": str(ws_a), "modelProvider": "openai", "model": "gpt-5.4"},
            )
        )["thread"]["id"]
        await asyncio.sleep(0.002)
        # Unnamed thread with user message preview
        t4_rec = repo.create_conversation(
            title="New thread",
            workspace_root=str(ws_a),
            execution_cwd=str(ws_a),
            model_selection={"provider": "openai", "model": "gpt-5.4"},
        )
        repo.append_transcript_message(
            t4_rec.id,
            {"id": "msg-u4", "role": "user", "content": "Investigate alpha pagination regression"},
        )
        t4 = t4_rec.id

        await rpc.rpc("thread/name/set", {"threadId": t1, "name": "Alpha Planner"})
        await rpc.rpc("thread/name/set", {"threadId": t2, "name": "Beta Diagnostics"})
        await rpc.rpc("thread/name/set", {"threadId": t3, "name": "Alpha Builder"})

        # searchTerm matches named title and unnamed user preview (case-insensitive)
        by_search = await rpc.rpc("thread/list", {"searchTerm": "ALPHA"})
        assert {row["id"] for row in by_search["data"]} == {t1, t3, t4}

        # searchTerm does NOT falsely match default "New thread" placeholder
        by_default_placeholder = await rpc.rpc("thread/list", {"searchTerm": "New thread"})
        assert by_default_placeholder["data"] == []

        # Single cwd and array cwd (with trailing slash normalization), plus empty cwd: [] -> 0 rows
        by_cwd_a = await rpc.rpc("thread/list", {"cwd": f"{ws_a}/"})
        assert {row["id"] for row in by_cwd_a["data"]} == {t1, t3, t4}

        by_cwd_both = await rpc.rpc("thread/list", {"cwd": [str(ws_a), str(ws_b)]})
        assert {row["id"] for row in by_cwd_both["data"]} == {t1, t2, t3, t4}

        by_cwd_empty = await rpc.rpc("thread/list", {"cwd": []})
        assert by_cwd_empty["data"] == []

        # modelProviders: [] returns all providers (Codex Desktop sends []); non-empty filters
        by_provider_empty = await rpc.rpc(
            "thread/list",
            {
                "modelProviders": [],
                "sourceKinds": ["cli", "vscode", "appServer"],
                "useStateDbOnly": True,
            },
        )
        assert {row["id"] for row in by_provider_empty["data"]} == {t1, t2, t3, t4}

        by_provider_anthropic = await rpc.rpc("thread/list", {"modelProviders": ["anthropic"]})
        assert [row["id"] for row in by_provider_anthropic["data"]] == [t2]

        # Combined filter + excludedThreadIds + limit=1 pagination
        page1 = await rpc.rpc(
            "thread/list",
            {
                "cwd": str(ws_a),
                "searchTerm": "alpha",
                "modelProviders": ["openai"],
                "excludedThreadIds": [t3],
                "sortKey": "created_at",
                "sortDirection": "asc",
                "limit": 1,
            },
        )
        assert [row["id"] for row in page1["data"]] == [t1]
        assert page1["nextCursor"] is not None

        page2 = await rpc.rpc(
            "thread/list",
            {
                "cwd": str(ws_a),
                "searchTerm": "alpha",
                "modelProviders": ["openai"],
                "excludedThreadIds": [t3],
                "sortKey": "created_at",
                "sortDirection": "asc",
                "limit": 1,
                "cursor": page1["nextCursor"],
            },
        )
        assert [row["id"] for row in page2["data"]] == [t4]
        assert page2["nextCursor"] is None

        too_many_excluded = await rpc.rpc_raw(
            "thread/list",
            {"excludedThreadIds": [f"id-{i}" for i in range(101)]},
        )
        assert too_many_excluded["error"]["code"] == INVALID_PARAMS
    finally:
        await rpc.close()


@pytest.mark.asyncio
async def test_thread_list_row_schema_for_desktop_search_rendering(tmp_path: Path) -> None:
    service, repo = _make_service(tmp_path)
    rpc = _RpcHarness(service)
    try:
        await rpc.init()
        ws = str(tmp_path)
        named_id = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]
        await rpc.rpc("thread/name/set", {"threadId": named_id, "name": "Release Audit"})

        unnamed_empty_id = (await rpc.rpc("thread/start", {"cwd": ws}))["thread"]["id"]

        unnamed_msg = repo.create_conversation(
            title="New thread",
            workspace_root=ws,
            execution_cwd=ws,
        )
        repo.append_transcript_message(
            unnamed_msg.id,
            {"id": "msg-preview", "role": "user", "content": "First prompt preview line"},
        )

        listed = await rpc.rpc("thread/list", {"limit": 10})
        by_id = {row["id"]: row for row in listed["data"]}

        # Named thread
        named_row = by_id[named_id]
        assert named_row["name"] == "Release Audit"
        assert named_row["title"] == "Release Audit"
        assert isinstance(named_row["preview"], str)
        assert isinstance(named_row["createdAt"], int) and named_row["createdAt"] > 1_000_000_000
        assert isinstance(named_row["updatedAt"], int) and named_row["updatedAt"] > 1_000_000_000
        assert isinstance(named_row["recencyAt"], int) and named_row["recencyAt"] > 1_000_000_000

        # Unnamed thread without messages: preview MUST still be a string so Desktop `.preview.trim()` never throws
        empty_row = by_id[unnamed_empty_id]
        assert empty_row["name"] is None
        assert empty_row["preview"] == ""

        # Unnamed thread with user message: preview carries first user message
        msg_row = by_id[unnamed_msg.id]
        assert msg_row["name"] is None
        assert msg_row["preview"] == "First prompt preview line"

        # Simulate Codex Desktop row title extraction: (name?.trim()) || preview.trim() || cwd.trim() || id
        def desktop_title(row: dict[str, Any]) -> str:
            name = (row["name"] or "").strip() if isinstance(row["name"], str) else ""
            return name or row["preview"].strip() or row["cwd"].strip() or row["id"]

        assert desktop_title(named_row) == "Release Audit"
        assert desktop_title(msg_row) == "First prompt preview line"
        assert desktop_title(empty_row) == ws
    finally:
        await rpc.close()
