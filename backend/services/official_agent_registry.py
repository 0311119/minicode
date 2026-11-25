"""ACP's published catalog and isolated, pinned installations (T3 registry contract)."""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import signal
import stat
import tarfile
import time
from urllib.parse import urlsplit
import uuid
import zipfile

from backend.application_network import application_http_client
from backend.atomic_io import atomic_write_text, run_blocking_io
from backend.services.official_agents_service import OfficialAgentError

REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json"
MAX_CATALOG = 1024 * 1024
MAX_ARCHIVE = 1024 * 1024 * 1024
MAX_EXPANDED = 2 * MAX_ARCHIVE
_VERSION = r"v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?"
_NPM = re.compile(r"(@[a-z0-9._-]+/[a-z0-9._-]+|[a-z0-9._-]+)@(" + _VERSION + r")")
_UV = re.compile(r"([A-Za-z0-9][A-Za-z0-9._-]*)(?:==|@)(" + _VERSION + r")")
BUILTIN_PROVIDER_BY_REGISTRY_ID: dict[str, str] = {
    "codex-acp": "codex",
    "claude-acp": "claude",
    "cursor": "cursor",
    "antigravity-acp": "antigravity",
    "grok-build": "grok",
    "kiro": "kiro",
    "opencode": "opencode",
    "opencode-v2": "opencode",
    "pi-acp": "pi",
    "muse-code": "muse",
    "qoder": "qoder",
    "codebuddy-code": "codebuddy",
    "kimi-code": "kimi",
    "kimi": "kimi",
    "qwen-code": "qwen",
    "minimax-code": "minimax",
    "glm-acp-agent": "glm",
    "gemini": "gemini",
    "github-copilot-cli": "copilot",
    "cline": "cline",
    "kilo": "kilo",
    "goose": "goose",
    "mistral-vibe": "mistral",
    "factory-droid": "droid",
    "auggie": "auggie",
    "amp-acp": "amp",
    "junie": "junie",
    "devin": "devin",
}
LOCAL_BINARY_CANDIDATES: dict[str, tuple[str, ...]] = {
    "qoder": ("qoder", "qodercli"),
    "codebuddy-code": ("codebuddy", "codebuddy-code"),
    "kimi-code": ("kimi",),
    "kimi": ("kimi",),
    "qwen-code": ("qwen",),
    "minimax-code": ("code-acp",),
    "glm-acp-agent": ("glm-acp-agent",),
    "gemini": ("gemini",),
    "github-copilot-cli": ("copilot",),
    "cline": ("cline",),
    "goose": ("goose",),
    "kilo": ("kilo", "kilocode"),
    "mistral-vibe": ("vibe-acp",),
    "factory-droid": ("droid",),
    "auggie": ("auggie",),
    "amp-acp": ("amp-acp",),
    "devin": ("devin",),
    "bob": ("bob",),
    "cortex-code": ("cortex",),
    "autohand": ("autohand",),
    "vtcode": ("vtcode",),
    "stakpak": ("stakpak",),
    "sigit": ("sigit",),
    "crow-cli": ("crow-cli",),
    "harn": ("harn",),
    "fast-agent": ("fast-agent",),
    "dimcode": ("dimcode", "dim"),
    "dirac": ("dirac",),
}
_BINARY_MAGIC_PREFIXES = (
    b"\xcf\xfa\xed\xfe",
    b"\xfe\xed\xfa\xcf",
    b"\xca\xfe\xba\xbe",
    b"\xbe\xba\xfe\xca",
    b"\x7fELF",
    b"MZ",
    b"#!",
)


def _augmented_path(env: dict[str, str] | str | None = None) -> str:
    if isinstance(env, dict):
        path_key = next((key for key in env if key.lower() == "path"), "PATH")
        current = env.get(path_key, "")
    else:
        current = env if isinstance(env, str) else os.environ.get("PATH", "")
    if os.name == "nt":
        return current
    extra = (
        "/opt/homebrew/bin",
        "/usr/local/bin",
        str(Path.home() / ".local" / "bin"),
        str(Path.home() / ".cargo" / "bin"),
    )
    parts: list[str] = []
    seen: set[str] = set()
    for segment in [*current.split(os.pathsep), *extra]:
        cleaned = segment.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            parts.append(cleaned)
    return os.pathsep.join(parts)


