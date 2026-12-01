# MiniCode 续审与修复：2026-12-01

承接会话 `01a21144-b5f6-7f20-8d64-e970bdc29f4b`。只读本地会话记录，没有向原会话发消息。遵守根 `AGENTS.md`；目录 `/Volumes/D/MiniCode`，开工集成分支 `desktop-updates`，基线 `e81e7656dd31b7b6743d4e1726c33ece2b733c9a`，任务分支 `codex/continue-page-chain-audit-20261201`。

## 当前审计结论

旧清单 78 个 ID 已逐条复核：33 个后端/Harness 条目见 [backend-review.md](backend-review.md)，44 个编辑器/工作台条目见 [editor-review.md](editor-review.md)，Read Aloud 条目见下文。27 个设置注册入口及原生桥见 [settings-desktop-review.md](settings-desktop-review.md)。这些是源码/调用链的覆盖，不代表所有候选功能已实现，也不代表每个屏幕状态已做 Codex 配对截图。

撤回旧清单“78 条全部已核实、全量盘点完成”的结论。已存在的 MCP 延迟启动、持续连接重试、音色列表、文件监听、模糊搜索缓存、配置作用域及原始配置打开、TS CodeAction/InlayHints providers、Diff 隐藏空白差异开关，均不应重复实现。仅缺 Codex 外部 JSON-RPC 名称、默认关闭的实验特性、平台特有能力和实际可见错误分别记录，不能互相代替。Cursor 未在此提供开源实现；不能将 VS Code 扩展能力或功能设想当作已有 Codex 默认行为。

## 本批实际修复

- [x] [BE-APP-SERVER-FEATURE-BOOLEAN] [P2] App Server 把关闭的开关报告为开启。
  - `experimentalFeature/list` 对非空 `{enabled:false}` 字典取 `bool` 导致所有值为 true。修为读取内部布尔值，保留排序与协议格式。
  - 修复 `cd204030`；`backend/tests/test_app_server_feature_projection.py` 经过真实 JsonRpcSession initialize/initialized/request 路由验证配置及环境覆盖，和 feature flags 测试合计 17 项通过；73 项既有 SDK/配置/托管策略/Hook 测试补充通过。
- [x] [HARNESS-UNWIRED-FEATURE-FLAGS] [P2] 没有实现的 trace export 显示为可切换设置。
  - 原来的两个 guardian 开关已经隐藏；本批仅把遗漏的 `agent_trace_export_v1` 加入已有隐藏列表。保留配置值与 overrides，不擅自删除用户设置。
  - 同批 `cd204030`；原清单“三个都对用户可见”的说法撤回。
- [x] [FE-SCHEDULER-HISTORY-STALE-REQUEST] [P2] 自动化运行历史的旧请求污染新选择。
  - A→B 切换后旧请求会阻塞 B 的读取、写入迟到错误或清除 B 的 loading；A→B→A 还可接纳旧成功结果。
  - `SchedulerTab` 增加请求代数，并在任务/工作区/显示生命周期切换时失效；成功、异常、错误 ACK 和 finally 都检查当前请求。
  - 修复 `ba8654fa`；4 个新增回归修前全部失败、修后通过；自动化相关 4 文件共 59 项通过。详见设置报告；网络回包为受控夹具，不外推真实 Cron 长周期运行。
- [x] [FE-CONFIG-SCOPE-FILENAME] [P2] 用户配置的说明错误显示为 config.toml。
  - `ConfigTab` 以注册 scope.path 的真实 basename 显示文件名，兼容 Windows/POSIX；用户 settings.json、项目 config.toml、自定义管理员文件及无独立文件的管理员层分别显示。
  - 同批 `ba8654fa`；配置、注册文件打开、作用域链共 47 项通过。没有改实际配置路径、文件内容或打开策略。
- [x] [FE-RECONNECT-SUMMARY-GAP] [P3] 重连提示图标与文本间距偏大。
  - 实际 App 测得 8px；参考 `az → BI7J → HBzQ → dqpP` 的 `gap-1.5` 对应 6px。精确修正一处 CSS，外层4px、Wi-Fi16px、Hc2f14px保持已有语义。
  - 修复 `1cfae852`；新生产构建实际测得6px，429→503、刷新、切会话及两份草稿保留通过；126项组件与聚合/恢复回归通过。细节见 [reconnect-audit.md](reconnect-audit.md)。长脚本后续终态错误场景另列，不计作整体通过。
- [x] [BE-DIFF-WHITESPACE-EMPTY-PATCH] [P2] 纯空白改动开启隐藏空白后接口500。
  - 已有开关真实发送 `hide_whitespace=true`；Git在全部变更被过滤的 `--patch -z` 输出中返回单个NUL。解析器误当numstat记录解包，导致ValueError。仅将精确空串/单NUL识别为空差异，畸形metadata仍报错。
  - 修复 `427f3189`；真实Git新增15例，6个full-patch负例修前失败。相关6文件125通过、22个需显式Source executor的变体跳过。真实Electron点击后接口200/files=[]，另验非Git、默认基准不可用、干净仓库、纯空白可见态。详见 [diff-followup/REPORT.md](diff-followup/REPORT.md)。
- [x] [FE-TERMINAL-ERROR-WITHOUT-USAGE] [P2] 零token失败的原始错误被内部类别覆盖。
  - `error` 缓存HTTP429原文，`agent.run.completed`先将消息封存为api_error，随后`done`因无usage无法更新已封存消息。修复精确message的终态补全条件，并在缺少usage时保留旧值。
  - 修复 `7a02af40`；三个前台/后台/新回合负例修前失败。定向194项与独立复审107项通过，覆盖侧聊、旧turn、空重放、成功清错。真实App重试耗尽后单notice展示HTTP429；后端history刷新恢复仍保留原文，无api_error。见 [terminal-metadata-audit.md](terminal-metadata-audit.md)、[terminal-review.md](terminal-review.md) 和 `terminal-metadata-final/receipt.json`。未更改严格原文断言。
- [x] [FE-EDITOR-MULTI-LANGUAGE-HIGHLIGHTING] [P1] 主编辑器与已有语言能力接线补齐（已补齐原 15+ 语言及 TOML/Makefile/Diff/Vue/Svelte 语法高亮）。
  - 统一 basename/扩展识别、状态栏选择器与 Monaco 原生注册，新增 Rust/Go/Java/Kotlin/Swift/C#/Ruby/PHP/Shell/PowerShell/SQL/Dockerfile/XML/GraphQL/INI 等语法；不引入新依赖、自制 tokenizer 或重建缓冲。
  - 修复 `cfd72787`；真实 Monaco model/tokenizer、脏缓冲/undo 和状态栏切换共 231 项通过（已包含新增10项）。独立复审发现并修正 constructor、__proto__ 等合法文件名落入对象原型链的回归。
  - 补修 `080f2099`：新建懒加载 `frontend/src.v2/panels/editorExtraMonarchLanguages.ts` 并在 `editorLanguages.ts` 补齐 `toml`、`makefile`、`diff`、`vue`、`svelte` 的语言配置与 Monarch 词法规则，新增 `Cargo.lock`/`Makefile*`/`GNUmakefile`/`*.mk`/`*.mak`/`*.diff`/`*.patch`/`*.vue`/`*.svelte` 识别并兼容仅 mock `languages: {}` 的测试替身；`BATCH37_EXTRA_LANGUAGES_PASSED`（含真实 `monarchCompile.js` 校验）、`tsc --noEmit`、`check:ui-debt`（`mainJsBytes: 847561`）及 3 个 Vitest 套件 236/236 passed。额外语言独立后端 LSP 仍由 `FE-EDITOR-LSP-MULTI-LANGUAGE-AND-CUSTOM-SERVERS` 单独追踪。
- [x] [FE-EDITOR-LSP-CODE-ACTIONS] [P1] 编辑器内灯泡与 `Cmd+.` Code Actions（补齐 Monaco 特性与后端 LSP `textDocument/codeAction` 链路）。
  - 修复 `c28c682e`：在 `monacoEditorFeatures.ts` 接入 `features/codeAction/register.js` 与 `lightbulb.enabled = "onCode"`（直接复用 Monaco `tsMode` 已注册的 TS/JS provider）；后端 `backend/lsp/client.py` 声明 `codeAction` 能力，`backend/workspace/editor_language.py` 与 `backend/lsp/editor.py` 路由 `textDocument/codeAction`（无 `codeActionProvider` 时安全返回空数组）；`frontend/src.v2/panels/editorLanguageClient.ts` 为 Python/YAML/C/C++ 注册 `registerCodeActionProvider`（映射 markers 诊断并在跨文件编辑前加载工作区模型）。
  - 验证：后端 6 个编辑器/LSP 测试文件 37 passed（4 项平台跳过）+ `codeAction` 协议契约脚本通过；前端 `tsc --noEmit` 通过，`editorLanguageClient.test.ts` + `EditorPanel.test.tsx` 218 passed。未运行真实外部 Pyright/clangd 进程交互点击。
