from __future__ import annotations
import asyncio
from pathlib import Path
import re
from typing import Any, Literal
from fastapi import HTTPException
from pydantic import BaseModel, Field
from backend.runtime_env import sanitized_git_env
from backend.subprocesses import communicate, spawn_exec
from backend.services.github_service import (
    GitHubCommandError, github_cli_command, github_connection_status, github_repository_context,
)
from backend.services.git_settings_service import get_git_preferences


_STASH_REF_PATTERN = re.compile(r"^stash@\{\d+\}$")


def validate_stash_ref(ref: str) -> str:
    candidate = ref.strip()
    if not _STASH_REF_PATTERN.match(candidate):
        raise HTTPException(status_code=422, detail="无效的贮藏引用。")
    return candidate


def parse_stash_list_output(output: str) -> list[dict[str, str]]:
    return [
        {
            "ref": line.split("\t", 1)[0],
            "summary": line.split("\t", 1)[1] if "\t" in line else "",
        }
        for line in output.splitlines()
        if line.strip()
    ]


_BLAME_HEADER_RE = re.compile(r"^([0-9a-f]{40})\s+\d+\s+(\d+)(?:\s+\d+)?$")


def parse_git_blame_porcelain(output: str) -> list[dict[str, Any]]:
    """Parse `git blame --line-porcelain` output into per-line blame metadata."""
    if not output:
        return []
    commits: dict[str, dict[str, Any]] = {}
    entries: list[dict[str, Any]] = []
    current_sha = ""
    current_line = 0

    def _flush_current() -> None:
        nonlocal current_sha, current_line
        if not current_sha or current_line <= 0:
            return
        meta = commits.get(current_sha, {})
        uncommitted = current_sha == ("0" * 40)
        entries.append({
            "line": current_line,
            "sha": current_sha,
            "short_sha": current_sha[:7],
            "author": str(meta.get("author") or ("Not Committed Yet" if uncommitted else "")),
            "author_time": int(meta.get("author_time") or 0),
            "summary": str(meta.get("summary") or ("Not Committed Yet" if uncommitted else "")),
            "uncommitted": uncommitted,
        })
        current_sha = ""
        current_line = 0

    for raw_line in output.splitlines():
        if raw_line.startswith("\t"):
            _flush_current()
            continue
        match = _BLAME_HEADER_RE.match(raw_line)
        if match:
            if current_sha and current_line > 0:
                _flush_current()
            current_sha = match.group(1)
            current_line = int(match.group(2))
            commits.setdefault(current_sha, {})
            continue
        if not current_sha:
            continue
        meta = commits[current_sha]
        if raw_line.startswith("author "):
            meta["author"] = raw_line[len("author "):].strip()
        elif raw_line.startswith("author-time "):
            try:
                meta["author_time"] = int(raw_line[len("author-time "):].strip())
            except ValueError:
                meta["author_time"] = 0
        elif raw_line.startswith("summary "):
            meta["summary"] = raw_line[len("summary "):].strip()

    _flush_current()
    return entries


async def workspace_git_blame(root: Path, file_path: str) -> dict[str, Any]:
    """Return line-by-line Git blame metadata, or available=False if not tracked."""
    _, repo_status, _ = await run_delivery_command(
        root, ["git", "rev-parse", "--show-toplevel"], allow_failure=True
    )
    if repo_status != 0:
        return {"available": False, "lines": []}
    output, blame_status, _ = await run_delivery_command(
        root,
        ["git", "blame", "--line-porcelain", "--", file_path],
        allow_failure=True,
    )
    if blame_status != 0:
        return {"available": False, "lines": []}
    return {"available": True, "lines": parse_git_blame_porcelain(output)}


class GitDeliveryRequest(BaseModel):
    action: Literal[
        "commit",
        "push",
        "draft_pr",
        "create_pr",
        "branch",
        "init",
        "stash_push",
        "stash_pop",
        "stash_apply",
        "stash_drop",
    ]
    message: str = Field(default="", max_length=20000)
    remote: str = ""
    branch: str = ""
    base: str = ""
    title: str = Field(default="", max_length=200)
    body: str = Field(default="", max_length=50000)
    expected_branch: str = ""
    expected_registration_id: str = ""
    force_with_lease: bool = False
    amend: bool = False
    stash_ref: str = ""
    include_untracked: bool = False


async def run_delivery_command(
    root: Path,
    command: list[str],
    *,
    input_data: bytes | None = None,
    allow_failure=False,
):
    try:
        process = await spawn_exec(
            *command,
            cwd=root,
            env={
                **sanitized_git_env(root),
                "GIT_TERMINAL_PROMPT": "0",
                "GH_PROMPT_DISABLED": "1",
            },
            stdin=asyncio.subprocess.PIPE if input_data is not None else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=f"未找到 {command[0]}，请安装后重试。") from exc
    stdout, stderr = await communicate(process, input_data=input_data, timeout=120)
    output = stdout.decode("utf-8", errors="replace").strip()
    error = stderr.decode("utf-8", errors="replace").strip()
    if process.returncode and not allow_failure:
        raise HTTPException(status_code=409, detail=error or output or "Git 操作失败")
    return output, process.returncode, error


