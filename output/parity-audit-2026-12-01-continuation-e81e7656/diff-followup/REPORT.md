# Diff 定向深化复验与空白过滤修复

2026-12-01，分支 `codex/continue-page-chain-audit-20261201`，产品修复基于 `1cfae852d62c4550b3327968c0e988daf7c0740a`。原 `page-smoke/REPORT.md`、截图及其 profile 均未改动。

## 结果

1. “正在加载 Git 更改...”不是本次复现出的长期卡死。新隔离 Electron 实例在无聊天、真实后端连接的条件下，非 Git 目录、无默认基准分支、干净 Git 工作区都在 10 秒内稳定显示对应状态。
2. “隐藏空白字符”控件已经存在，旧编辑器清单第35项“没有开关”是误报，已纠正本批 `editor-review.md`。
3. 实际点击该开关发现并修复一个后端 500：纯空白改动全部被 Git 过滤后，`git diff --raw --numstat -z --patch --ignore-all-space` 返回单个 NUL (`00`)。`_parse_diff_output` 把它当成 numstat 行解包而抛出 ValueError。
4. `backend/diff/git_integration.py` 只把精确空串或精确单个 NUL 识别为空结果。其他 metadata 仍按原协议严格解析，未跳过错误记录或改变有效补丁。

## 调用链

`DiffPanel` → `activeFileWorkspaceChangesRequest` → `draftChangesReviewRequest` 为未创建聊天的本地工作区生成 owner → `FileWorkspaceChanges` 在真实连接后调用 `readFileWorkspaceBranches` / `readFileWorkspaceChanges` → GET `/api/workspace/git/branches` 和 `/api/workspace/git/diff` → `file_review_diff` → Git reader → `_parse_diff_output`。

`ChangesToolbarActions.tsx` 的“隐藏空白字符”checkbox → `useDiffViewPreference("hideWhitespace")` → `DiffPanel` 的 comparison key 与 API `hide_whitespace` 参数。会话模式的 WebSocket reader 也共享该 Git parser。

原页面采样的临时工作目录位于 MiniCode Git checkout 内，不能仅凭它没有自己的 `.git` 就称其为非 Git 目录。本次非 Git fixture 明确放在系统临时目录、无 Git 上级；三个 Git fixture 则各自 `git init` 并创建自有初始提交。没有模型请求、用户仓库 Git 写入或旧 profile 复用。

## 实际 Electron 证据

保留三次运行证据，避免把脚本失误混入产品结论：

- 本目录初次 `result.json`：非 Git 状态 482 ms 通过；切换工作区会创建新 draft 并关闭侧栏，脚本未重开 Diff，导致后续 locator 超时。这是测试导航前提遗漏，未改产品行为。
- `verified/`：新的 profile，使用原生 Ctrl+Shift+G 打开 Diff、真实菜单点击。非 Git 484 ms，干净 Git 78 ms；纯空白编辑显示 +1/-1，点击隐藏后真实接口 500。`verified/desktop.log` 保留完整 traceback，`04-whitespace-hidden-failure.png` 显示 Internal Server Error。目录名不表示所有步骤通过，具体以 result 为准。
- `after-fix/`：第三个全新 profile，使用同一整合前端 build 和包含最小 parser 修复的真实 Python 后端；5 项检查全部通过，6 张截图，10 个 Git HTTP 请求/响应。

修复后实际结果：

| 操作 | 稳定界面 | 计时 | 接口结果 |
|---|---|---:|---|
| 无聊天打开非 Git 文件夹 Diff | 当前文件夹未启用 Git | 483 ms（含额外300 ms稳定检查） | 200，is_git_repo=false，files=[] |
| 本地 Git 仓库默认此分支 | 没有可用的默认基准分支 | 79 ms | 200，status=expected，reason=default_branch_unavailable |
| 实际菜单选“未提交” | 没有可显示的更改。 | 77 ms | 200，is_git_repo=true，files=[] |
| 写自有文件纯空白改动并刷新 | example.txt +1/-1、真实补丁 | 稳定条件等待≤10秒 | 200，hide_whitespace=false，1 file |
| 实际点击“隐藏空白字符” | 没有可显示的更改。 | 77 ms | 200，hide_whitespace=true，files=[]，diff="" |

以上计时除第一项外从等待该稳定条件开始计，非端到端性能基准。每次稳定后额外观察300 ms，未返回加载状态。修复后零 pageerror、零 console error、零 HTTP ≥400；保留一个启动时 agent-config 的 ERR_ABORTED 和一个已有字体 preload credentials 警告。截图证明本次输入与状态链，不声称全面像素一致。

## 回归

`tests/test_git_diff_integration.py` 新增15个有效案例：真实 Git 的 unstaged/staged/uncommitted、binary开关、summary开关下纯空白改动显示/隐藏；普通内容修改与重命名在过滤后保留；畸形 metadata 继续抛错。修复前6个 full-patch 纯空白案例失败，见 `parser-before.log`。

对 Git integration、file workspace review、diff review integrity、真实 local executor WebSocket review/source/patch 共6个文件执行测试，**125 passed / 22 skipped / 0 failed**。22项是未配置 owned `MINICODE_SOURCE_EXECUTOR` 的 Source executor variants；本地 variants 已运行。见 `parser-after.log`、`test-summary.json`。`git diff --check` 通过。

## 清理

三次 Electron 均正常关闭，自启后代进程分别为7、7、7个，复查无残留，无需强制终止。三个本次新建 profile/config/Git fixture 根目录和三个系统临时非 Git 根目录已删除。仅保留截图、响应、日志、脚本和清理清单。详见每次 `cleanup.json` 与 `final-cleanup.json`。原 page-smoke profile 和所有历史证据保留。