- [x] [BE-APPLY-PATCH-STREAMING-PROGRESS] [P2] `apply_patch` 流式增量解析与实时进度预览。
  - 修复 `8fa967bf`：在 `backend/tools/apply_patch_parser.py` 新增宽容增量解析 `parse_patch_preview`（不放松正式 `parse_patch` 严格校验，丢弃未闭合尾行防抖动）；`backend/tools/streamed_input_preview.py` 与 `backend/tools/base.py` 增加按工具 opt-in 的 `stream_partial_string_preview`（默认关闭，对 `ApplyPatchTool` 开启节流增量解析）；`ApplyPatchTool.streamed_input_preview` 产出 `diff: {plus, minus, files}`，并在 `backend/agent/message.py` `AgentEvent.tool_call` 中清洗透传 `diff.files`（不泄漏原始 `patch` 文本）。
  - 验证：后端 5 个 `apply_patch`/预览测试文件 77 passed，freeform 与 JSON-mode 未闭合字符串端到端投影脚本通过。未在真实远端 LLM 流式对话下重放。
- [x] [FE-EDITOR-REOPEN-CLOSED-TAB] [P2] 编辑器按工作区维护已关闭标签历史栈与 `Cmd+Shift+T` / 命令面板恢复。
  - 修复 `41d796cc`：在 `frontend/src.v2/stores/types.ts`、`shared-helpers.ts`、`editor-slice.ts` 维护按工作区隔离的 `closedEditorTabs`（上限 20、去重、LIFO），覆盖单个关闭、关闭其他、关闭全部、打开出栈与重命名路径同步，新增 `reopenClosedEditorTab()` 复用 `openEditorFile(..., { exact: true })` 与视图状态恢复；在 `EditorPanel.tsx` 修复 `Cmd+T` 吞掉 `Cmd+Shift+T` 的冲突并支持 `Mod+Shift+T`，在 `useKeyboardShortcuts.ts` 与 `CommandPalette.tsx` 接入快捷键与「重新打开已关闭的编辑器」命令。
- [x] [FE-EDITOR-STATUSBAR-PROBLEMS-BADGE] [P2] 编辑器状态栏诊断计数徽标与点击聚焦 Problems 面板。
  - 修复 `41d796cc`：在 `frontend/src.v2/panels/EditorPanel.tsx` 防御性订阅 `monaco.editor.onDidChangeMarkers`（不重复启动 `useWorkspaceProblems` worker），统计工作区与当前文件 Error/Warning 计数，在状态栏渲染 `.mc-editor-status-problems` 按钮（`EditorChrome.css`）并点击打开底部 `problems` 面板；同步补齐 `en.json` / `zh-CN.json` 文案键。
  - 验证（第三批）：`tsc --noEmit` 通过，`npm run check:ui-debt` 通过，7 个前端测试文件（`CommandPalette`、`EditorPanel`、`editor-drafts`、`editor-recovery`、`editor-workspace`、`editor-tabs-contract`、`i18n/language.chain`）304/304 passed，快捷键与编辑器控件 3 个测试文件 57/57 passed。未做浏览器 E2E 截图。
- [x] [FE-EDITOR-STATUSBAR-INDENT-ENCODING-EOL] [P2] 编辑器状态栏缩进、编码与 EOL 状态及交互切换。
  - 修复 `c4f0124b`：在 `EditorPanel.tsx` 与 `EditorChrome.css` 状态栏接入缩进与行尾（LF/CRLF）切换和文件编码显示，复用已有 model 与 compare-write 保护，不盲目重写原文件 EOL。
- [x] [FE-EDITOR-DETECT-INDENTATION-AND-LINKED-EDITING] [P2] 自动检测缩进与 HTML/JSX Linked Editing 偏好支持。
  - 修复 `c4f0124b`：在 `workbench-preferences.ts`、`EditorPreferencesSettings.tsx` 与 `EditorPanel.tsx` 接入 `detectIndentation`（可配置开关）与 `linkedEditing`（加载 `monacoEditorFeatures.ts` 的 `linkedEditing` feature 并受偏好控制）。
- [x] [FE-EDITOR-MONACO-HARDCODED-PREFERENCES] [P3] 解锁 Monaco 连字、行高比例、空白字符显示、滚动越界与 Auto Save 偏好。
  - 修复 `c4f0124b`、`[FE-EDITOR-AUTO-SAVE]`：在 `workbench-preferences.ts`、`EditorPreferencesSettings.tsx`、`EditorPanel.tsx`、`en.json`、`zh-CN.json` 增加并消费 `fontLigatures`、`lineHeight`、`renderWhitespace`、`scrollBeyondLastLine` 与 `autoSave` / `autoSaveDelayMs`（复用 `saveTab` compare-write 冲突保护）。
  - 验证（`c4f0124b`）：`tsc --noEmit`、`check:ui-debt` 与 3 个 Vitest 文件（`EditorPanel`、`EditorPreferencesSettings.persistence.chain`、`i18n/language.chain`）217/217 passed。
- [x] [FE-EDITOR-LSP-INLAY-HINTS-AND-SEMANTIC-TOKENS] [P2] Monaco 扩展导航贡献点与 LSP Highlight/InlayHint/Type/Implementation/SemanticTokens 全链路接线。
  - 修复 `d2cfc754` + `de5bb9a4`：在 `monacoEditorFeatures.ts` 接入 `inlayHints`、`wordHighlighter`、`semanticTokens` 贡献点；在 `workbench-preferences.ts` / `EditorPreferencesSettings.tsx` / `EditorPanel.tsx` 增加 `inlayHints` 偏好控制；在 `backend/lsp/client.py`、`backend/lsp/editor.py`、`backend/workspace/editor_language.py`、`editorLanguageClient.ts` 为 Python/YAML/C/C++ 补齐 `documentHighlight`、`inlayHint`、`typeDefinition`、`implementation` 及 `textDocument/semanticTokens/full`（含 `_remap_semantic_tokens` 服务器 legend 重映射与跳过未知 token 时的相对增量坐标累加、Monaco `DocumentSemanticTokensProvider` 接线），保留原生 TS provider。后端 4 个 LSP 测试文件 26 passed（4 跳过）+ `_remap_semantic_tokens` 脚本通过，前端 `tsc`、`check:ui-debt` 与 `editorLanguageClient.test.ts`（28）+ `EditorPanel.test.tsx`（205）= 233/233 passed。
- [x] [FE-QUICK-OPEN-VSCODE-PREFIXES] [P2] Quick Open 命令前缀（`>` / `@` / `#` / `:line` / `file:line:col`）路由。
  - 修复 `f4817d64`：在 `QuickOpen.tsx` 解析前述前缀并联动命令面板、`EditorSymbols`（`initialQuery` 与 `editor:open-symbols` 事件）、工作区符号与跳转行列。
- [x] [FE-EDITOR-STATUSBAR-GIT-BRANCH-AND-TAB-MENU] [P2] 编辑器状态栏 Git 分支指示器与标签右键「关闭已保存标签 / 复制相对路径」。
  - 修复 `f4817d64`：在 `EditorPanel.tsx`、`EditorChrome.css` 与 i18n 中补齐 `.mc-editor-status-branch` 状态栏入口以及标签菜单操作；`tsc`、`check:ui-debt` 与 5 个 Vitest 文件 244/244 passed。
- [x] [BE-THREAD-BACKGROUND-TERMINALS-CLEAN] [P2] 会话后台终端批量清理 RPC 与 WS 命令。
- [x] [BE-APP-SERVER-CONFIG-WRITE] [P2] AppServer 配置写入（`config/value/write`、`config/batchWrite`）与版本校验。
- [x] [BE-THREAD-SEARCH-OCCURRENCES] [P2] AppServer 会话内容检索（`thread/searchOccurrences`）与游标分页。
  - 修复 `dab66684`：在 `backend/app_server/service.py` 复用 `_update_settings_json`、`get_config_requirements`、`run_config_change_hook` 实现配置原子写/版本校验/作用域白名单，实现 `thread/searchOccurrences`（支持大小写、游标分页、`snippetMatchRange`），并在 `service.py` / `backend/ws/handlers/terminal.py` / `command_dispatcher.py` 及 `events.py` / `events.ts` 接入 `background.clean` 与 `thread/backgroundTerminals/clean`。`check-protocol-sync.py`、`check-agent-kernel-boundaries.py`、`tsc --noEmit`、9 个 pytest 文件 96 passed 及 `JsonRpcSession` + WS 端到端运行时脚本全通过。
- [x] [BE-THREAD-INPLACE-ROLLBACK] [P2] AppServer `thread/rollback` 原地回滚最近 N 轮对话。
  - 修复 `21608f4d`：在 `backend/app_server/service.py` 注册并实现 `handle_thread_rollback`，复用 `_build_turn_slices`、`_truncate_context_snapshot_for_fork` 原地截断 transcript/context_snapshot/compaction 状态并拒绝活跃或非法回滚请求。2 个 pytest 文件 29 passed，真实 `JsonRpcSession` 回滚端到端验证通过。
- [x] [BE-APP-SERVER-FS-WATCH] [P2] AppServer `fs/watch` / `fs/unwatch` 与 `fs/changed` 通知。
- [x] [BE-APP-SERVER-FUZZY-FILE-SEARCH-SESSION] [P2] AppServer `fuzzyFileSearch` 与 `fuzzyFileSearch/sessionStart|sessionUpdate|sessionStop`。
  - 修复 `40689d84`：复用 `WorkspaceFileWatcher` 与 `get_global_fuzzy_search` 在 `backend/app_server/service.py` 补齐文件监听生命周期清理及多根增量模糊文件搜索与 session 通知协议。2 个 pytest 文件 29 passed，端到端 `JsonRpcSession` 监听/改写/取消与搜索会话脚本通过。