async def git_delivery_status(root: Path, *, include_github: bool = True):
    repo, status, error = await run_delivery_command(
        root, ["git", "rev-parse", "--show-toplevel"], allow_failure=True
    )
    if status:
        return {"is_git_repo": False, "error": error, "preferences": get_git_preferences().model_dump()}
    branch, remotes, upstream, log, stashes = await asyncio.gather(
        run_delivery_command(root, ["git", "branch", "--show-current"]),
        run_delivery_command(root, ["git", "remote"]),
        run_delivery_command(
            root,
            ["git", "rev-parse", "--abbrev-ref", "@{upstream}"],
            allow_failure=True,
        ),
        run_delivery_command(
            root, ["git", "log", "-8", "--format=%h%x09%s"], allow_failure=True
        ),
        run_delivery_command(
            root, ["git", "stash", "list", "--format=%gd%x09%gs"], allow_failure=True
        ),
    )
    result = {
        "is_git_repo": True,
        "repo_root": repo,
        "branch": branch[0],
        "remotes": remotes[0].splitlines(),
        "upstream": upstream[0] if upstream[1] == 0 else "",
        "commits": [
            {"hash": line.split("\t", 1)[0], "subject": line.split("\t", 1)[1]}
            for line in log[0].splitlines()
        ],
        "stashes": parse_stash_list_output(stashes[0]) if stashes[1] == 0 else [],
        "detached": not branch[0],
        "preferences": get_git_preferences().model_dump(),
    }
    if include_github:
        repository = await github_repository_context(root)
        connection = {"available": bool(github_cli_command()), "authenticated": False,
            "message": "当前仓库未关联 GitHub。"}
        if repository["eligible"]:
            try:
                connection = await github_connection_status()
            except (GitHubCommandError, OSError, asyncio.TimeoutError):
                connection = {"available": bool(github_cli_command()), "authenticated": None,
                    "message": "暂时无法确认 GitHub 连接，请刷新连接设置。"}
        result["github"] = {**repository, **connection}
    return result


async def git_delivery_action(root: Path, request: GitDeliveryRequest):
    if request.action == "init":
        output, _, _ = await run_delivery_command(root, ["git", "init", "-b", "main"])
        return {"message": output}
    status = await git_delivery_status(root, include_github=False)
    if not status["is_git_repo"]:
        raise HTTPException(status_code=409, detail="当前文件夹没有 Git 仓库。")
    if request.expected_branch != status["branch"]:
        raise HTTPException(
            status_code=409, detail="当前分支已经变化，请刷新后再操作。"
        )
    if request.action == "branch":
        await run_delivery_command(
            root, ["git", "check-ref-format", "--branch", request.branch]
        )
        output, _, _ = await run_delivery_command(
            root, ["git", "switch", "-c", request.branch]
        )
    elif request.action == "commit":
        if request.amend:
            if request.message.strip():
                output, _, _ = await run_delivery_command(
                    root,
                    ["git", "commit", "--amend", "--file=-"],
                    input_data=request.message.encode("utf-8"),
                )
            else:
                output, _, _ = await run_delivery_command(
                    root,
                    ["git", "commit", "--amend", "--no-edit"],
                )
        else:
            if not request.message.strip():
                raise HTTPException(status_code=422, detail="请填写提交说明。")
            output, _, _ = await run_delivery_command(
                root,
                ["git", "commit", "--file=-"],
                input_data=request.message.encode("utf-8"),
            )
    elif request.action == "stash_push":
        msg = request.message.strip()
        output, _, _ = await run_delivery_command(
            root,
            [
                "git",
                "stash",
                "push",
                *(["-u"] if request.include_untracked else []),
                *(["-m", msg] if msg else []),
            ],
        )
    elif request.action == "stash_apply":
        ref = validate_stash_ref(request.stash_ref)
        output, _, _ = await run_delivery_command(root, ["git", "stash", "apply", ref])
    elif request.action == "stash_pop":
        ref = validate_stash_ref(request.stash_ref)
        output, _, _ = await run_delivery_command(root, ["git", "stash", "pop", ref])
    elif request.action == "stash_drop":
        ref = validate_stash_ref(request.stash_ref)
        output, _, _ = await run_delivery_command(root, ["git", "stash", "drop", ref])
    elif request.action == "push":
        if not status["branch"] or request.remote not in status["remotes"]:
            raise HTTPException(
                status_code=422, detail="请选择当前仓库的远端，并切换到一个分支。"
            )
        output, _, _ = await run_delivery_command(
            root, ["git", "push", *(["--force-with-lease"] if request.force_with_lease else []),
                   "--set-upstream", "--", request.remote, "HEAD"]
        )
    else:
        repository = await github_repository_context(root)
        if not repository["eligible"]:
            raise HTTPException(status_code=409, detail="当前仓库未关联 GitHub，暂不能创建 PR。")
        command = github_cli_command()
        if command is None:
            raise HTTPException(status_code=503, detail="GitHub 连接组件尚未就绪，请查看连接设置。")
        try:
            connection = await github_connection_status()
        except (GitHubCommandError, OSError, asyncio.TimeoutError) as exc:
            raise HTTPException(status_code=502, detail="暂时无法确认 GitHub 连接，请重试。") from exc
        if not connection["authenticated"]:
            raise HTTPException(status_code=401, detail="GitHub 尚未连接，请先在设置中连接账号。")
        if (
            not request.title.strip()
            or not request.base.strip()
            or not status["branch"]
        ):
            raise HTTPException(
                status_code=422, detail="请填写 PR 标题、目标分支，并切换到一个分支。"
            )
        output, _, _ = await run_delivery_command(
            root,
            [
                command,
                "pr",
                "create",
                *(["--draft"] if request.action == "draft_pr" else []),
                "--head",
                status["branch"],
                "--base",
                request.base,
                "--title",
                request.title,
                "--body-file",
                "-",
            ],
            input_data=request.body.encode("utf-8"),
        )
    return {"message": output, "url": output if request.action in {"draft_pr", "create_pr"} else ""}