def _looks_like_executable_binary(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            header = handle.read(4)
    except OSError:
        return False
    return any(header.startswith(prefix) for prefix in _BINARY_MAGIC_PREFIXES)


def _https(value):
    if not isinstance(value, str) or len(value) > 4096 or any(c.isspace() for c in value):
        raise ValueError("invalid URL")
    parsed = urlsplit(value)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("invalid URL")
    return value


def _text(value, limit, pattern=None):
    if not isinstance(value, str) or not value or len(value) > limit or any(ord(c) < 32 for c in value):
        raise ValueError("invalid text")
    if pattern and not re.fullmatch(pattern, value):
        raise ValueError("invalid text")
    return value


def _arguments(entry):
    args = entry.get("args", [])
    env = entry.get("env", {})
    if not isinstance(args, list) or len(args) > 64 or not isinstance(env, dict) or len(env) > 64:
        raise ValueError("invalid launch options")
    if any(not isinstance(v, str) or len(v) > 4096 or "\0" in v for v in args):
        raise ValueError("invalid arguments")
    for key, value in env.items():
        _text(key, 128, r"[A-Za-z_][A-Za-z0-9_]*")
        if not isinstance(value, str) or len(value) > 4096 or "\0" in value:
            raise ValueError("invalid environment")
    return {"args": args, "env": env}


def _relative(value):
    value = _text(value, 4096)
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or "\\" in value or ":" in value:
        raise ValueError("unsafe archive path")
    return path


def parse_catalog(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("agents"), list) or len(payload["agents"]) > 2000:
        raise OfficialAgentError("ACP 目录格式无效。", 502)
    agents, seen = [], set()
    for row in payload["agents"]:
        try:
            agent = {"id": _text(row["id"], 128, r"[a-z0-9][a-z0-9._-]*"),
                "name": _text(row["name"], 160), "version": _text(row["version"], 128, r"[A-Za-z0-9][A-Za-z0-9._+-]*"),
                "description": _text(row.get("description") or "—", 1024), "distribution": {}}
            if agent["id"] in seen:
                continue
            for key in ("website", "repository", "icon"):
                if row.get(key): agent[key] = _https(row[key])
            dist = row["distribution"]
            for kind in ("binary", "npx", "uvx"):
                if kind not in dist: continue
                if kind == "binary":
                    binaries = {}
                    for target, entry in dist[kind].items():
                        binaries[_text(target, 100, r"[a-z0-9_-]+")] = {
                            "archive": _https(entry["archive"]), "cmd": str(_relative(entry["cmd"].replace("\\", "/"))),
                            **_arguments(entry),
                            **({"sha256": _text(entry["sha256"], 64, r"[a-fA-F0-9]{64}").lower()} if entry.get("sha256") else {})}
                    agent["distribution"][kind] = binaries
                else:
                    entry = dist[kind]
                    spec = _text(entry["package"], 512)
                    if not (_NPM if kind == "npx" else _UV).fullmatch(spec):
                        continue
                    agent["distribution"][kind] = {"package": spec, **_arguments(entry)}
            agents.append(agent)
            seen.add(agent["id"])
        except (TypeError, ValueError, KeyError, AttributeError):
            # A malformed third-party entry must not hide other catalog agents.
            continue
    return agents


def current_platform():
    system = {"Darwin": "darwin", "Linux": "linux", "Windows": "windows"}.get(platform.system())
    arch = {"arm64": "aarch64", "aarch64": "aarch64", "x86_64": "x86_64", "AMD64": "x86_64"}.get(platform.machine())
    return f"{system}-{arch}" if system and arch else "unsupported"


def extract_archive(archive: Path, destination: Path):
    """Extract only bounded regular files/directories; never follow archive links."""
    total, count = 0, 0
    def target(name, size):
        nonlocal total, count
        total += size
        count += 1
        if total > MAX_EXPANDED or count > 100000:
            raise ValueError("archive exceeds extraction limits")
        return destination.joinpath(*_relative(name).parts)
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            for entry in source.infolist():
                mode = entry.external_attr >> 16
                if stat.S_ISLNK(mode) or stat.S_IFMT(mode) not in {0, stat.S_IFREG, stat.S_IFDIR}:
                    raise ValueError("archive contains unsupported files")
                path = target(entry.filename, entry.file_size)
                if entry.is_dir(): path.mkdir(parents=True, exist_ok=True)
                else:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with source.open(entry) as stream, path.open("xb") as output:
                        shutil.copyfileobj(stream, output, 1024 * 1024)
                    path.chmod(0o755 if mode & 0o111 else 0o644)
    else:
        with tarfile.open(archive, "r:*") as source:
            for entry in source:
                if not entry.isdir() and not entry.isfile():
                    raise ValueError("archive contains unsupported files")
                path = target(entry.name, entry.size)
                if entry.isdir(): path.mkdir(parents=True, exist_ok=True)
                else:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with source.extractfile(entry) as stream, path.open("xb") as output:
                        shutil.copyfileobj(stream, output, 1024 * 1024)
                    path.chmod(0o755 if entry.mode & 0o111 else 0o644)


class OfficialAgentRegistry:
    def __init__(self, state_dir: Path, *, http_factory=None, target_platform=None, which=None):
        self.root = Path(state_dir) / "official-agent-registry"
        self.http_factory = http_factory or application_http_client
        self.platform = target_platform or current_platform()
        self._custom_which = which is not None
        self.which = which or shutil.which
        self._cache = None
        self._cached_at = 0.0
        self._catalog_lock = asyncio.Lock()
        self._install_locks = {}
        self._size_cache: dict[tuple[str, int], int] = {}
        self._tasks = set()
        self._closed = False

    def _which(self, command: str) -> str | None:
        if self._custom_which or self.which is not shutil.which:
            return self.which(command)
        return shutil.which(command) or shutil.which(command, path=_augmented_path(os.environ))

    async def _download(self, url, destination, limit):
        size = 0
        digest = hashlib.sha256()
        async with self.http_factory(url, timeout=60, follow_redirects=True, headers={"User-Agent": "MiniCode/0.1"}) as client:
            async with client.stream("GET", url) as response:
                response.raise_for_status()
                _https(str(response.url))
                with destination.open("xb") as output:
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > limit:
                            raise OfficialAgentError("ACP 下载内容超过大小限制。", 502)
                        output.write(chunk)
                        digest.update(chunk)
        return digest.hexdigest()

    async def catalog(self, *, refresh=False):
        async with self._catalog_lock:
            if not refresh and self._cache is not None and time.monotonic() - self._cached_at < 300:
                return self._cache
            self.root.mkdir(parents=True, exist_ok=True)
            path = self.root / ("catalog-" + uuid.uuid4().hex + ".json")
            try:
                async with asyncio.timeout(30):
                    await self._download(REGISTRY_URL, path, MAX_CATALOG)
                agents = parse_catalog(json.loads(path.read_bytes()))
                self._cache, self._cached_at = agents, time.monotonic()
                return agents
            except OfficialAgentError:
                raise
            except Exception as exc:
                raise OfficialAgentError("无法获取 ACP 官方目录，请检查网络后重试。", 502) from exc
            finally:
                path.unlink(missing_ok=True)

    def distribution(self, agent):
        dist = agent["distribution"]
        binary = dist.get("binary", {}).get(self.platform)
        if binary is None and self.platform == "windows-aarch64":
            binary = dist.get("binary", {}).get("windows-x86_64")
        if binary:
            return "binary", binary, None
        for kind, manager in (("npx", "npm"), ("uvx", "uv")):
            if kind in dist and self._which(manager):
                return kind, dist[kind], None
        if "npx" in dist or "uvx" in dist:
            reason = "需要安装 " + " / ".join(name for kind, name in (("npx", "npm"), ("uvx", "uv")) if kind in dist) + "。"
        else:
            reason = "此智能体没有适用于当前平台的分发包。"
        return None, None, reason

    def _distribution_args(self, agent: dict) -> list[str]:
        dist = agent.get("distribution") or {}
        binary = (dist.get("binary") or {}).get(self.platform)
        if binary is None and self.platform == "windows-aarch64":
            binary = (dist.get("binary") or {}).get("windows-x86_64")
        if isinstance(binary, dict):
            return list(binary.get("args") or [])
        for kind in ("npx", "uvx"):
            entry = dist.get(kind)
            if isinstance(entry, dict):
                return list(entry.get("args") or [])
        return []

    def detect_local(self, agent: dict) -> dict | None:
        if agent["id"] in BUILTIN_PROVIDER_BY_REGISTRY_ID:
            return None
        for candidate in LOCAL_BINARY_CANDIDATES.get(agent["id"], ()):
            found = self._which(candidate)
            if not found:
                continue
            resolved = Path(found).expanduser()
            if not resolved.is_absolute():
                resolved = resolved.resolve()
            return {"binary": str(resolved), "args": self._distribution_args(agent)}
        return None

    async def search(self, query=""):
        query = query.strip().casefold()[:200]
        result = []
        for agent in await self.catalog():
            if query and query not in " ".join(agent[k] for k in ("id", "name", "description")).casefold(): continue
            kind, _, reason = self.distribution(agent)
            local = self.detect_local(agent)
            builtin_provider = BUILTIN_PROVIDER_BY_REGISTRY_ID.get(agent["id"])
            result.append({key: agent[key] for key in ("id", "name", "version", "description")} | {
                "installation_url": agent.get("website") or agent.get("repository") or "https://agentclientprotocol.com/",
                "available": kind is not None, "distribution": kind,
                "local_available": local is not None,
                **({"local_binary": local["binary"]} if local is not None else {}),
                **({"icon": agent["icon"]} if agent.get("icon") else {}),
                **({"builtin_provider": builtin_provider} if builtin_provider else {}),
                **({"unavailable_reason": reason} if reason else {})})
        return {"agents": result, "platform": self.platform}

    async def _run(self, command, args, env, cwd, *, capture=False):
        process = await asyncio.create_subprocess_exec(command, *args, env=env, cwd=str(cwd),
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, start_new_session=os.name != "nt")
        output = bytearray()
        try:
            while chunk := await process.stdout.read(65536):
                if capture:
                    if len(output) + len(chunk) > MAX_CATALOG:
                        raise OfficialAgentError("包管理器返回了过多数据。", 502)
                    output.extend(chunk)
            if await process.wait():
                raise OfficialAgentError("ACP 安装失败，请检查包管理器和网络后重试。", 502)
            return output.decode("utf-8", errors="replace")
        finally:
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    process.terminate() if os.name == "nt" else os.killpg(process.pid, signal.SIGTERM)
                try:
                    await asyncio.wait_for(process.wait(), 3)
                except TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        process.kill() if os.name == "nt" else os.killpg(process.pid, signal.SIGKILL)
                    await process.wait()
            if os.name != "nt":
                with contextlib.suppress(ProcessLookupError): os.killpg(process.pid, signal.SIGTERM)

    async def _package(self, agent, kind, entry, directory):
        from backend.services.official_agents_service import _apply_official_agent_proxy_env
        env = {key: value for key, value in os.environ.items() if key.lower() not in {"npm_config_prefix", "prefix", "uv_tool_dir", "uv_tool_bin_dir"}}
        _apply_official_agent_proxy_env(env)
        path_key = next((key for key in env if key.lower() == "path"), "PATH")
        env[path_key] = _augmented_path(env)
        root = directory / ("npm" if kind == "npx" else "python")
        root.mkdir()
        manager = self._which("npm" if kind == "npx" else "uv")
        if manager and os.name != "nt":
            manager_dir = str(Path(manager).expanduser().parent)
            if manager_dir and manager_dir not in env[path_key].split(os.pathsep):
                env[path_key] = manager_dir + os.pathsep + env[path_key]
        identity = (_NPM if kind == "npx" else _UV).fullmatch(entry["package"])
        name, version = identity.groups()
        if kind == "npx":
            env["npm_config_prefix"] = str(root)
            await self._run(manager, ["install", "--global", "--no-audit", "--no-fund", entry["package"]], env, directory)
            module_root = root / ("node_modules" if os.name == "nt" else "lib/node_modules")
            manifest_path = module_root.joinpath(*name.split("/")) / "package.json"
            if manifest_path.stat().st_size > MAX_CATALOG: raise ValueError("manifest exceeds limit")
            manifest = json.loads(manifest_path.read_text())
            if manifest.get("name") != name or manifest.get("version") != version.removeprefix("v"):
                raise ValueError("installed package identity mismatch")
            bins = manifest.get("bin", {})
            base = name.rsplit("/", 1)[-1]
            if isinstance(bins, str): bins = {base: bins}
            if not isinstance(bins, dict) or not bins: raise ValueError("missing executable")
            selected = next(iter(sorted(bins))) if len(bins) == 1 or len(set(bins.values())) == 1 else next((key for key in (base, agent["id"]) if key in bins), None)
            if not selected: raise ValueError("ambiguous executable")
            _text(selected, 160, r"[A-Za-z0-9_.-]+")
            executable = (root if os.name == "nt" else root / "bin") / (selected + (".cmd" if os.name == "nt" else ""))
        else:
            env.update({"UV_TOOL_DIR": str(root), "UV_TOOL_BIN_DIR": str(root / "bin")})
            await self._run(manager, ["tool", "install", "--force", f"{name}=={version}"], env, directory)
            async with asyncio.timeout(30):
                installed = await self._run(manager, ["tool", "list"], env, directory, capture=True)
            normalize = lambda value: re.sub(r"[._-]+", "-", value.lower())
            if not any((m := re.match(r"^(\S+) v(\S+)", line)) and normalize(m[1]) == normalize(name) and m[2] == version for line in installed.splitlines()):
                raise ValueError("installed package identity mismatch")
            candidates = [p for p in (root / "bin").iterdir() if p.is_file() and os.access(p, os.X_OK)]
            preferred = [p for p in candidates if p.stem in {agent["id"], name, normalize(name)}]
            executable = preferred[0] if len(preferred) == 1 else (candidates[0] if len(candidates) == 1 else None)
            if executable is None: raise ValueError("ambiguous executable")
        if not executable.is_file() or not executable.resolve().is_relative_to(directory.resolve()):
            raise ValueError("executable outside managed installation")
        return executable

    async def install_package(self, agent_id: str, *, on_progress=None) -> dict:
        if self._closed: raise OfficialAgentError("ACP 安装服务已关闭。", 503)
        task = asyncio.current_task()
        self._tasks.add(task)
        try:
            async with self._install_locks.setdefault(agent_id, asyncio.Lock()), asyncio.timeout(1200):
                if on_progress:
                    on_progress("正在读取 ACP 安装信息…")
                agent = next((a for a in await self.catalog(refresh=True) if a["id"] == agent_id), None)
                if agent is None: raise OfficialAgentError("ACP 目录中找不到该智能体。", 404)
                kind, entry, reason = self.distribution(agent)
                if kind is None: raise OfficialAgentError(reason, 409)
                install_id = uuid.uuid4().hex
                directory = self.root / "installs" / install_id
                directory.mkdir(parents=True)
                receipt_path = self.root / "receipts" / (install_id + ".json")
                try:
                    if kind == "binary":
                        if on_progress:
                            on_progress(f"正在下载 {agent['name']} {agent['version']}…")
                        archive = directory / "download"
                        checksum = await self._download(entry["archive"], archive, MAX_ARCHIVE)
                        if entry.get("sha256") and checksum != entry["sha256"]: raise OfficialAgentError("ACP 分发包 SHA-256 校验失败，未安装。", 502)
                        extracted = directory / "binary"
                        extracted.mkdir()
                        cmd_path = _relative(entry["cmd"])
                        is_archive = zipfile.is_zipfile(archive)
                        if not is_archive:
                            try:
                                is_archive = tarfile.is_tarfile(archive)
                            except OSError:
                                is_archive = False
                        if not is_archive and len(cmd_path.parts) == 1 and _looks_like_executable_binary(archive):
                            executable = extracted / cmd_path.parts[0]
                            archive.replace(executable)
                        else:
                            await run_blocking_io(extract_archive, archive, extracted)
                            archive.unlink()
                            executable = extracted.joinpath(*cmd_path.parts)
                        if not executable.is_file(): raise ValueError("missing executable")
                        executable.chmod(executable.stat().st_mode | stat.S_IXUSR)
                    else:
                        if on_progress:
                            on_progress(f"正在安装 {agent['name']} {agent['version']}…")
                        executable = await self._package(agent, kind, entry, directory)
                    receipt = {"id": install_id, "agent_id": agent["id"], "version": agent["version"],
                        "distribution": kind, "command": str(executable), "args": entry["args"], "env": entry["env"],
                        "source": entry.get("archive") or entry.get("package"), "sha256": entry.get("sha256"),
                        **({"computed_sha256": checksum} if kind == "binary" else {})}
                    receipt_path.parent.mkdir(parents=True, exist_ok=True)
                    atomic_write_text(receipt_path, json.dumps(receipt, ensure_ascii=False) + "\n")
                    return {
                        "install_id": install_id,
                        "agent_id": agent["id"],
                        "name": agent["name"],
                        "version": agent["version"],
                        "command": str(executable),
                        "args": entry["args"],
                        "env": entry["env"],
                    }
                except BaseException:
                    receipt_path.unlink(missing_ok=True)
                    await run_blocking_io(shutil.rmtree, directory, ignore_errors=True)
                    raise
        except OfficialAgentError:
            raise
        except TimeoutError as exc:
            raise OfficialAgentError("ACP 安装超时，请重试。", 504) from exc
        except Exception as exc:
            raise OfficialAgentError("ACP 安装失败；未添加连接。请检查分发包或包管理器。", 502) from exc
        finally:
            self._tasks.discard(task)

    async def install(self, agent_id, service):
        installed = await self.install_package(agent_id)
        try:
            return await service.create({
                "provider": "acp",
                "name": installed["name"][:100],
                "binary_path": installed["command"],
                "arguments": installed["args"],
                "registry_install": installed["install_id"],
                "registry_agent_id": installed["agent_id"],
            })
        except BaseException:
            (self.root / "receipts" / (installed["install_id"] + ".json")).unlink(missing_ok=True)
            await run_blocking_io(shutil.rmtree, self.root / "installs" / installed["install_id"], ignore_errors=True)
            raise

    def resolve_installed_binary(self, agent_id: str) -> tuple[str, str] | None:
        receipts_dir = self.root / "receipts"
        if not receipts_dir.is_dir():
            return None
        files = sorted(receipts_dir.glob("*.json"), key=lambda path: path.stat().st_mtime, reverse=True)
        for receipt_path in files:
            install_id = receipt_path.stem
            if not re.fullmatch(r"[a-f0-9]{32}", install_id):
                continue
            try:
                receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
                if receipt.get("agent_id") != agent_id:
                    continue
                command = receipt.get("command")
                if not isinstance(command, str) or not command:
                    continue
                candidate = Path(command)
                if candidate.is_file() and os.access(candidate, os.X_OK) and candidate.resolve().is_relative_to((self.root / "installs" / install_id).resolve()):
                    return install_id, str(candidate)
            except (OSError, ValueError, KeyError, TypeError):
                continue
        return None

    def receipt_launch_args(self, install_id: str, command: str) -> list[str] | None:
        if not re.fullmatch(r"[a-f0-9]{32}", install_id):
            return None
        try:
            receipt = json.loads((self.root / "receipts" / (install_id + ".json")).read_text(encoding="utf-8"))
            if receipt.get("command") != command or not Path(command).resolve().is_relative_to((self.root / "installs" / install_id).resolve()):
                return None
            return list(_arguments(receipt)["args"])
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def managed_install_info(self, install_id: str, command: str | None = None) -> dict | None:
        if not isinstance(install_id, str) or not re.fullmatch(r"[a-f0-9]{32}", install_id):
            return None
        receipt_path = self.root / "receipts" / (install_id + ".json")
        install_dir = self.root / "installs" / install_id
        try:
            mtime_ns = receipt_path.stat().st_mtime_ns
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            recorded_command = receipt.get("command")
            if not isinstance(recorded_command, str) or not recorded_command:
                return None
            if command and recorded_command != command:
                if Path(recorded_command).expanduser().resolve() != Path(command).expanduser().resolve():
                    return None
            candidate = Path(recorded_command)
            if not (candidate.is_file() and os.access(candidate, os.X_OK) and candidate.resolve().is_relative_to(install_dir.resolve())):
                return None
            cache_key = (install_id, mtime_ns)
            size_bytes = self._size_cache.get(cache_key)
            if size_bytes is None:
                from backend.services.antigravity_installer import _directory_size_bytes
                size_bytes = _directory_size_bytes(install_dir)
                for old_key in [k for k in self._size_cache if k[0] == install_id]:
                    self._size_cache.pop(old_key, None)
                self._size_cache[cache_key] = size_bytes
            return {
                "install_id": install_id,
                "agent_id": receipt.get("agent_id"),
                "command": recorded_command,
                "path": recorded_command,
                "size_bytes": size_bytes,
            }
        except (OSError, ValueError, KeyError, TypeError):
            return None

    async def uninstall_package(self, install_id: str) -> bool:
        if not isinstance(install_id, str) or not re.fullmatch(r"[a-f0-9]{32}", install_id):
            return False
        for key in [k for k in self._size_cache if k[0] == install_id]:
            self._size_cache.pop(key, None)
        receipt_path = self.root / "receipts" / (install_id + ".json")
        install_dir = self.root / "installs" / install_id
        existed = receipt_path.exists() or install_dir.exists()
        if install_dir.exists():
            try:
                await run_blocking_io(shutil.rmtree, install_dir)
            except FileNotFoundError:
                pass
        receipt_path.unlink(missing_ok=True)
        return bool(existed)

    async def connect_local(self, agent_id: str, service):
        if self._closed: raise OfficialAgentError("ACP 安装服务已关闭。", 503)
        async with self._install_locks.setdefault(agent_id, asyncio.Lock()):
            agent = next((a for a in await self.catalog() if a["id"] == agent_id), None)
            if agent is None:
                agent = next((a for a in await self.catalog(refresh=True) if a["id"] == agent_id), None)
            if agent is None:
                raise OfficialAgentError("ACP 目录中找不到该智能体。", 404)
            local = self.detect_local(agent)
            if local is None:
                raise OfficialAgentError("未在本机检测到该智能体 CLI，请使用一键安装。", 409)
            return await service.create({
                "provider": "acp",
                "name": agent["name"][:100],
                "binary_path": local["binary"],
                "arguments": local["args"],
                "registry_agent_id": agent["id"],
            })

    def launch_environment(self, install_id, command):
        if not re.fullmatch(r"[a-f0-9]{32}", install_id): raise OfficialAgentError("ACP 安装记录无效。", 500)
        try:
            receipt = json.loads((self.root / "receipts" / (install_id + ".json")).read_text())
            if receipt["command"] != command or not Path(command).resolve().is_relative_to((self.root / "installs" / install_id).resolve()):
                raise ValueError("receipt mismatch")
            return _arguments(receipt)["env"]
        except (OSError, ValueError, KeyError) as exc:
            raise OfficialAgentError("ACP 安装记录无法读取，请重新安装。", 500) from exc

    async def close(self):
        self._closed = True
        tasks = tuple(self._tasks)
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