- [x] [FE-GIT-STASH-AND-AMEND] [P2] Git 交付区修订上次提交（`--amend`）与 Stash 贮藏管理。
  - 修复 `d5716568`：在 `backend/workspace/delivery.py` 与 `executor_delivery.py` 增加 `amend` 与 `stash_push/apply/pop/drop`（含 `validate_stash_ref` 参数校验与 `stashes` 列表），并在 `GitDelivery.tsx` 与 i18n 中提供修订复选与 Stash 面板及危险确认。真实临时 Git 仓库脚本通过，2 个 Git 相关 pytest 文件 18 passed（1 跳过），`tsc --noEmit`、`check:ui-debt` 与 3 个 Vitest 文件 33/33 passed（远端执行器分支未接真实远端虚拟机运行）。
- [x] [FE-TERMINAL-SEARCH-AND-LINKS] [P2] 集成终端缓冲区搜索、可点击链接与选中自动复制。
  - 修复 `60b6ae79`：基于 `@xterm/xterm` 原生 `buffer.active`、`registerLinkProvider` 与 `onSelectionChange` 实现 `Mod+F` 搜索条、HTTP/HTTPS 与工作区 `file:line[:col]` 链接跳转以及 `terminalCopyOnSelect` 偏好控制（未引入新 npm 依赖；WebGL/Unicode11 插件未接入）。`tsc --noEmit`、`check:ui-debt` 与 4 个 Vitest 文件 93/93 passed。
- [x] [FE-EDITOR-COMPARE-WITH-AND-RULERS] [P2] 参考标尺列（`rulers`）、列选择模式（`columnSelection`）与编辑器对比工作流。
  - 修复 `6209c586` + `da4698d8`：在 `workbench-preferences.ts`、`EditorPreferencesSettings.tsx`、`EditorPanel.tsx` 与 `EditorActions.tsx` 接入 `rulers` 与 `columnSelection` 配置及菜单切换，并复用 `MonacoDiffView.tsx` 在编辑器内实现「与已保存内容对比 / 与剪贴板对比」（保持底层 dirty model 挂载不销毁）。`tsc --noEmit`、`check:ui-debt` 与 `EditorPanel.test.tsx` 等回归测试（`6209c586` 225/225、`da4698d8` 218/218）全通过；未做真机 Playwright 截图。
- [x] [FE-FILE-TREE-OPEN-EDITORS-SECTION] [P2] 文件树「已打开的编辑器」折叠分区、工具栏「全部折叠 / 定位当前文件」与右键「复制相对路径」。
  - 修复 `6eaa15dd` + `dd503d9d`：直接复用 `editorTabs` 与共享目录展开链在 `FileTree.tsx` 和 `FileTreeContextMenu.tsx` 接入上述能力，并以受控展开懒挂载及独立关闭按钮 `aria-label` 修复编辑器标签查找回归（菜单禁用项用 `aria-disabled` 保留键盘焦点可达性；文件拖拽与剪切粘贴仍保留在原条目待补）。`tsc --noEmit`、`check:ui-debt` 与 6 个关联前端套件 263/263 passed。
- [x] [FE-EDITOR-BREADCRUMBS-SYMBOLS] [P2] 编辑器文件路径面包屑实时展示 AST 符号路径与跳转。
  - 修复 `a9fa8bb4`：在 `EditorBreadcrumbs.tsx` 与 `EditorPanel.tsx` 复用 `documentSymbols` 防抖解析当前文档符号树并随光标追踪嵌套路径，点击符号面包屑即定位居中，出错/未启用服务时静默回退不弹干扰提示。`tsc --noEmit`、`check:ui-debt` 与 6 个前端套件 263/263 passed。
- [ ] [BE-APP-SERVER-CORE-RPC-PARITY] [P2] AppServer 核心 RPC 增量补齐（本批补充 4 个高优先级 RPC，保留全量对照剩余边界）。
  - 修复 `6f1891d8`：在 `backend/app_server/service.py` 补齐 `fs/copy`（含自包含递归复制防护）、`configRequirements/read`、`thread/metadata/update`（更新 `gitInfo.branch` 与 `daybreakEnabled` 并在 `_serialize_thread` 回传）及 `thread/settings/update`（同步发送 `thread/settings/updated` 通知）。3 个 pytest 文件 63 passed，真实 `JsonRpcSession` 端到端校验脚本通过；其余少见 Codex v2 RPC 仍保留未完全覆盖边界。
- [x] [FE-EDITOR-GIT-GUTTER-DECORATIONS] [P2] 编辑器 Git HEAD 基线装订线 Diff 装饰（新增/修改/删除三类行级标记）。
  - 修复 `d83ebdd9`：新增 `frontend/src.v2/panels/useGitGutterDecorations.ts` 与 `components.css` 装订线样式，复用 `/api/workspace/git/file?source=uncommitted&side=old&format=raw` 获取工作区 Git 基线并通过动态规划最小编辑切片实时绘制 `mc-git-gutter-add|modify|delete` 装饰（不与 `useAgentEditReview` 会话审阅冲突；仅限装订线展示，未做点击行级还原弹窗）。`tsc --noEmit`、`check:ui-debt` 与 2 个前端套件（`EditorPanel.test.tsx` 205 + `EditorPanel.editor-controls.chain.test.tsx` 8）213/213 passed。
- [x] [FE-EDITOR-EDITORCONFIG-AND-VSCODE-SNIPPETS] [P2] 工作区 `.editorconfig` 自动缩进解析与 `.vscode/*.code-snippets` / `.minicode/snippets.json` 代码片段按需加载。
  - 修复 `a567e7bf`：新增 `frontend/src.v2/panels/workspaceEditorConfig.ts` 实现 `.editorconfig` 父级目录链合并（`root = true`、glob 与 brace 扩展、`indent_style`/`indent_size`/`tab_width`）与 JSONC 代码片段解析；在 `EditorPanel.tsx` 应用缩进选项并随工作区文件变更失效缓存，在 `editorSnippets.ts` 扩展全语言片段补全并在触发补全时按需加载工作区片段（避免打开无配置工作区时产生冗余读取）。`tsc --noEmit`、`check:ui-debt`、2 个前端套件（`EditorPanel.test.tsx` 205 + `EditorPreferencesSettings.persistence.chain.test.tsx` 7）212/212 passed，另通过 Vite SSR 加载验证 `.editorconfig`/JSONC 解析单测（`BATCH15_PURE_LOGIC_PASSED`）。
- [x] [BE-MARKETPLACE-UPGRADE] [P2] AppServer 插件市场增删、索引刷新与可选已安装插件重装升级 RPC。
  - 修复 `5cb19200` + `ec5b73f5`：`5cb19200` 在 `backend/app_server/service.py` 复用 `MarketplaceRegistry` 注册 `marketplace/add`、`marketplace/remove` 与 `marketplace/upgrade`；`ec5b73f5` 新增 `_upgrade_installed_plugins_for_marketplaces` 并扩展 `handle_marketplace_upgrade` 支持可选 `upgradeInstalled`（含单个市场与全市场批量刷新后对已装插件调用 `PluginManager.install_marketplace_plugin(..., overwrite=True, refresh=False)` 并触发 `_on_plugin_changed`，默认 `False` 兼容既有只刷新索引语义）。`BATCH53_MARKETPLACE_UPGRADE_PLUGINS_PASSED` 与 5 个 AppServer/市场 pytest 文件（50 passed）通过。
- [ ] [HARNESS-USER-SHELL-COMMAND] [P2] AppServer 用户显式 Shell 命令执行与 Transcript 持久化（协议链已补齐，保留 Composer UI 入口边界）。
  - 修复 `5cb19200`：在 `backend/app_server/service.py` 注册并实现 `thread/shellCommand`，在无活跃轮次时直接执行 shell 命令并限制输出大小/超时，通过 `session.notify` 推送 `turn/started`、`item/started`、`item/completed`、`turn/completed`，同步写入 user（`!command`）与 assistant `tool_calls` transcript 并可经 `thread/read(includeTurns=True)` 投影为 `commandExecution` item，无需请求 LLM。4 个 pytest 文件 57 passed + `JsonRpcSession` 实测（含非零退出码、transcript 持久化与活跃轮次拦截）通过；Composer 交互入口尚未接入 `thread/shellCommand`，故保留未勾全边界。
- [x] [FE-EDITOR-GIT-BLAME] [P2] 工作区 Git Blame 后端接口与编辑器光标行内 Blame 装饰及开关。
  - 修复 `a08a43a7`：在 `backend/workspace/delivery.py` 与 `api.py` 增加 `parse_git_blame_porcelain`、`workspace_git_blame` 与 `GET /api/workspace/git/blame`（沿用工作区敏感文件与路径校验；未跟踪文件/非 Git 仓库/远端执行器优雅返回 `available: false`）；在 `workbench-preferences.ts`、`EditorPreferencesSettings.tsx`、`EditorActions.tsx`、`EditorPanel.tsx`、`useGitBlameDecoration.ts` 与 `components.css` 增加默认关闭的 `gitBlameInline` 开关，开启后缓存行级 blame 元数据并仅对当前光标行尾渲染作者/相对时间/摘要 inline 装饰与 hover 详情。后端 2 个测试文件 26 passed（4 跳过）+ 真实 Git 仓库 script 通过；前端 `tsc`、`check:ui-debt` 与 3 个套件 217/217 passed。
