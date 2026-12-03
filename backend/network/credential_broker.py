"""Outbound credential masking broker and host-allowlisted HTTP proxy."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import ipaddress
import secrets
from typing import Any
from urllib.parse import urlsplit

import httpx

_DEFAULT_AUTH_HEADERS: tuple[str, ...] = (
    "authorization",
    "x-api-key",
    "api-key",
    "proxy-authorization",
)


@dataclass(frozen=True, slots=True)
class CredentialRule:
    env_var: str
    secret_value: str
    allowed_hosts: tuple[str, ...]
    header_names: tuple[str, ...] = _DEFAULT_AUTH_HEADERS
    require_https: bool = True


def _normalize_host(raw: str) -> str:
    host = str(raw or "").strip().lower().rstrip(".")
    if host.startswith("[") and host.endswith("]"):
        host = host[1:-1]
    return host


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def host_matches_allowlist(host: str, allowed_hosts: Sequence[str]) -> bool:
    """Return True only when `host` matches an exact or wildcard domain entry."""
    norm_host = _normalize_host(host)
    if not norm_host or _is_ip_literal(norm_host):
        return False
    for raw_pattern in allowed_hosts:
        pattern = _normalize_host(raw_pattern)
        if not pattern:
            continue
        if pattern.startswith("*."):
            suffix = pattern[2:]
            if suffix and norm_host.endswith(f".{suffix}") and len(norm_host) > len(suffix) + 1:
                return True
        elif norm_host == pattern:
            return True
    return False


class CredentialBroker:
    """Substitutes dummy tokens into child environments and injects real secrets only on allowlisted outbound hosts."""

    def __init__(self, rules: Sequence[CredentialRule] = ()) -> None:
        self._rules: list[CredentialRule] = []
        self._dummy_to_rule: dict[str, CredentialRule] = {}
        self._env_to_dummy: dict[str, str] = {}
        for rule in rules:
            if not rule.env_var or not rule.secret_value:
                continue
            dummy = f"minicode_cred_{secrets.token_hex(12)}"
            norm_rule = CredentialRule(
                env_var=rule.env_var,
                secret_value=rule.secret_value,
                allowed_hosts=tuple(_normalize_host(h) for h in rule.allowed_hosts if _normalize_host(h)),
                header_names=tuple(h.lower() for h in rule.header_names if h.strip()),
                require_https=bool(rule.require_https),
            )
            self._rules.append(norm_rule)
            self._dummy_to_rule[dummy] = norm_rule
            self._env_to_rule = getattr(self, "_env_to_rule", {})
            self._env_to_rule[rule.env_var] = norm_rule
            self._env_to_dummy[rule.env_var] = dummy

    @property
    def dummy_tokens(self) -> dict[str, str]:
        return dict(self._env_to_dummy)

    def mask_environment(self, env: Mapping[str, str]) -> dict[str, str]:
        masked = dict(env)
        for env_var, dummy in self._env_to_dummy.items():
            if env_var in masked and masked[env_var]:
                masked[env_var] = dummy
        return masked

    def inject_outbound_headers(
        self,
        url: str,
        headers: Mapping[str, str],
    ) -> tuple[dict[str, str], list[dict[str, Any]]]:
        parsed = urlsplit(str(url or ""))
        scheme = parsed.scheme.lower()
        host = _normalize_host(parsed.hostname or "")
        out_headers: dict[str, str] = {}
        events: list[dict[str, Any]] = []

        for key, value in headers.items():
            lower_key = key.lower()
            cur_val = str(value)
            matched_dummies = [dummy for dummy in self._dummy_to_rule if dummy in cur_val]
            if not matched_dummies:
                out_headers[key] = cur_val
                continue

            blocked_reason: str | None = None
            new_val = cur_val
            for dummy in matched_dummies:
                rule = self._dummy_to_rule[dummy]
                if rule.header_names and lower_key not in rule.header_names:
                    blocked_reason = "disallowed_header"
                    events.append(
                        {
                            "action": "blocked",
                            "env_var": rule.env_var,
                            "host": host,
                            "header": lower_key,
                            "reason": blocked_reason,
                        }
                    )
                    continue
                if rule.require_https and scheme != "https":
                    blocked_reason = "https_required"
                    events.append(
                        {
                            "action": "blocked",
                            "env_var": rule.env_var,
                            "host": host,
                            "header": lower_key,
                            "reason": blocked_reason,
                        }
                    )
                    continue
                if not host_matches_allowlist(host, rule.allowed_hosts):
                    blocked_reason = "host_not_allowlisted"
                    events.append(
                        {
                            "action": "blocked",
                            "env_var": rule.env_var,
                            "host": host,
                            "header": lower_key,
                            "reason": blocked_reason,
                        }
                    )
                    continue

                new_val = new_val.replace(dummy, rule.secret_value)
                events.append(
                    {
                        "action": "injected",
                        "env_var": rule.env_var,
                        "host": host,
                        "header": lower_key,
                    }
                )

            if blocked_reason is not None and any(d in new_val for d in matched_dummies):
                # Strip un-authorized dummy placeholders rather than leaking or forwarding them.
                continue
            out_headers[key] = new_val

        return out_headers, events

    def scrub_text(self, text: str) -> str:
        if not text:
            return text
        cleaned = text
        for rule in sorted(self._rules, key=lambda item: len(item.secret_value), reverse=True):
            if rule.secret_value in cleaned:
                cleaned = cleaned.replace(rule.secret_value, f"[REDACTED:{rule.env_var}]")
        return cleaned


class CredentialMaskingHttpProxy:
    """Lightweight loopback HTTP proxy enforcing CredentialBroker rules on outbound requests."""

    def __init__(
        self,
        broker: CredentialBroker,
        *,
        host: str = "127.0.0.1",
        port: int = 0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._broker = broker
        self._host = host
        self._requested_port = port
        self._transport = transport
        self._server: asyncio.AbstractServer | None = None
        self._audit: list[dict[str, Any]] = []
        self._bound_port: int = 0

    @property
    def url(self) -> str:
        if not self._bound_port:
            return ""
        return f"http://{self._host}:{self._bound_port}"

    @property
    def audit_log(self) -> list[dict[str, Any]]:
        return list(self._audit)

    async def start(self) -> str:
        if self._server is not None:
            return self.url
        self._server = await asyncio.start_server(
            self._handle_client, self._host, self._requested_port
        )
        sockets = self._server.sockets or []
        if sockets:
            self._bound_port = int(sockets[0].getsockname()[1])
        return self.url

    async def aclose(self) -> None:
        if self._server is None:
            return
        self._server.close()
        await self._server.wait_closed()
        self._server = None

    async def _handle_client(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10.0)
        except Exception:
            writer.close()
            return

        head_text = raw_head.decode("latin-1", errors="replace")
        lines = head_text.split("\r\n")
        if not lines or not lines[0]:
            writer.close()
            return
        parts = lines[0].split(" ", 2)
        if len(parts) < 2:
            writer.close()
            return
        method, target = parts[0].upper(), parts[1]
        if method == "CONNECT":
            msg = b"CONNECT tunnel inspection is disabled; send origin-form or reverse-proxy URL."
            writer.write(
                (
                    "HTTP/1.1 501 Not Implemented\r\n"
                    f"Content-Length: {len(msg)}\r\n"
                    "Connection: close\r\n\r\n"
                ).encode("latin-1")
                + msg
            )
            await writer.drain()
            writer.close()
            return
        if target.startswith("/http://") or target.startswith("/https://"):
            target = target[1:]

        req_headers: dict[str, str] = {}
        content_length = 0
        for line in lines[1:]:
            if not line or ":" not in line:
                continue
            name, value = line.split(":", 1)
            k = name.strip()
            v = value.strip()
            if k.lower() in {"host", "proxy-connection", "connection"}:
                continue
            if k.lower() == "content-length":
                try:
                    content_length = max(0, int(v))
                except ValueError:
                    content_length = 0
            req_headers[k] = v

        body = b""
        if content_length > 0:
            body = await asyncio.wait_for(reader.readexactly(content_length), timeout=10.0)

        injected_headers, events = self._broker.inject_outbound_headers(target, req_headers)
        self._audit.extend(events)

        try:
            async with httpx.AsyncClient(
                follow_redirects=False,
                trust_env=False,
                transport=self._transport,
                timeout=15.0,
            ) as client:
                resp = await client.request(
                    method,
                    target,
                    headers=injected_headers,
                    content=body,
                )
            resp_body = resp.content
            content_type = resp.headers.get("content-type", "")
            if "text" in content_type or "json" in content_type or not content_type:
                scrubbed = self._broker.scrub_text(resp_body.decode("utf-8", errors="replace"))
                resp_body = scrubbed.encode("utf-8")
            status_line = f"HTTP/1.1 {resp.status_code} {resp.reason_phrase or 'OK'}\r\n"
            header_lines = [
                f"Content-Length: {len(resp_body)}\r\n",
                "Connection: close\r\n",
            ]
            if content_type:
                header_lines.append(f"Content-Type: {content_type}\r\n")
            writer.write((status_line + "".join(header_lines) + "\r\n").encode("latin-1") + resp_body)
            await writer.drain()
        except Exception as exc:
            err_msg = self._broker.scrub_text(str(exc)).encode("utf-8")
            writer.write(
                (
                    "HTTP/1.1 502 Bad Gateway\r\n"
                    f"Content-Length: {len(err_msg)}\r\n"
                    "Connection: close\r\n\r\n"
                ).encode("latin-1")
                + err_msg
            )
            await writer.drain()
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


def build_rules_from_config(
    config: Any,
    env: Mapping[str, str],
) -> list[CredentialRule]:
    """Derive credential masking rules from configured allowlists and process env."""
    if not getattr(config, "enable_network_credential_masking", False):
        return []
    net_policy = getattr(config, "application_network_policy", None)
    allowed_hosts = tuple(getattr(net_policy, "allowed_domains", ()) or ())
    if not allowed_hosts:
        return []
    candidate_env_vars = (
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "NPM_TOKEN",
    )
    rules: list[CredentialRule] = []
    for var_name in candidate_env_vars:
        secret_value = str(env.get(var_name) or "")
        if secret_value:
            rules.append(
                CredentialRule(
                    env_var=var_name,
                    secret_value=secret_value,
                    allowed_hosts=allowed_hosts,
                )
            )
    return rules


def prepare_masked_process_env(
    env: Mapping[str, str],
    *,
    broker: CredentialBroker,
    proxy_url: str = "",
) -> dict[str, str]:
    """Return a child process environment with credentials replaced by dummy placeholders."""
    masked = broker.mask_environment(env)
    if proxy_url:
        masked["HTTP_PROXY"] = proxy_url
        masked["HTTPS_PROXY"] = proxy_url
        masked["http_proxy"] = proxy_url
        masked["https_proxy"] = proxy_url
    return masked
