"""Real loopback MCP HTTP/OAuth peer for SDK and desktop acceptance checks."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import socket
import time
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from mcp.server.auth.provider import AccessToken, AuthorizationCode, AuthorizationParams, RefreshToken, TokenError, construct_redirect_uri
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions
from mcp.server.fastmcp import FastMCP
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from pydantic import AnyHttpUrl
from starlette.responses import HTMLResponse, RedirectResponse
from starlette.routing import Route


SCOPE = "local-mcp"


class LocalOAuthProvider:
    def __init__(self, base_url: str, log_path: Path, *, authorization="auto", fail_token=False):
        self.base_url, self.log_path = base_url, log_path
        self.authorization, self.fail_token = authorization, fail_token
        self.clients: dict[str, OAuthClientInformationFull] = {}
        self.codes: dict[str, AuthorizationCode] = {}
        self.authorizations: dict[str, AuthorizationParams] = {}
        self.access: dict[str, AccessToken] = {}
        self.refresh: dict[str, RefreshToken] = {}
        self.events: list[dict] = []

    def record(self, event: str, **data):
        row = {"event": event, "time": time.time(), "pid": os.getpid(), **data}
        self.events.append(row)
        with self.log_path.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(row, ensure_ascii=False) + "\n")

    async def get_client(self, client_id: str):
        return self.clients.get(client_id)

    async def register_client(self, client_info: OAuthClientInformationFull):
        self.clients[client_info.client_id] = client_info
        self.record("oauth.register", client_id=client_info.client_id)

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams):
        self.record("oauth.authorize", client_id=client.client_id, scopes=params.scopes)
        if self.authorization == "deny":
            return construct_redirect_uri(str(params.redirect_uri), error="access_denied",
                error_description="Local MCP fixture denied authorization", state=params.state)
        code = secrets.token_urlsafe(32)
        self.codes[code] = AuthorizationCode(code=code, client_id=client.client_id,
            scopes=params.scopes or [SCOPE], expires_at=time.time() + 120,
            code_challenge=params.code_challenge, redirect_uri=params.redirect_uri,
            redirect_uri_provided_explicitly=params.redirect_uri_provided_explicitly, resource=params.resource)
        self.authorizations[code] = params
        if self.authorization == "manual":
            return f"{self.base_url}/consent/{code}"
        return self.redirect(code)

    def redirect(self, code: str):
        params = self.authorizations[code]
        return construct_redirect_uri(str(params.redirect_uri), code=code, state=params.state)

    async def load_authorization_code(self, client, authorization_code: str):
        return self.codes.get(authorization_code)

    def issue(self, client_id, scopes, resource):
        access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        self.access[access] = AccessToken(token=access, client_id=client_id, scopes=scopes,
            expires_at=int(time.time()) + 3600, resource=resource or f"{self.base_url}/mcp")
        self.refresh[refresh] = RefreshToken(token=refresh, client_id=client_id, scopes=scopes,
            expires_at=int(time.time()) + 86400, resource=resource or f"{self.base_url}/mcp")
        self.record("oauth.token", scopes=scopes)
        return OAuthToken(access_token=access, refresh_token=refresh, expires_in=3600, scope=" ".join(scopes))

    async def exchange_authorization_code(self, client, authorization_code):
        self.codes.pop(authorization_code.code)
        if self.fail_token:
            self.record("oauth.token_rejected")
            raise TokenError("invalid_grant", "Local MCP fixture rejected the authorization code")
        return self.issue(client.client_id, authorization_code.scopes, authorization_code.resource)

    async def load_refresh_token(self, client, refresh_token: str):
        return self.refresh.get(refresh_token)

    async def exchange_refresh_token(self, client, refresh_token, scopes):
        self.refresh.pop(refresh_token.token)
        return self.issue(client.client_id, scopes, refresh_token.resource)

    async def load_access_token(self, token: str):
        return self.access.get(token)

    async def revoke_token(self, token):
        self.access.pop(token.token, None)
        self.refresh.pop(token.token, None)


class RequestRecorder:
    def __init__(self, app, provider):
        self.app, self.provider = app, provider

    async def __call__(self, scope, receive, send):
        async def record_send(message):
            if scope["type"] == "http" and message["type"] == "http.response.start":
                headers = dict(scope["headers"])
                self.provider.record("http", method=scope["method"], path=scope["path"],
                    status=message["status"], bearer=b"authorization" in headers,
                    test_header=headers.get(b"x-ref18", b"").decode())
            await send(message)
        await self.app(scope, receive, record_send)


def create_app(base_url: str, log_path: Path, *, mode="oauth", authorization="auto", fail_token=False):
    provider = LocalOAuthProvider(base_url, log_path, authorization=authorization, fail_token=fail_token)
    auth = AuthSettings(issuer_url=AnyHttpUrl(base_url), resource_server_url=AnyHttpUrl(f"{base_url}/mcp"),
        validate_token_resource=True, required_scopes=[SCOPE],
        client_registration_options=ClientRegistrationOptions(enabled=True, valid_scopes=[SCOPE], default_scopes=[SCOPE]))
    mcp = FastMCP("MiniCode local OAuth peer", host="127.0.0.1", json_response=True, stateless_http=True,
        auth_server_provider=provider if mode == "oauth" else None, auth=auth if mode == "oauth" else None)

    @mcp.tool()
    def local_echo(value: str) -> dict:
        provider.record("tools.call", name="local_echo", value=value)
        return {"echo": value, "pid": os.getpid()}

    app = mcp.streamable_http_app()
    if authorization == "manual":
        async def consent(request):
            code = request.path_params["code"]
            return HTMLResponse(f'<h1>Local MCP authorization</h1><p>No account is needed.</p>'
                f'<a href="/finish/{code}">Authorize local MCP</a> <a href="/deny/{code}">Deny</a>')
        async def finish(request):
            return RedirectResponse(provider.redirect(request.path_params["code"]))
        async def deny(request):
            params = provider.authorizations[request.path_params["code"]]
            return RedirectResponse(construct_redirect_uri(str(params.redirect_uri), error="access_denied",
                error_description="Local MCP fixture denied authorization", state=params.state))
        app.routes.extend([Route("/consent/{code}", consent), Route("/finish/{code}", finish), Route("/deny/{code}", deny)])
    return RequestRecorder(app, provider), provider


@asynccontextmanager
async def running_peer(runtime_root: Path, *, mode="oauth", authorization="auto", fail_token=False, port=0):
    runtime_root.mkdir(parents=True, exist_ok=True)
    listener = socket.socket()
    listener.bind(("127.0.0.1", port))
    listener.listen()
    base_url = f"http://127.0.0.1:{listener.getsockname()[1]}"
    app, provider = create_app(base_url, runtime_root / "requests.jsonl", mode=mode,
        authorization=authorization, fail_token=fail_token)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", log_level="warning"))
    task = asyncio.create_task(server.serve(sockets=[listener]))
    try:
        while not server.started:
            if task.done():
                await task
            await asyncio.sleep(0.01)
        (runtime_root / "ready.json").write_text(json.dumps({"pid": os.getpid(), "base_url": base_url,
            "mcp_url": f"{base_url}/mcp", "mode": mode, "authorization": authorization}) + "\n")
        yield provider, task
    finally:
        server.should_exit = True
        await task
        listener.close()


async def serve(args):
    async with running_peer(Path(args.runtime_root), mode=args.mode, authorization=args.authorization,
            fail_token=args.fail_token, port=args.port) as (provider, task):
        print(json.dumps({"base_url": provider.base_url, "pid": os.getpid()}), flush=True)
        await task


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime-root", required=True)
    parser.add_argument("--mode", choices=("oauth", "plain"), default="oauth")
    parser.add_argument("--authorization", choices=("auto", "manual", "deny"), default="auto")
    parser.add_argument("--fail-token", action="store_true")
    parser.add_argument("--port", type=int, default=0)
    asyncio.run(serve(parser.parse_args()))