- [x] [FE-WORKBENCH-OUTPUT-CHANNEL-PANEL] [P2] 底部工具栏多通道 Output 日志面板与真实数据源接入。
  - 修复 `8957a94a`（测试对齐 `6b96f0da`）：新增 `frontend/src.v2/lib/output-channels.ts`（每通道 500 条环形缓冲）与 `OutputChannelPanel.tsx`（通道选择、关键字过滤、自动滚动、复制、清空），在 `types.ts`、`BottomDock.tsx`、`BottomDock.css` 注册「输出」Tab，并在 `editorLanguageClient.ts`（`LSP`）、`GitDelivery.tsx`（`Git`）、`runtimeEvents.ts` 与 `noticeEvents.ts`（`MCP`、`Hooks`、`Runtime`）接入真实运行事件与操作日志；并在 `TerminalPanel.lifecycle.test.tsx` 参数化焦点环中补全 `"output"` Tab 断言。环形缓冲 SSR 单测通过，`tsc`、`check:ui-debt` 与 5 个关联前端套件（`8957a94a` 238/238、`6b96f0da` 141/141）passed。
- [ ] [BE-APP-SERVER-PROCESS-AND-INTERACTIVE-RPC] [P2] AppServer `command/exec` 与 `process/spawn` 交互进程控制 RPC 族（已补齐 `command/exec*` 与 `process/*`，保留 `interactive/liveSessions/*` 边界）。
  - 修复 `a14ae343` + `9a14a85c`：在 `backend/app_server/service.py` 抽取共享托管进程收集与 PTY/stdin/resize 引擎，补齐 `command/exec|write|resize|terminate` 及 `process/spawn|writeStdin|resizePty|kill`（按 Codex `process.rs` 协议异步推流 `process/outputDelta`、退出后发送 `process/exited` 并释放 `processHandle` 支持同名复用、支持 `outputBytesCap=null` 与 `timeoutMs=null` 及 `shutdown()` 回收）。2 个 AppServer pytest 文件 29 passed，真实 `JsonRpcSession` 实测脚本 `BATCH20_COMMAND_EXEC_PASSED` 与 `BATCH23_PROCESS_SPAWN_PASSED` 通过；`interactive/liveSessions/*` 远端沙盒会话仍保留边界。
- [x] [FE-EDITOR-HEX-BINARY-VIEWER] [P2] 编辑器分页只读 Hex/ASCII 二进制文件查看器。
  - 修复 `699147e4`：在 `backend/workspace/api.py` 增加 `GET /api/workspace/hex`（按 4096 字节分页读取并复用 `ensure_editor_file_allowed` 安全边界，远端执行环境返回 501）；新建 `frontend/src.v2/panels/HexBinaryViewer.tsx` 与 `components.css` 样式并在 `EditorPanel.tsx` 替换不可编辑扩展的错误拦截，支持十六进制与 ASCII 字节流对照、偏移跳转与字节/文本检索高亮。`test_workspace_file_git_root.py` 与 `TestClient` 脚本 `BATCH21_HEX_BACKEND_PASSED` 通过，前端格式化脚本 `BATCH21_HEX_FORMAT_PASSED`、`tsc`、`check:ui-debt` 与 2 个套件 210/210 passed。
- [x] [FE-WORKBENCH-TASKS-RUNNER] [P2] 工作区任务发现（`package.json` / `.vscode/tasks.json` / `Makefile`）与命令面板终端任务运行器。
  - 修复 `4ab38657`：新建 `frontend/src.v2/lib/workspace-tasks.ts`（复用 `cleanJsonc`）与 `TaskRunnerModal.tsx`，在 `CommandPalette.tsx` 接入「运行工作区任务」动作并通过 `TerminalPanel.tsx` 任务事件链在集成终端启动运行并记入 Output `Runtime` 通道（仅打开选择器时按需扫描，零静态请求开销）。任务解析 SSR 脚本 `BATCH22_TASK_PARSERS_PASSED`、`tsc`、`check:ui-debt` 与 5 个套件（`CommandPalette` 38 + `CommandPalette.focus` 13 + `TerminalPanel` 8 + `TerminalPanel.lifecycle` 77 + `language.chain` 5）= 141/141 passed。
- [ ] [FE-EDITOR-MULTI-ROOT-AND-MD-SPLIT-PREVIEW] [P2] Markdown 同步分栏实时预览（已完成实时分栏预览，保留多根工作区 `workingDirectory` 边界）。
  - 修复 `688e8ff1`：新建懒加载 `frontend/src.v2/panels/MarkdownSplitPreview.tsx`（复用 `react-markdown` + `remarkGfm` 与工作区图片 URL 解析），在 `EditorActions.tsx` 与 `EditorPanel.tsx` 补齐「分栏预览」开关，在保留左侧 `LiveMarkdownEditor` 原位挂载与未保存草稿的同时并排呈现右侧预览并捕获滚动比例同步。`tsc`、`check:ui-debt`（主包体积零增长 `847561` bytes）与 `EditorPanel.test.tsx` (205) + `language.chain.test.tsx` (5) = 210/210 passed。
- [x] [FE-TERMINAL-SHELL-INTEGRATION-AND-PROFILES] [P2] 集成终端拖放文件路径自动引用、OSC 633 命令边界追踪与逐实例 Shell Profile 选择。
  - 修复 `d9b192e8` + `aa90fb66`：`d9b192e8` 补齐 `terminal-drop-paths.ts` 与 `TerminalPanel.tsx` 拖放文件/URI 解析、相对路径缩写与 POSIX 单引号安全转义直接注入活跃终端（97/97 前端测试 + `BATCH25_TERMINAL_DROP_PASSED`）；`aa90fb66` 新建 `terminal-shell-integration.ts`（`parseOsc633Payload`、`TerminalCommandTracker` 有界 100 条命令边界与 `Cwd` 追踪、分平台 `defaultTerminalShellProfiles`）与共享 `TerminalShellProfilePicker.tsx`，在 `TerminalPanel.tsx` 挂载 `registerOscHandler(633)`、`Mod+Shift+ArrowUp/Down` 命令间跳转、清屏重置并在 `TerminalPanel.tsx` / `BottomDock.tsx` 新增逐实例 Shell Profile 菜单及 Web 模式 `terminal-types.ts` `bash|zsh|sh` 协议透传（Desktop PTY 保持沿用系统默认 shell）。`BATCH51_TERMINAL_SHELL_INTEGRATION_PASSED`、`tsc --noEmit`、`check:ui-debt`（`importantTotal: 448`、`mainJsBytes: 847561`）、`check-protocol-sync.py` 与 5 个前端套件（116/116 passed）全通过。
- [x] [FE-EDITOR-DIFF-TAB-IN-EDITOR-AREA] [P2] 编辑器区域内联对比视图支持右侧可编辑与「与 Git HEAD 对比」。
  - 修复 `b77981f2`：从 `frontend/src.v2/panels/useGitGutterDecorations.ts` 提取并导出共享 `fetchWorkspaceGitHeadFile`；扩展 `MonacoDiffView.tsx` 增加 `readOnly`（默认 `true`）与 `onChangeModified`（监听 `getModifiedEditor().onDidChangeModelContent` 并妥善清理）；在 `EditorActions.tsx` 与 `EditorPanel.tsx` 接入「与 Git HEAD 对比」菜单入口，并将「对比已保存内容」「对比剪贴板」「对比 Git HEAD」右侧修改面板与当前标签 `updateTabContent` 实时同步，支持直接编辑与 `Cmd+S` 保存。`tsc --noEmit`、`check:ui-debt`（`mainJsBytes: 847561`）与 3 个套件（`EditorPanel.test.tsx` 205 + `EditorPanel.editor-controls.chain.test.tsx` 8 + `language.chain.test.tsx` 5）= 218/218 passed。
- [x] [FE-FILE-TREE-DRAG-DROP-AND-CLIPBOARD] [P2] 文件树树内拖拽移动与剪切/复制/粘贴剪贴板完整链路。
  - 修复 `6eaa15dd` + `c082ba55`：后端在 `backend/workspace/models.py`、`service.py`、`api.py` 实现 `WorkspaceService.copy_path` 与 `POST /api/workspace/copy`（含 `ensure_not_sensitive_file` 受保护路径拦截、根目录保护、目录自嵌套禁止及文件锁）；前端在 `protocol/workspace.ts` 提取 `postWorkspacePathPair` 并导出 `copyWorkspacePath`，新增 `frontend/src.v2/shell/fileTreeClipboard.ts` 维护剪切/复制状态、路径自嵌套校验与同名拷贝 `copy` 后缀递增逻辑，在 `FileTreeContextMenu.tsx`、`FileTreeNode.tsx`、`FileTree.tsx` 打通「剪切 / 复制 / 粘贴」菜单、切态半透明标示、树节点与根目录拖拽移动（保留 OS 外部文件拖入树内上传边界）。后端 `TestClient` 脚本 `BATCH27_COPY_API_PASSED` 与 `test_workspace_file_git_root.py`（5 passed, 4 skipped）通过，前端 SSR 脚本 `BATCH27_FILETREE_CLIPBOARD_PASSED`、`tsc`、`check:ui-debt` 与 5 个套件（`FileTree` 14 + `FileTreeContextMenu` 14 + `FileTree.create-open.chain` 4 + `FileTree.menu-editor.chain` 24 + `language.chain` 5）= 61/61 passed。
- [x] [FE-FILE-TREE-COMPACT-FOLDERS-MULTISELECT-NESTING] [P2] 文件树单子目录链折叠开关、`Mod+Click` / `Shift+Click` 多选批量删除与可切换 `fileNesting` 文件嵌套。
  - 修复 `a2fed1b1` + `04ad2224`：在 `frontend/src.v2/shell/fileTreeHelpers.tsx` 导出 `compactFolderChain`、`collectVisibleTreeOrder`、`dedupePathsForBatchDelete` 与 `nestSiblingFiles`；在 `FileTree.tsx` 更多菜单新增默认关闭并持久化的「折叠单子目录」（`minicode.files.compactFolders`）与「文件嵌套」（`minicode.files.fileNesting`）开关；在 `FileTreeNode.tsx` 与 `FileTree.tsx` 接入 `Mod+Click` 切换选中、`Shift+Click` 可见范围连续多选、`data-multi-selected` 状态标记、多选批量删除工具条（按祖先去重，兼容 desktop `fs.deletePath` 与 web `deleteWorkspacePath`）以及工程根配置/同名衍生文件嵌套与独立展开箭头。SSR 脚本 `BATCH28_COMPACT_FOLDERS_PASSED` 与 `BATCH31_FILE_NESTING_PASSED`、`tsc`、`check:ui-debt` 与 5 个前端套件（`FileTree` 14 + `FileTreeContextMenu` 14 + `FileTree.create-open.chain` 4 + `FileTree.menu-editor.chain` 24 + `language.chain` 5）= 61/61 passed。
- [x] [FE-EDITOR-INLINE-AI-EDIT] [P2] 编辑器原地行内 AI 改写浮条与 `editor_ai` 编辑模式直连。
  - 修复 `ad5bf9c6`：新建 `frontend/src.v2/panels/EditorInlineEditBar.tsx`（含 `extractInlineEditContext` 空选区整行扩展、`applyInlineEditReplacement` 及指令输入/生成停止/改写前后对照预览/接受/重新生成/放弃），按需动态加载并调用 `generateEditorCode(..., mode: "edit")` 直连 `backend/workspace/editor_ai.py`；在 `EditorActions.tsx`（非只读「行内 AI 编辑」）与 `EditorPanel.tsx`（`Mod+Shift+K`）接入并优先通过 `editor.executeEdits` 保留完整 Undo/Redo 栈（保留既有 `Mod+K` 选区提问不变）。SSR 脚本 `BATCH29_INLINE_AI_EDIT_PASSED`、`tsc`、`check:ui-debt`（`mainJsBytes: 847561`）与 3 个套件（`EditorPanel.test.tsx` 205 + `EditorPanel.editor-controls.chain.test.tsx` 8 + `language.chain.test.tsx` 5）= 218/218 passed。
- [x] [FE-TERMINAL-SPLIT-PANES] [P2] 集成终端多会话并排分屏（支持 `Mod+\`、焦点互换与工具栏开关）。
  - 修复 `1b82500b`：新建 `frontend/src.v2/panels/terminal-split.ts`（`resolveVisibleSplitPanes` 与 `focusSplitPane`），扩展 `TerminalPanel.tsx`、`TerminalPanel.css`（零 `!important` 增长，`importantTotal: 448`）与 `BottomDock.tsx` 复用 `terminalViewsRef` 视图池同屏显示主/副终端实例、同步多可见分屏 `safeFit` 与尺寸上报、点击副分屏互换主副焦点、并在会话切换/关闭时自动收口分屏状态；在内置终端栏与 `BottomDock` 终端工具栏新增「分屏终端 / 关闭分屏」按钮。SSR 脚本 `BATCH30_TERMINAL_SPLIT_PASSED`、`tsc`、`check:ui-debt` 与 5 个套件（`BottomDock` 12 + `TerminalPanel.test.ts` 8 + `TerminalPanel.lifecycle` 77 + `TerminalLocation.chain` 14 + `language.chain` 5）= 116/116 passed。
- [x] [FE-EDITOR-MERGE-CONFLICT-RESOLVER] [P2] 编辑器 Git 合并冲突解析器、装饰高亮、CodeLens 与冲突解决导航栏。
  - 修复 `e2907f5f`：新建 `frontend/src.v2/panels/editorMergeConflict.ts`（支持双路与 diff3 冲突块识别、冲突文本裁决与倒序批量替换），在 `components.css` 增加当前/传入行背景高亮样式，并在 `EditorPanel.tsx` 按需触发冲突检测、`createDecorationsCollection` 整行染色、`registerCodeLensProvider` 行内操作及顶部冲突导航/解决栏（优先经 `editor.executeEdits` 保留完整 Undo/Redo 栈，回退 `updateTabContent`；对无 `<<<<<<<` 标记或测试 mock 无关文件保持零额外开销）。SSR 脚本 `BATCH32_MERGE_CONFLICT_PASSED`、`tsc`、`check:ui-debt`（`mainJsBytes: 847561`）与 3 个套件（`EditorPanel.test.tsx` 205 + `EditorPanel.editor-controls.chain.test.tsx` 8 + `language.chain.test.tsx` 5）= 218/218 passed。
- [ ] [FE-GIT-HISTORY-GRAPH-AND-ADVANCED-OPS] [P2] Git 分页提交历史（父提交拓扑与 Refs）、标签创建与安全 Cherry-pick / Reset（保留交互式 `rebase` 边界）。
  - 修复 `0b27b8fc`：在 `backend/workspace/delivery.py`、`executor_delivery.py` 与 `api.py` 新增 `parse_git_log_graph_output`、`workspace_git_log`、`GET /api/workspace/git/log`（支持 `limit`/`skip` 分页、merge 父提交拓扑与分支/标签 `refs` 列表，并以 `#end#` 锚点防止控制分隔符被空白截断）以及 `validate_git_commit_ref` / `validate_git_tag_name`、`tag_create`、`cherry_pick` 与 `reset`（限定 `soft`/`mixed` 安全模式，不提供裸 `--hard` 与交互式 `rebase`）；在 `GitDelivery.tsx` 新增默认折叠的「提交历史与标签」分区（展开才按需请求历史与分页加载，操作需弹窗确认并写入 Output `Git` 通道）。真实仓库与注入校验脚本 `BATCH33_GIT_HISTORY_OPS_PASSED`、2 个后端套件（14 passed, 4 skipped）、`tsc`、`check:ui-debt` 与 4 个前端套件（`GitDelivery` 15 + `GitDelivery.generation.chain` 13 + `GitPanel` 12 + `language.chain` 5）= 45/45 passed。
- [x] [FE-FILE-TREE-LOCAL-HISTORY-TIMELINE] [P2] 文件级本地保存历史时间线（独立快照存储、对比与恢复）。
  - 修复 `006fdbae`：新建 `backend/workspace/timeline.py` 在 `DATA_ROOT/file_timeline/` 下按工作区/相对路径哈希独立维护每文件最多 30 份、512KB 上限且自动去重的保存快照（工作区内零残留）；在 `service.py` 的 `compare_and_write_file` 成功落盘后 best-effort 记录 `before_save` 与 `save` 快照，在 `api.py` 注册 `GET /api/workspace/timeline` 与 `GET /api/workspace/timeline/content`（沿用 `ensure_editor_file_allowed`、正则校验 `snapshot_id` 且对远端执行环境安全降级）；前端新建懒加载 `FileTimelineModal.tsx` 并接入 `EditorActions.tsx`「本地时间线」与 `EditorPanel.tsx`「与当前内容对比 / 恢复到此快照」。`TestClient` 实测 `BATCH34_LOCAL_TIMELINE_PASSED`、`test_workspace_file_git_root.py`（5 passed, 4 skipped）、`tsc`、`check:ui-debt`（`mainJsBytes: 847561`）与 3 个前端套件（218/218 passed）全通过。
- [x] [HARNESS-RETAIN-CLIENT-TOOL-OUTPUTS] [P2] 压缩保留孤立具名客户端工具输出（orphan `client_authored` `function_call_output`）。
  - 修复 `c7049be6`：在 `backend/llm/base.py` 新增 `LLMMessage.client_authored` 标记，在 `backend/llm/responses_input.py` 对 `client_authored` 且无 `call_id` 但带 `name` 的工具输出编码 `call_id=None` + `name`，并在 `backend/llm/compaction_v2.py` 的保留窗口与预算计算中仅保留此类 orphan 具名客户端工具输出（避免普通工具输出无限保留撑爆上下文）。`BATCH35_RETAIN_CLIENT_TOOL_OUTPUTS_PASSED` 与 3 个 compaction pytest 文件（61 passed）全通过。
- [x] [HARNESS-CURSORRULES-COMPATIBILITY] [P2] 兼容 `.cursor/rules/*.mdc` frontmatter（`globs` / `alwaysApply`）与 `.cursorrules`（严格低优先级）。
  - 修复 `695816b2`：在 `backend/agent/instruction_discovery.py` 的项目作用域链内按严格低于 `.minicode/INSTRUCTIONS*`、`AGENTS*` 与 `.minicode/rules/*.md` 的优先级顺序扫描 `.cursor/rules/*.mdc` 与 `.cursorrules`，解析 `.mdc` frontmatter 中的 `globs`（逗号分隔串或 YAML 列表）与 `alwaysApply` 布尔语义（`alwaysApply: true` 常驻、`alwaysApply: false` 无 `globs`/`paths` 跳过），并在 `guideline_change_metadata` 注册直接变更缓存失效。`BATCH36_CURSORRULES_COMPAT_PASSED` 与 3 个指令发现 pytest 文件（32 passed, 9 skipped）全通过。
- [x] [FE-DIFF-VIEWED-AND-WHITESPACE-TOGGLE] [P2] Diff 文件级独立「已查看（Viewed）」标记、自动折叠与审阅进度指示。
  - 修复 `c6ce4f23`：新建 `frontend/src.v2/chat/diff/review-viewed-state.ts` 按作用域维护文件 FNV-1a 内容指纹签名（patch/状态/增删行变动时自动失效已查看状态），在 `DiffPanel.tsx` 与 `DiffPanel.css` 接入 `DiffFileSection` 独立「已查看」复选框（勾选自动折叠、取消自动展开）、工具栏 `已查看 x/y` 一键重置进度徽标及会话/文件工作区双路由对齐，补全 `zh-CN.json` / `en.json` 词条。`BATCH38_DIFF_VIEWED_PASSED`、`tsc --noEmit`、`check:ui-debt`（`importantTotal: 448`、`mainJsBytes: 847561`）与 4 个前端套件（91/91 passed）全通过。
- [x] [FE-COMPOSER-WORKBENCH-CONTEXT-MENTIONS] [P2] Composer `@problems`、`@git` 与 `@terminal` 工作台上下文引用及按需快照注入。
  - 修复 `6c495eb7`：新建 `frontend/src.v2/composer/workbenchContextSources.ts`（含 8000 字符头/尾截断、Monaco markers 诊断采集、store Git 变更摘要采集与活跃终端最近 120 行快照读取），扩展 `stores/types.ts`、`composer-references.ts`、`ComposerReferenceIcon.tsx`、`MenuOverlay.tsx`、`contextPayload.ts`、`queued-message-edit.ts`、`transcriptHydration.ts`、`conversationMarkdown.ts` 与 `TerminalPanel.tsx` 完成全链路选择、回显、撤销恢复与发送时上下文组装。`BATCH39_WORKBENCH_MENTIONS_PASSED`、`tsc --noEmit`、`check:ui-debt` 与 7 个前端套件（222/222 passed）全通过。
- [x] [HARNESS-NON-PREFIXED-MCP-TOOL-NAMES] [P2] MCP 工具可选无前缀命名配置模式（保持默认 `mcp__` 前缀与碰撞哈希安全）。
  - 修复 `ae532a7e`：在 `backend/config.py` 新增默认 `False` 的 `AppConfig.mcp_non_prefixed_tool_names`（支持 `MINICODE_MCP_NON_PREFIXED_TOOL_NAMES` 环境变量校验覆盖）；扩展 `backend/mcp/registry.py` 中 `_model_tool_names`、`MCPToolProxy`、`MCPToolRegistry`（及 `fork()` 继承）支持 `use_mcp_prefix=False` 去除 `mcp__` 前缀并保留服务端/工具碰撞哈希、128 字节上限与传统 `mcp__` deny 策略别名；在 `backend/services/tool_registry_factory.py` `register_mcp_tools` 透传配置。`BATCH40_NON_PREFIXED_MCP_PASSED` 与 4 个 MCP pytest 文件（25 passed）全通过。
- [x] [HARNESS-RETAIN-CLIENT-DEVELOPER-MESSAGES] [P2] 压缩按开关保留 `client_authored` 客户端注入 `developer` 消息（默认关闭）。
  - 修复 `5a047a67`：在 `backend/config.py` 新增默认 `False` 的 `AppConfig.retain_client_developer_messages` 与 `MINICODE_RETAIN_CLIENT_DEVELOPER_MESSAGES` 环境变量覆盖；在 `backend/llm/openai_adapter.py` `configure_remote_compaction` 透传该标志；在 `backend/llm/compaction_v2.py` 扩展 `_is_retained_client_developer_item` 与 `retained_input`，仅当显式开启开关且 `client_authored=True`、`role="developer"` 时纳入 `max_tokens` 预算并保留跨 compaction window 传递（不影响普通宿主固定 developer 指令与默认关闭行为）。`BATCH41_RETAIN_CLIENT_DEVELOPER_PASSED` 与 3 个 compaction pytest 文件（61 passed）全通过。
- [x] [HARNESS-INSTANT-INTERRUPT-AND-UNBOUNDED-RETRY] [P2] Provider 静默等待下一事件期间支持用户 Steer 即时唤醒抢占（保留既有无界连接重试契约）。
  - 修复 `cf2a6896`：在 `backend/agent/turn_input.py` 与 `turn_kernel.py` 新增独立于消息看板通知的 `steer_wake_event()` 上下文（仅在 `enqueue_command` 入队 steer 时唤醒）；在 `backend/agent/first_byte_waiter.py` 新增 `ProviderSteerWake` 与 `steer_event` 竞态监听（严格保持 `cancel_event` 最高优先级并正确清理 `event_task`）；在 `provider_stream_wait.py` 产出 `ProviderWaitResult(action="steer")`，并在 `provider_stream_runtime.py` 未提交工具调用的安全窗口立即接驳 `apply_provider_chunk_steer` 中断当前静默流并受理新 steer。`BATCH42_INSTANT_STEER_WAKE_PASSED` 与 7 个 steer/provider stream pytest 文件（73 passed）全通过。
- [x] [HARNESS-CRITICAL-PATH-TIMING-AND-METRICS] [P2] 并行工具批次 DAG 关键路径归因计算与 `turn.critical_path` 指标快照记录。
  - 修复 `b228a76e`：在 `backend/agent/turn_trace.py` 新增 `CriticalPathSpan`、`CriticalPathSummary`、防环三色 DFS 拓扑最长路径与重叠区间合并墙钟算法 `compute_critical_path_timing`，以及 `TurnTrace.record_span` / `critical_path_summary` / `to_metrics_snapshot`；在 `backend/agent/runtime.py` 新增 `record_turn_critical_path` 复用 `batched_metrics` 与 `_append_metrics` 写入结构化 `turn.critical_path` 指标。`BATCH43_CRITICAL_PATH_TIMING_PASSED` 与 2 个 runtime metrics pytest 文件（7 passed）全通过。
- [x] [HARNESS-SKILL-CATALOG-DELTAS] [P2] 采样窗口内有界技能目录 Delta 增量公告（保持既有的跨轮即时刷新契约）。
  - 修复 `55b092ba`：新建 `backend/skills/catalog_delta.py` 提供 `SkillCatalogEntry`、`SkillCatalogDelta`、`snapshot_skill_catalog`、`compute_skill_catalog_delta` 与严格字符上限截断（附省略计数）的 `format_skill_catalog_delta`；在 `backend/agent/context.py` `ContextBuilder` 新增 `_announced_skill_catalog`、`reset_skill_catalog_delta` 与 `consume_skill_catalog_delta`（首次采样返回空串建基线，后续步仅输出增量变动）。`BATCH44_SKILL_CATALOG_DELTA_PASSED` 与 3 个技能测试文件（20 passed）全通过。
- [x] [HARNESS-COMMAND-SESSIONS-WORLD-STATE] [P2] 每采样步后台命令会话 World-State Delta 增量追踪（衔接既有压缩后恢复）。
  - 修复 `3a819d72`：在 `backend/agent/context.py` 新增 `compute_command_session_delta` 与有界 `format_command_session_delta`，并在 `ContextBuilder` 复用 `_post_compaction_commands` 增加 `_command_world_state`、`reset_command_world_state` 与 `consume_command_session_delta`（仅在命令新增、状态/退出码/游标变化或被移除时生成 `<command_sessions_delta>`，无变动步不重复输出）。`BATCH45_COMMAND_WORLD_STATE_PASSED` 与 2 个生命周期/保真 pytest 文件（47 passed）全通过。
- [x] [BE-LLM-REQUEST-COMPRESSION] [P2] OpenAI Codex 后端可选 `zstd` 请求体压缩（默认关闭，严格限定非 AWS OpenAI Provider + Codex 后端 URL）。
  - 修复 `690d015f`：在 `backend/config_helpers.py` `LLMSettings` 新增默认 `False` 的 `enable_request_compression`，在 `backend/config.py` `load_config` 提取共享布尔解析并支持 `MINICODE_ENABLE_REQUEST_COMPRESSION` 环境变量覆盖；在 `backend/llm/openai_adapter.py` 新增 `_is_codex_backend_url`、`_encode_zstd_json_payload`、`OpenAIAdapter._should_compress_request`（仅匹配 `enable_request_compression && provider=="openai" && aws is None && (chatgpt.com|chat.openai.com)/backend-api/codex`）及 `_openai_http_stream(..., compress_zstd=...)` 透传 `Content-Encoding: zstd`（不盲目压缩第三方端点）。`BATCH46_REQUEST_COMPRESSION_PASSED` 与 3 个 OpenAI/compaction pytest 文件（39 passed）全通过。
- [x] [BE-GUARDIAN-DENIAL-RECONSIDERATION] [P2] Guardian 可选有界拒绝复议 pass（`DenialResample`，默认关闭且失败闭环回退）。
  - 修复 `c3535828`：在 `backend/config.py` 新增默认 `False` 的 `AppConfig.guardian_denial_reconsideration`（支持 `MINICODE_GUARDIAN_DENIAL_RECONSIDERATION` 覆盖）；在 `backend/agent/guardian/contract.py` 为 `GuardianReceipt` 新增可选元数据 `reconsidered` 与 `initial_rationale`；在 `backend/agent/guardian/service.py` 新增 `_should_reconsider_denial` 与 `_build_reconsideration_reason` 并扩展 `GuardianReviewService._review(..., force_fresh=...)`，在开启开关且首次判定为非 `critical` 的 `deny` 时在同一 deadline/取消预算内发起恰好一次 `force_fresh=True` 独立复议（异常或超时自动 fail-closed 回退保留初始拒绝）。`BATCH47_GUARDIAN_RECONSIDERATION_PASSED` 与 4 个 Guardian pytest 文件（83 passed）全通过。
- [x] [HARNESS-IMAGE-RESIZE-NOTICE-AND-UNIFIED-BUDGET] [P2] 图像缩放原图坐标换算提示与跨图/PDF 统一请求媒体字节预算。
  - 修复 `11af3b26`：在 `backend/config.py` 新增默认 `False` 的 `AgentSettings.image_resize_notice`（支持 `MINICODE_IMAGE_RESIZE_NOTICE` 覆盖）；在 `backend/agent/attachment_policy.py` 新增 `NATIVE_MEDIA_UNIFIED_BUDGET_BYTES`、`format_image_resize_notice`、`_extract_image_resize_dimensions`、`_fits_unified_media_budget` 并扩展 `build_attachment_input_plan(..., emit_resize_notice=..., max_total_media_bytes=...)`，支持开启时为缩放图像追加原尺寸/缩放后尺寸/坐标换算倍数提示，并在多张图片与 PDF 间累计校核统一媒体字节预算（超限优雅降级为 metadata/artifact 提示）；在 `backend/agent/context.py` `ContextBuilder.start_turn` 透传配置开关。`BATCH48_IMAGE_RESIZE_NOTICE_PASSED` 与 2 个附件 pytest 文件（22 passed）全通过。
- [x] [FE-FILE-TREE-INLINE-CREATE-RENAME] [P2] 文件树 `F2` 行内重命名与 `Alt+N` / `Alt+Shift+N` 键盘行内新建文件/文件夹（兼容保留既有工具栏与右键菜单 `showPrompt` 流程）。
  - 修复 `bc0fb6ad` + `8a181559`：`bc0fb6ad` 在 `fileTreeHelpers.tsx`、`FileTreeNode.tsx`、`FileTree.tsx`、`zh-CN.json`/`en.json` 新增非根节点 `F2` 行内重命名（扩展名前主文件名预选、`Enter` 校验提交、`Escape`/`blur` 取消与树行重聚焦）；`8a181559` 补齐 `validateInlineTreeCreate`、`resolveInlineCreateTargetPath` 与文件树列表内 `Alt+N`（新建文件）/ `Alt+Shift+N`（新建文件夹）紧凑行内输入框，支持相对嵌套路径、目录上下文推导、`data-inline-create-input="true"`、所有者/工作区切换守卫及新建文本文件自动打开非预览标签。`BATCH49_FILETREE_INLINE_RENAME_PASSED`、`BATCH52_FILETREE_INLINE_CREATE_PASSED`、`tsc --noEmit`、`check:ui-debt`（`importantTotal: 448`、`mainJsBytes: 847561`）与 6 个前端套件（76/76 passed）全通过。
- [ ] [HARNESS-SUBAGENT-DEFAULT-CONTEXT-AND-ENV] [P2] 子 Agent 切换模型时按开关清除继承的显式上下文窗口与自动压缩上限覆盖（保留独立 thread 环境与 dynamic specs 边界）。
  - 修复 `7a4e547a`：在 `backend/config.py` 新增默认 `False` 的 `AppConfig.subagent_clear_inherited_context_window`（支持 `MINICODE_SUBAGENT_CLEAR_INHERITED_CONTEXT_WINDOW` 覆盖）；在 `backend/tools/subagent_support.py` 新增 `_clear_inherited_context_window_overrides` 并在 `_resolve_subagent_llm` 调用于 `config_with_model_budget(...)` 之后，当开关开启且子 Agent 切换至不同模型时清除继承的 `context_window_config` 与 `token_budget_startup_config.token_budget` 中未被子角色显式覆盖的 `model_context_window`/`model_auto_compact_token_limit`（完整保留其他字段及同模型继承原值）。`BATCH50_SUBAGENT_DEFAULT_CONTEXT_PASSED` 与 3 个子 Agent pytest 文件（121 passed）全通过；非继承 turn 环境与 client dynamic specs 继续保留边界。
- [ ] [FE-EDITOR-LSP-MULTI-LANGUAGE-AND-CUSTOM-SERVERS] [P2] 扩展 Go/Rust LSP 与配置驱动的自定义 `lsp.servers` 后端（保留非系统自带外部二进制与任意未知自定义语言前端自动挂载边界）。
  - 修复 `a542854e`：在 `backend/lsp/editor.py` 新增 `load_custom_editor_lsp_servers`（安全读取配置层 `lsp.servers`）与 `_BUILTIN_SYSTEM_LSP_SERVERS`（`go`/`gopls`、`rust`/`rust-analyzer`），更新 `_server_id_for_language`、`resolve_editor_language_server_binary` 与 `EditorLanguageServers.request` 复用 `LSPClient(..., sandbox_runner=EditorLanguageProcess())`；在 `backend/workspace/editor_language.py` 放宽 `EditorDocument.language` 并扩展 `.go`/`.rs` 与已配置自定义语言白名单及合法性 422 校验；在 `frontend/src.v2/panels/editorLanguageClient.ts` 将 `go`/`rust` 接入 `serverLanguages`、显示名与导航/高亮 Provider 列表。`BATCH54_MULTI_LANGUAGE_CUSTOM_LSP_PASSED`、4 个后端 LSP 套件（26 passed, 4 skipped）、`tsc --noEmit`、`check:ui-debt`（`importantTotal: 448`、`mainJsBytes: 847561`）与前端 2 套件（233/233 passed）全通过。
- [ ] [BE-MCP-CONNECTION-SHARING-AND-LAZY-STDIO] [P2] 为父会话补齐可选 `LazyWhenCached` MCP 延迟启动策略（继续保留跨独立会话持久化共享 stdio 进程边界）。
  - 修复 `3ad78b76`：在 `backend/config.py` 新增默认 `False` 的 `AppConfig.mcp_lazy_startup`（支持 `MINICODE_MCP_LAZY_STARTUP` 覆盖）；在 `backend/mcp/environment_runtime.py` 新增 `_resolve_mcp_startup_policy` 并在 `prepare_step_environment` 接入，子 Agent 维持 `LazyWhenCached`，父会话在配置 `mcp_lazy_startup=True`、环境覆盖或 feature flag 开启时采用 `LazyWhenCached`，默认保持 `Eager` 不变。`BATCH55_MCP_LAZY_STARTUP_PASSED` 与 4 个 MCP 生命周期 pytest 套件（54 passed）全通过。

## 第 78 项：Read Aloud 的来源校正

- [ ] [FE-ASSISTANT-READ-ALOUD] 成立，但必须保留账号、回复类型与合成服务门控。
  - 首先读取 `readable/739301.37a39f26d6.js:18277-18284` 的 `audio.read-aloud` capability；然后继续追实际消费者，不能只凭共用按钮的 ChatGPT 文案排除 work 模式。
  - `webview/assets/async/720744.158c9ed7b0.js` 中 `kaM7.st → o7K3.F` 的普通 assistant-message renderer，将 eN 追加到 persistentAdditionalActions。条件是 showActionRow、completed、非空清洗后的复制文本以及 `MJjm.Yr(item)`（final_answer、delivery 非 async、没有 requestUserInputAsync）。eN 使用 native-read-aloud ID 和 WORK/CODEX analytics surface，确实覆盖普通 Codex 最终回复。
  - 仍须满足 chatgpt/chatgptAuthTokens、hasChatGptToken 与 capability。真实合成链按4096字符分块请求 `/read-aloud/synthesize`，再由共享按钮处理加载/播放/停止；不是无条件浏览器 speechSynthesis。提取后的可读函数和完整链见 [read-aloud-review.md](read-aloud-review.md)。
  - MiniCode `chat/cells/AssistantMarkdownCell.tsx:454` 的 work 回复仅 Copy/Fork，缺该合成与播放链。现有听写是转录，realtime.appendSpeech 绑定活动会话、模型和上下文且有截断，不能直接代替逐字朗读。保留待实现；不自行伪造第一方认证能力。

## 同工作树并行变更边界

审计进行期间，另一任务在同一任务分支提交了 `c28c682e`（Monaco/LSP CodeAction）、`8fa967bf`（apply_patch 增量预览）与 `41d796cc`（重开关闭标签、Problems状态）。本批未编辑或暂存那些文件，也未向原聊天发消息。逐项报告按开工基线复核，故其中这些“缺口”不能直接当作并行提交后的现状；另做整合复审与验证，不归为本批实现成果。CodeAction与patch专项见 [并行集成复核](../concurrent-integration-review.md)。

- [x] [FE-CODEACTION-TARGET-VERSION] [P2] 修复 `7b1eead9`：在 `frontend/src.v2/panels/editorLanguageClient.ts` 对 CodeAction 与 Rename 请求记录请求前源模型版本号与已加载目标模型版本快照，抽取共享校验与物化辅助函数为所有 `IWorkspaceTextEdit` 绑定目标模型的 `versionId`，并拦截混合未执行 `command` 或未支持 `documentChanges` resource operation 的部分执行动作。`tsc --noEmit`、`check:ui-debt`、`editorLanguageClient.test.ts`（13）+ `EditorPanel.test.tsx`（205）合计 218/218 passed；未在真实外部 Pyright/clangd 进程中做 GUI 菜单点击复现。

## 页面与状态覆盖

设置、模型、插件、技能、连接、环境、自动化等 27 个入口逐项表见设置报告；编辑器、文件树、QuickOpen、大纲、终端、Git、Diff、Problems、底部状态见编辑器报告。主审补读如下链路并执行前端全套现有回归：

| 页面/表面 | 实际入口与消费链 | 验证范围与剩余边界 |
| --- | --- | --- |
| 首页/会话/项目/插件/自动化/模型 | `App.tsx` → `WorkbenchShell.tsx` → `NavigationRail.tsx` → `lib/page-navigation.ts` | 各 root 独立导航历史，聊天/设置隐藏时保留挂载；源码和现有组件测试。没有用静态路由数冒充所有用户状态。 |
| 主聊天/代码模式/左右栏 | `MainSlots.tsx`、`SidebarRight.tsx` → panel visibility、owner-scoped tabs | 检查编辑器/主聊天切换、窄屏阈值、主副面板、隐藏而不销毁草稿；终端、浏览器、文件、产物、子agent、来源、运行详情、诊断、目标、侧聊、MCP App 均存在实际注册。 |
| 输入/队列/用户编辑/草稿 | Composer → queued-message-edit / ws-outbox → command.result | 历史 Q3/Q4/Q6 修复仍存在；前端全套包含队列29项。后端 queue owner/steer atomic/stop/stream persistence 组合与媒体恢复共91项通过。没有将ACK等同于最终业务结果。 |
| 消息/过程/审批/回复操作 | MessageList → ChatTurn → AgentTurn / cells → AssistantMarkdownCell | 已检查 work/chat 动作差异、末条回复、流式状态和 Copy/Fork；全文/Markdown/媒体/引用/审批现有测试随全套执行，未把 ChatGPT 的按钮泛化到 work 回复。 |
| 会话搜索 | ChatPane → ChatSearch → historyPagination | 源码支持跨 shadow root 文本、高亮恢复与加载早期消息；`thread/searchOccurrences` RPC 缺少不等于这里没有搜索。大量历史分页/虚拟滚动的生产浏览器专项仍需独立验收。 |
| 目标/侧聊 | GoalPanel → goal-state → updateThreadGoal；SideChatPanel → sendChatMessage / ws-outbox | owner 与源目标检查、临时附件清理、sidechat独立draft/上传/回包范围；真实远程模型与跨窗口完整场景未在此全部重放。 |
| 后台命令/来源/诊断 | ActivityTab → BackgroundCommandDetails → conversation-resources；SourcesTab/InspectorTab/DiagnosticsTab | 既有单命令停止、输出游标、作用域监听和断连处理存在；不能把“缺少一键批量清理”写成所有进程回收不存在。 |
| 文件/媒体/可视化/实时产物 | FileViewerPanel、MarkdownRenderer、OrdinaryVisualizationSurface、LiveArtifacts | 现有全套回归覆盖加载与文件所有权；未以空态截图认证每种媒体、音频输出或第三方MCP App。 |

## 本批运行证据

- 首轮前端运行因 Node 26 原生 Web Storage 遮蔽 JSDOM localStorage 而大量导入失败；使用 `NODE_OPTIONS=--no-experimental-webstorage` 后环境正常。没有改产品存储语义或降级依赖。
- 兼容环境整套第一轮 654 文件中 653 文件、9536 项通过；唯一 4 失败为此时刚补入、尚未修复的 Scheduler 负例。修复后最终整套 **654 文件、9550/9550 tests passed**，零失败、零跳过；见 `frontend-final-results.json` 与 `frontend-final-summary.json`。1235 是 Vitest suite 数，不能误写为文件数。
- 桌面 unit 初轮 586 项中 565 通过、18 平台跳过、3 因 `python` 不在 PATH 失败；指定现有 `MINICODE_TEST_PYTHON` 后 remote-host/remote-desktop 两文件 41/41 通过，包含实际 daemon、PTY、反向绑定与重连。同一测试重复执行不累加为独立总数。
- 真实 Electron `electron-smoke.test.js` 1/1 通过：BrowserWindow、preload、受保护 IPC、embedded browser create/list/bounds/reload/close。它不是完整页面视觉验收。
- 当前完整 App 在隔离 profile 与自有 loopback provider 下成功启动、真实 WS 连接、AudioWorklet 24k 注册通过，并显示首个429重试。`full-app-current/receipt.json` 保存成功范围及截图。
- 另用实际 desktop/main.js、最终整合构建及独立后端执行逐页 smoke，保存 **53 张截图**：5 个根入口实际点击、27 个设置入口逐项记录（23 实际渲染、provider/scheduler 根页面覆盖、无安装插件时正常重定向MCP、marketplace按真实库存隐藏），另含代码模式与原生Rust高亮。0 pageerror、0 console error、0 HTTP>=400；两条字体preload警告与两个启动时主动取消请求单列。主审逐张查看三张4列contact sheet，未发现所采集状态的明显遮挡/空白崩溃。
  - `page-smoke/REPORT.md`、`result.json`、`cleanup.json`、`contact-settings-1.png`、`contact-settings-2.png`、`contact-roots-code-panels.png`；9个自启进程全部退出。Diff在0.65秒采样仍为加载态，不能据此判通过或判卡死；后续独立真实Git补验5种状态通过，发现并修复上述空白过滤500，另保留6张修后截图。组件空态与截图数量也不等于完整Codex逐像素配对。
- 老 `audit-ui-alignment.mjs` 的入口文件名与 CSP 断言落后于 Vite 多入口及 WASM 策略；本批修正入口/CSP、准确文案、RollingNumber aria-label、仅最新错误详情及14px Hc2f断言，保留严格6px几何要求。真实 `full-app-final/` 通过重连、刷新、切会话、最终回复及两份草稿保留，后续终态429超时促成上述实际缺陷修复。`terminal-metadata-final/receipt.json` 的独立终态+重载专项已成功，但旧长脚本仍有“处理失败文本总数为零”的后续断言：实际此文字位于独立进度status，错误alert只有一条，已补追参考状态映射，确认该失败摘要不一致，见下方开放项。未删除该断言或声称完整长脚本通过。
- 整合构建、TypeScript、bundle budget、UI debt、协议同步、Agent边界、工具去重的结果随最终验收记录；large-files 是现有超50KB文件的警告，不是失败或本次新引入回归。

## 最终固定提交验收

共享工作树整合重跑654文件9553项通过后，其他任务继续编辑，因此另在项目内临时detached worktree固定 `7a02af40` 验收；该提交包含本批全部产品修复及上述三个并行提交。生产TypeScript/Vite构建、bundle budget、UI debt、协议/Agent边界/工具去重通过。large-files仅报告已有大文件警告。

首次独立检出测试因共享node_modules路径不在Vite允许目录而出现Denied ID；仅通过临时`vite.audit.config.ts`允许该依赖目录，未改产品配置/断言。前端探针234项先通过后重跑全套：**654文件、9556/9556通过，零失败/跳过**，见`frontend-snapshot-summary.json`及`frontend-snapshot-final-results.json`。后端初次两项真实Pyright测试因该检出未链接已有language-services依赖返回503；补齐已有依赖链接后该文件15/15通过。16个选定后端文件合计221个不同测试通过、26个环境变体跳过，无剩余失败，见`backend-snapshot-summary.json`。

共享任务分支后来继续产生 `c4f0124b`、`d2cfc754` 等编辑器偏好与LSP提交和未提交改动；它们晚于固定验收版本，保留在原分支，不混入本批验收结论。集成只快进到已验证的产品提交 `7a02af40` 加本次审计文档；在独立检出完成，不改正在开发的主工作树分支或其草稿。

## 继续待验的范围

1. 旧七组验收目标仍保留：Codex 同状态视觉配对、真实用户编辑准入/冷恢复、完整浏览器队列恢复、真实模型预测保存、指令/记忆/工具组合、跨平台原生交互、同负载性能对照。本批证据只能更新命中的子项。
2. 部分参考页面末级chunk不在当前本地包中；缺失素材与第一方云端/账号/设备能力不能靠自创界面或本地替代协议补齐。
3. [FE-PROCESS-FAILURE-SUMMARY-PARITY] 已证实、未修复：本地失败回合显示“处理失败”，而参考C4Sc.WW把failed/completed映射complete，AqC0.fW构造worked-for，G9sS.f在有完成时间时映射worked；只有本人interrupted分支显示stopped。纯失败无正文会走duration fallback或无摘要，也不生成failed文案。具体调用链见终态报告；不通过删除严格断言关单。新增逐页启动检查即使通过，也只证明页面加载和已执行交互，不证明每一控件所有状态的1:1。
4. 仍成立的编辑器/协议功能差距未被本批全部实现。保留逐条证据、实际优先级与范围，不能因测试通过把全清单勾完。

本地输出仅保存本次审计材料；产品文件按职责分配，独立复审见 [integration-review.md](integration-review.md)。不推送、不创建 PR，不修改 README，不触碰原聊天或用户未保存内容。
