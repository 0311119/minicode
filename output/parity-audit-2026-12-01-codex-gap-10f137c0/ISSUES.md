# MiniCode 对照 Codex 源码、Codex 桌面端与 VS Code／Cursor 编辑器的差距审计

日期：2026-12-01。目录 `/Volumes/D/MiniCode`，分支 `desktop-updates`，基线 HEAD `10f137c0`。
对照来源：
- Codex Core 源码：`.tmp/codex-src/codex-rs`
- Codex 桌面端参考：`.tmp/codex-desktop-reference/readable/`
- 编辑器参考：VS Code / Cursor 开源编辑器标准交互

已与历史 663 条已关闭清单（`2026-11-25` 405 条 + `2026-11-27` 258 条）及今天刚修的 3 条缺陷（`631f90f5`、`79c08cbb`、`abf5cb09`）去重。同时核实 MiniCode **已具备**以下能力，不重复提单：防休眠（`desktop/task-presence.js:58` `powerSaveBlocker`）、全局快捷键窗（`desktop/popout-window.js`）、全局听写快捷键（`desktop/dictation-hotkeys.js`）、Electron 深链/托盘/原生菜单/多窗口（`desktop/main.js`）、外部代理记忆导入（`backend/services/external_agent_import.py`）、`rollout_budget`、`network_proxy`、`backend/network/approval.py` 网络交互审批、`backend/conversations/compression.py` zstd 压缩、`backend/realtime/transport.py` WebRTC、`backend/agent/prompt_cache.py` `tool_delta`、`thread_section`、`approveGuardianDeniedAction`（`backend/ws/handlers/guardian.py`）、MCP OAuth 与 `mcp_tool_list_changed`（`backend/mcp/manager.py`）、`SessionEnd` / `Interrupt` Hook（`backend/hooks/manager.py`、`interrupt.py`）、`mailbox_wake` 子智能体唤醒（`backend/agent/mailbox_delivery.py:829`）、`review/start` 代码审阅、`DiffAnnotations` 评论编辑删除、`WorkspaceSearchPanel` 包含/排除 glob 与替换预览、`Cmd+T` 项目符号 / `Cmd+Shift+O` 大纲、标签固定/拖拽排序/关闭其他与右侧、Minimap、Sticky Scroll、`Alt+Z` 自动换行、Format on Save、`Ctrl+G` 跳行与前进后退导航历史。

本清单共登记 **42 条已核实的真实差距**（6 条 P1、27 条 P2、9 条 P3），全部基于真实源码调用链核对：

## 一、Codex Core 与 App-Server 后端差距（11 条）

- [ ] [BE-NETWORK-PROXY-CREDENTIAL-MASKING] [P1] 沙箱网络代理缺少凭据掩码与出站注入（Credential Broker）
  - Codex 参考：`.tmp/codex-src/codex-rs/network-proxy/src/credential_broker.rs:48-65`（`CredentialBroker`、`CredentialMaskingFailureMode::Warn/Deny/Error`）与 `.tmp/codex-src/codex-rs/features/src/lib.rs`（`Feature::CredentialMasking`）。
  - MiniCode 现状：`backend/sandbox/policy.py` 与 `backend/environments/process.py` 仅配置基础 `network_proxy` 策略，无环境变量凭据占位替换（dummy env）与代理层按允许域名注入真实凭据的机制。
  - 验收标准：支持在启用 `network_proxy` 时将敏感凭据环境变量替换为受控占位符并在代理出站命中允许域名时动态注入；未掩码残留按 `warn`/`deny`/`error` 策略处理且不泄漏至模型上下文或子进程日志。

- [ ] [BE-APPLY-PATCH-STREAMING-PROGRESS] [P2] `apply_patch` 缺少流式增量解析与 `PatchApplyUpdated` 实时进度事件
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/tools/handlers/apply_patch.rs:79-135`（`ApplyPatchArgumentDiffConsumer`、`StreamingPatchParser::push_delta`、500ms 节流发送 `EventMsg::PatchApplyUpdated`）。
  - MiniCode 现状：`backend/tools/apply_patch.py` 与 `backend/tools/apply_patch_parser.py` 仅在工具参数完整返回后一次性解析，无流式增量解析器与实时文件/hunk 进度事件。
  - 验收标准：在 `apply_patch` 工具参数流式到达期间按节流间隔增量解析受影响文件与 unified diff 片段并推送至前端活动流；语法不完整时不中断流，最终完整解析与既有审批／执行链保持一致。

- [ ] [BE-MCP-CONNECTION-SHARING-AND-LAZY-STDIO] [P2] 本地 stdio MCP 缺少跨会话连接共享与基于缓存目录的延迟启动
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/session/mcp_runtime.rs:384-391`（`McpStartupPolicy::DeferCachedStdio` / `DeferCachedServers` 与 `tool_catalog_cache`）及 `.tmp/codex-src/codex-rs/core/src/config/mod.rs:2039`（`discover_local_stdio: Feature::McpConnectionSharing`）。
  - MiniCode 现状：`backend/mcp/manager.py`、`connections.py`、`executor_stdio.py` 在会话初始化时急切启动 stdio 子进程，未实现跨会话复用同配置 stdio 连接及基于 warm catalog 的按需延迟拉起。
  - 验收标准：支持按配置指纹安全共享符合条件的本地 stdio MCP 连接，并在存在 warm tool catalog 时延迟启动非必需 stdio 服务，直到工具实际被调用或显式刷新；隔离会话与权限边界保持独立。

- [ ] [BE-THREAD-INPLACE-ROLLBACK] [P2] 缺少 `thread/rollback` 多轮原地回滚协议与交互入口
  - Codex 参考：`.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js:10549, 11088, 11117`（`sendRequest("thread/rollback", { threadId, numTurns })`）。
  - MiniCode 现状：`backend/ws/handlers/conversation.py:5127`（`handle_context_fork`）仅支持分叉新建会话，缺少在当前会话原地回滚 `numTurns` 轮次并同步回退上下文账本、消息历史与 UI 视图的协议。
  - 验收标准：新增 `conversation.rollback`（或对齐 `thread/rollback`）协议与前端入口，支持原地回滚指定轮次，正确清理对应历史、token 账本、审批/队列状态并持久化快照；运行中回合拒绝或先安全中断。

- [ ] [BE-THREAD-BACKGROUND-TERMINALS-CLEAN] [P2] 缺少按会话一键清理后台终端进程的协议与入口（`thread/backgroundTerminals/clean`）
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/session/handlers.rs:66-68`（`clean_background_terminals`）及 `.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`（`sendRequest("thread/backgroundTerminals/clean", { threadId })`）。
  - MiniCode 现状：`backend/app_server/service.py` 与 `backend/ws/` 无 `thread/backgroundTerminals/clean` 接口，前端会话栏/终端区也缺少一键清理当前会话残留后台执行进程的入口。
  - 验收标准：在 `app_server` 与 WS 协议中实现 `thread/backgroundTerminals/clean`，安全终止并回收该会话关联的全部后台终端进程，前端状态同步更新且不影响其他会话进程。

- [ ] [BE-APP-SERVER-FS-WATCH] [P2] App-Server 缺少 `fs/watch` / `fs/unwatch` 文件系统监听协议
  - Codex 参考：`.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`（`fs/watch`、`fs/unwatch`）与 `.tmp/codex-src/codex-rs/file-watcher`。
  - MiniCode 现状：`backend/app_server/service.py` 的 `AppServerService.bind()` 仅注册了 `fs/readFile`、`fs/writeFile`、`fs/getMetadata`、`fs/readDirectory`、`fs/createDirectory`、`fs/remove`，未实现文件监听与变更推送。
  - 验收标准：在 `AppServerService` 实现 `fs/watch` 与 `fs/unwatch`（支持防抖、路径校验与会话断连自动清理 watcher），文件变更时按协议推送通知。

- [ ] [BE-APP-SERVER-CONFIG-WRITE] [P2] App-Server 缺少 `config/value/write` 与 `config/batchWrite` 配置写入协议
  - Codex 参考：`.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`（`config/value/write`、`config/batchWrite`）与 `.tmp/codex-src/codex-rs/app-server`。
  - MiniCode 现状：`backend/app_server/service.py` 仅注册了只读的 `config/read`，未提供 `config/value/write` 与 `config/batchWrite`，外部/桌面 App-Server 客户端无法按协议原子写入或批量修改配置层。
  - 验收标准：在 `AppServerService` 实现 `config/value/write` 与 `config/batchWrite`，复用既有分层配置校验、原子写入与 `ConfigChange` Hook 触发机制。

- [ ] [BE-APP-SERVER-FUZZY-FILE-SEARCH-SESSION] [P2] App-Server 缺少增量模糊文件搜索会话协议（`fuzzyFileSearch/sessionStart` / `sessionUpdate` / `sessionStop`）
  - Codex 参考：`.tmp/codex-src/codex-rs/app-server/src/fuzzy_file_search.rs:21, 118`（`start_fuzzy_file_search_session`）与 `.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`（`fuzzyFileSearch/sessionStart`、`sessionUpdate`、`sessionStop`）。
  - MiniCode 现状：`backend/app_server/service.py` 未实现 `fuzzyFileSearch/*` 会话式增量搜索协议，大仓库下每次按键需重新触发全量文件搜索而非复用索引会话增量更新。
  - 验收标准：在 `AppServerService` 实现 `fuzzyFileSearch/sessionStart`、`sessionUpdate`、`sessionStop`，支持多根目录索引复用、查询防抖/取消与会话断连自动清理。

- [ ] [BE-THREAD-SEARCH-OCCURRENCES] [P3] 缺少会话内匹配项全量检索接口（`thread/searchOccurrences`）
  - Codex 参考：`.tmp/codex-src/codex-rs/app-server/src/request_processors/thread_processor.rs:956, 3456`（`thread_search_occurrences`）。
  - MiniCode 现状：`backend/app_server/service.py` 未实现 `thread/searchOccurrences`，外部客户端或长会话分页场景无法在未全量拉取时定位全部匹配项。
  - 验收标准：实现 `thread/searchOccurrences`，支持按关键字检索会话内全部匹配 turn/item 定位与上下文片段，并兼容分页与大小写选项。

- [ ] [BE-GUARDIAN-DENIAL-RECONSIDERATION] [P3] Guardian 自动审批拒绝前缺少单次重采样复审机制
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/guardian/review_session.rs:608-614`（`Feature::GuardianDenialReconsideration`、`DenialResample`）。
  - MiniCode 现状：Guardian 拒绝后仅支持用户事后手动批准（`approveGuardianDeniedAction`），缺少对误拒动作的同步单次重采样复审机制。
  - 验收标准：在配置开启 `guardian_denial_reconsideration` 时，同步 Guardian 首次判定拒绝前触发一次受预算限制的重采样复审，两次一致才最终发布拒绝结果并记录审阅轨迹。

- [ ] [BE-MARKETPLACE-UPGRADE] [P3] 插件市场缺少 `marketplace/upgrade` 升级与 App-Server 市场源管理接口
  - Codex 参考：`.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`（`marketplace/add`、`marketplace/remove`、`marketplace/upgrade`）。
  - MiniCode 现状：`backend/app_server/service.py` 仅暴露 `plugin/list`、`plugin/install`、`plugin/uninstall`，缺少 `marketplace/add`、`marketplace/remove` 与 `marketplace/upgrade` 市场索引升级能力。
  - 验收标准：支持刷新并升级已注册的 Git/远程插件市场索引与已安装插件版本，校验版本冲突与清单完整性，并在 `AppServerService` 暴露对应 RPC。

## 二、Agent Harness 核心运行时差距（8 条）

- [ ] [HARNESS-COMPACT-MODEL-FALLBACK] [P2] 上下文压缩失败时缺少自动回退当前模型的重试机制
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/compact_model_fallback.rs:10-20`（`should_retry_with_current_model`：会话切换模型后若沿用旧模型压缩失败且非取消/中断错误，自动回退当前模型重试压缩）。
  - MiniCode 现状：`backend/agent/compaction.py` 未实现压缩模型切换失败自动回退重试逻辑。
  - 验收标准：当会话切换模型后压缩尝试失败（排除用户取消、中断与不可重试配置错误）时，自动回退到当前模型执行一次压缩重试并记录遥测与恢复事件。

- [ ] [HARNESS-RETAIN-CLIENT-TOOL-OUTPUTS] [P2] 压缩上下文窗口时缺少对客户端标记工具输出的保留策略（`retain_client_tool_outputs`）
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/compact_retained_tool_outputs.rs:1-20`（`is_retained_tool_output`）与 `.tmp/codex-src/codex-rs/features/src/lib.rs`（`Feature::RetainClientToolOutputs`，默认开启）。
  - MiniCode 现状：`backend/agent/compaction.py` 与 `backend/agent/context.py` 未支持标记并在压缩时按预算完整保留 `client_authored` 工具输出。
  - 验收标准：支持标记 `client_authored` 具名工具输出，在上下文压缩时按共享历史 token 预算整段保留或整段丢弃，避免关键客户端注入上下文在压缩后丢失。

- [ ] [HARNESS-USER-SHELL-COMMAND] [P2] 缺少对话内直接执行用户 Shell 命令并注入上下文的能力（`thread/shellCommand` / `!cmd`）
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/user_shell_command.rs:11-20`（`user_shell_command_fragment`）及 `.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`（`thread/shellCommand`）。
  - MiniCode 现状：`backend/app_server/service.py`、`backend/ws/` 与前端 Composer 均不支持在对话中直接运行本地 Shell 命令并将命令、退出码与截断输出作为上下文片段注入模型历史（不消耗一轮 LLM 调用）。
  - 验收标准：新增 `thread/shellCommand`（及 WS/Composer `!cmd` 入口），在当前会话工作目录执行命令、实时流式回显输出，并将结构化命令结果写入会话历史供后续轮次引用。

- [ ] [HARNESS-COMMAND-SESSIONS-WORLD-STATE] [P2] Harness 缺少将活跃后台命令会话发布到增量世界状态（`command_sessions_world_state`）
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/session/world_state.rs:178`（`Feature::CommandSessionsWorldState`）。
  - MiniCode 现状：后端无 `command_sessions_world_state` 机制，模型无法在每轮增量世界状态中自动感知当前存活的后台命令/PTY 会话列表及状态，容易重复拉起或遗忘后台进程。
  - 验收标准：在世界状态增量快照中发布当前会话关联的存活后台命令会话（ID、命令摘要、运行状态与最近输出时间），在进程启动/退出时按 delta 更新并控制上下文 token 开销。

- [ ] [HARNESS-SHELL-SNAPSHOT] [P2] 本地执行器不支持 Shell 快照（`shell_snapshot` 显式抛错，无法保留登录 Shell 环境／函数／别名）
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/shell_snapshot.rs` 与 `.tmp/codex-src/codex-rs/features/src/lib.rs`（`Feature::ShellSnapshot`，默认开启）。
  - MiniCode 现状：`backend/workspace/executor_local.py:363-364` 直接 `raise ExecutorProtocolError("local executor shell snapshots are not supported")`，且 `_info()` 第 434 行返回 `shellSnapshotV2: False`。
  - 验收标准：实现本地执行器 Shell 快照捕获、策略过滤与复用机制（兼容 zsh/bash），在不泄漏敏感环境变量的前提下加速命令启动并保持用户登录 Shell 环境一致。

- [ ] [HARNESS-DEFERRED-EXECUTOR-WAIT-FOR-ENV] [P2] 缺少延迟执行器启动与 `wait_for_environment` 内置工具
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/tools/handlers/wait_for_environment.rs:1-25` 与 `.tmp/codex-src/codex-rs/features/src/lib.rs`（`Feature::DeferredExecutor`）。
  - MiniCode 现状：后端无 `deferred_executor` 与 `wait_for_environment` 工具，当远端/容器执行环境尚在启动中时无法先开始回合并让模型按需等待环境就绪。
  - 验收标准：支持在选定执行环境处于 `starting` 状态时允许回合启动并在 `<environment_context>` 标注状态，向模型暴露 `wait_for_environment` 工具按需等待环境就绪或降级继续。

- [ ] [HARNESS-SKILL-CATALOG-DELTAS] [P3] Harness 缺少会话内技能目录增量同步（`skill_catalog_deltas`）
  - Codex 参考：`.tmp/codex-src/codex-rs/core/src/session/mod.rs:4406`（`Feature::SkillCatalogDeltas`）。
  - MiniCode 现状：会话进行中新增或编辑技能文件后，缺少在累计上下文预算内以增量 delta 方式向模型通报技能目录变更的机制。
  - 验收标准：实现技能目录变更检测与预算受限的增量 delta 注入，使会话运行中新增/修改的技能无需重启会话即可被模型感知。

- [ ] [HARNESS-RETAIN-CLIENT-DEVELOPER-MESSAGES] [P3] 上下文压缩缺少保留客户端注入 `developer` 消息的策略（`retain_client_developer_messages`）
  - Codex 参考：`.tmp/codex-src/codex-rs/features/src/lib.rs`（`Feature::RetainClientDeveloperMessages`）。
  - MiniCode 现状：`backend/agent/compaction.py` 与 `backend/agent/context.py` 未实现跨压缩窗口保留客户端注入的 `developer` 消息。
  - 验收标准：支持在上下文压缩时识别并按预算保留客户端注入的 `developer` 级指令消息，防止多轮压缩后丢失宿主应用约束。

## 三、Codex 桌面端交互差距（1 条）

- [ ] [FE-ASSISTANT-READ-ALOUD] [P3] 助手消息缺少 Read Aloud 朗读能力
  - Codex 参考：`.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js:18277, 18284`（`audio.read-aloud` / `read-aloud`）。
  - MiniCode 现状：前端已有语音听写与实时语音，但助手消息操作栏无 Read Aloud 朗读按钮与播放／停止状态管理。
  - 验收标准：在助手消息操作栏提供朗读入口，支持播放、停止与切换消息时自动停止前一条朗读，清理 Markdown 标记后朗读纯文本。

## 四、VS Code / Cursor 1:1 编辑器与工作台差距（22 条）

- [ ] [FE-EDITOR-SPLIT-GROUPS] [P1] 编辑器不支持 Split Editor（向右／向下拆分多编辑组与跨组拖放标签）
  - 参考：VS Code / Cursor 编辑器支持多 Editor Group（`Cmd+\` 向右拆分、向右/向下拆分菜单、跨组拖拽标签、各组独立激活文件与焦点边框）。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx` 与 `stores/editor-slice.ts` 仅支持单一 `editorTabs` 列表与单一 `LazyMonacoEditor` 实例，无法在编辑区内并排打开和对照多个文件。
  - 验收标准：支持至少 2 组水平／垂直拆分编辑组，每组独立维护标签栏、激活文件与滚动/光标状态；支持 `Cmd+\` 与标签右键「向右拆分」，支持跨组拖拽标签，关闭组内最后一个标签时自动回收空组且不丢失脏缓冲。

- [ ] [FE-EDITOR-INLINE-AI-EDIT] [P1] 编辑器缺少 Cursor 风格的 `Cmd+K` 原地行内 AI 编辑与行内 Diff 审阅
  - 参考：Cursor / VS Code 支持在编辑器光标处（无选区可生成）或选区上按 `Cmd+K` 弹出原地悬浮输入框，流式生成行内 Diff 并原地 Accept / Reject / Follow-up。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx:1668-1670` 的 `Mod+K` 仅在 `hasActiveSelection` 时生效，且仅触发 `askAboutSelection` 跳转到 `SideChatPanel`，无法原地生成/改写代码并实时行内审阅。
  - 验收标准：支持在 Monaco 编辑器内按 `Cmd+K`（有无选区均可）打开行内悬浮提示条，流式生成针对当前光标/选区的编辑补丁并在编辑器内原地高亮 Diff，支持一键 Accept / Reject 与重新生成；保留将选区发送到侧边对话的独立入口。

- [ ] [FE-EDITOR-LSP-CODE-ACTIONS] [P1] 编辑器内缺少 LSP / TS 快速修复与重构灯泡菜单（`Cmd+.` Code Actions）
  - 参考：VS Code / Cursor 在编辑器诊断波浪线或光标处提供灯泡图标与 `Cmd+.` Quick Fix / Refactor 菜单（自动导入、移除未使用变量、提取函数等）。
  - MiniCode 现状：`frontend/src.v2/panels/editorLanguageClient.ts:272-331` 未注册 `registerCodeActionProvider`，`backend/tools/lsp_tools.py` 也未暴露 `codeAction`；现有 `ProblemsPanel.tsx:66` 的快速修复仅限底部 Problems 面板的 TS 诊断。
  - 验收标准：在 `editorLanguageClient.ts` 注册 `registerCodeActionProvider`（接入 TS Worker 与后端 LSP `textDocument/codeAction`），编辑器内显示灯泡与 `Cmd+.` 快速修复/重构列表，应用后正确更新缓冲区并支持单步撤销。

- [ ] [FE-TERMINAL-SEARCH-AND-LINKS] [P1] 集成终端缺少 `Cmd+F` 搜索与可点击 URL／`file:line:col` 跳转编辑器
  - 参考：VS Code / Cursor 集成终端内置搜索栏（`Cmd+F` 高亮与上下跳转）及链接检测（点击 URL 打开、点击 `path/to/file.ts:42:10` 直接在编辑器打开并定位行列）。
  - MiniCode 现状：`frontend/package.json` 仅安装了 `@xterm/xterm` 与 `@xterm/addon-fit`；`frontend/src.v2/panels/TerminalPanel.tsx:271, 1024-1025` 仅加载 `FitAddon`，无 `@xterm/addon-search`、`@xterm/addon-web-links` 或自定义 `registerLinkProvider`。
  - 验收标准：集成终端支持 `Cmd+F` 搜索（大小写/正则/全词、上下匹配跳转）以及 URL 与工作区 `file:line(:col)` 链接识别，点击工作区路径直接调用 `openEditorFile` 跳转到对应文件与行列。

- [ ] [FE-EDITOR-GIT-GUTTER-DECORATIONS] [P1] 编辑器行号槽缺少 VS Code 风格的实时 Git 改动色条与点击行内 Peek／撤销 Hunk
  - 参考：VS Code / Cursor 在编辑器行号槽（gutter）实时显示新增（绿条）、修改（蓝条）、删除（红三角）标记，点击标记可原地弹出内联 Diff Peek 并支持单 Hunk 还原或暂存。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx` 未对当前打开文件的 Git 改动渲染 `linesDecorationsClassName` 行号槽装饰，也无点击行号槽原地 Peek / Revert Hunk 交互。
  - 验收标准：在 Monaco 编辑器行号槽实时渲染当前缓冲区的 Git 增删改色条（随编辑增量更新），点击色条原地弹出内联 Diff Peek 并支持单 Hunk 还原/暂存。

- [ ] [FE-FILE-TREE-INLINE-CREATE-RENAME] [P2] 文件树新建文件／文件夹与重命名使用模态弹窗，未对齐 VS Code 行内输入
  - 参考：VS Code / Cursor Explorer 在目标目录或目标行内直接渲染内联输入框（Enter 确认、Esc 取消、失焦确认、实时路径合法性与重名校验）。
  - MiniCode 现状：`frontend/src.v2/shell/FileTree.tsx:543, 563` 与 `FileTreeContextMenu.tsx:77, 138` 均调用 `DialogService.showPrompt` 模态弹窗。
  - 验收标准：新建文件、新建文件夹与重命名改为文件树行内输入（自动展开父目录并聚焦，重命名默认选中不含扩展名的文件名主干）；保留既有工作区切换保护、非法路径拦截与新建文本文件自动打开非预览标签的行为。

- [ ] [FE-EDITOR-STATUSBAR-INDENT-ENCODING-EOL] [P2] 编辑器状态栏缺少缩进、编码与行尾符状态及快速切换
  - 参考：VS Code / Cursor 编辑器状态栏固定提供可点击的 `Spaces: N` / `Tab Size`、`UTF-8`、`LF` / `CRLF` 与行列号、语言模式。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx:2037-2133` 状态栏未显示缩进模式、文件编码与行尾符，也无快速切换控件。
  - 验收标准：状态栏展示当前缓冲区的缩进（如 `Spaces: 2` / `Tabs: 4`）、编码（如 `UTF-8`）与真实模型 EOL（`LF` / `CRLF`）；点击缩进可切换空格/制表符与宽度，点击 EOL 可在当前模型中转换行尾并正确标记 dirty。

- [ ] [FE-EDITOR-DIFF-TAB-IN-EDITOR-AREA] [P2] Git 差异对比无法作为 Diff 标签页在主编辑区打开并直接编辑
  - 参考：VS Code / Cursor 在主编辑区以 `DiffEditor` 标签页展示文件改动，支持并排／内联切换且右侧工作区文件可直接编辑保存。
  - MiniCode 现状：`frontend/src.v2/components/MonacoDiffView.tsx` 仅用于只读审查／搜索替换预览；`EditorPanel.tsx:1363` 的 `openActiveFileDiff` 会跳到右侧 `diff` 面板，无法在主编辑区标签栏中以可编辑 Diff 形式打开。
  - 验收标准：支持在主编辑区以 Diff 标签页打开工作区 Git 改动，左侧只读显示基线版本、右侧复用当前编辑区模型支持实时编辑与 `Cmd+S` 保存，支持并排／内联视图切换。

- [ ] [FE-TERMINAL-SPLIT-PANES] [P2] 集成终端不支持同标签页内分屏（Split Terminal）
  - 参考：VS Code / Cursor 集成终端支持在同一终端视图内拆分多个并排 PTY 面板，支持拖拽调整宽度与独立关闭。
  - MiniCode 现状：`frontend/src.v2/panels/TerminalPanel.tsx` 仅支持单终端标签切换，无同一视图内并排拆分多 PTY 面板能力。
  - 验收标准：支持在当前终端标签内拆分至少 2 个并排 PTY 面板，支持拖拽分隔条调宽、独立焦点边框与单独关闭单个拆分面板。

- [ ] [FE-EDITOR-AUTO-SAVE] [P2] 编辑器缺少 Auto Save（延迟自动保存／失焦自动保存）设置与机制
  - 参考：VS Code / Cursor 提供 `files.autoSave`（`off` / `afterDelay` / `onFocusChange` / `onWindowChange`）及 `autoSaveDelay`。
  - MiniCode 现状：`frontend/src.v2/overlays/EditorPreferencesSettings.tsx` 与 `EditorPanel.tsx` 仅有崩溃草稿恢复，无自动保存开关、模式与延迟落盘逻辑。
  - 验收标准：在编辑器偏好设置中新增自动保存模式（关闭／延迟自动保存／切出焦点时保存）及延迟毫秒配置；自动保存复用既有 `saveTab` 并发保护与磁盘冲突检测（冲突时不静默覆盖）。

- [ ] [FE-EDITOR-REOPEN-CLOSED-TAB] [P2] 编辑器缺少 `Cmd+Shift+T` 重新打开最近关闭标签页的历史栈
  - 参考：VS Code / Cursor 按工作区维护已关闭标签历史栈，按 `Cmd+Shift+T` 依次恢复最近关闭的文件及阅读位置。
  - MiniCode 现状：`frontend/src.v2/stores/editor-slice.ts` 与 `EditorPanel.tsx` 关闭标签后直接移除，未维护 `closedEditorTabs` 历史栈与恢复快捷键。
  - 验收标准：按工作区记录最近关闭的标签页列表（去重且上限可控），支持 `Cmd+Shift+T` 及命令面板「重新打开已关闭的编辑器」按 LIFO 顺序恢复并还原视图状态。

- [ ] [FE-FILE-TREE-DRAG-DROP-AND-CLIPBOARD] [P2] 文件树缺少拖拽移动、剪切／复制／粘贴、复制相对路径及「全部折叠／定位当前文件」
  - 参考：VS Code / Cursor Explorer 支持拖拽移动文件/目录、剪切/复制/粘贴/复制相对路径，以及工具栏「全部折叠」和「定位当前打开文件」。
  - MiniCode 现状：`frontend/src.v2/shell/FileTreeNode.tsx` 无拖拽移动（`draggable`/`onDrop`）；`FileTreeContextMenu.tsx:177-191` 缺少剪切/复制/粘贴与复制相对路径；`FileTree.tsx:713-723` 工具栏缺少「全部折叠」与「定位当前文件」按钮。
  - 验收标准：支持文件树内拖拽移动（含目标目录高亮、防循环拖入自身子目录与编辑器打开路径同步更新）、右键与快捷键剪切/复制/粘贴及「复制相对路径」，并在文件树顶部提供「全部折叠」与「定位当前文件」操作。

- [ ] [FE-GIT-STASH-AND-AMEND] [P2] Git 面板缺少 Stash（贮藏／弹出／应用／删除）与 Commit Amend（修改上次提交）能力
  - 参考：VS Code / Cursor 源代码管理面板提供完整的 Stash 管理与「修改上次提交（Amend）」操作。
  - MiniCode 现状：`backend/` 仅在内部权限检查与 worktree 交接逻辑中提及 `git stash`，无面向用户的 Git Stash API/UI；`frontend/src.v2/panels/GitPanel.tsx` 与 `GitDelivery.tsx` 亦无 Stash 管理与 Commit `--amend` 入口。
  - 验收标准：新增安全的 Git Stash（list/push/pop/apply/drop）与 Commit Amend 前后端支持，并正确处理未提交冲突与只读/隔离 worktree 边界。

- [ ] [FE-EDITOR-DETECT-INDENTATION-AND-LINKED-EDITING] [P2] 编辑器硬编码禁用自动检测文件缩进（`detectIndentation: false`）且未启用 HTML/JSX 联动标签编辑
  - 参考：VS Code / Cursor 默认开启 `editor.detectIndentation`（按文件真实缩进自动适配空格/Tab 宽度，避免整文件缩进污染 Diff）及 `editor.linkedEditing`（修改 HTML/XML/JSX 开始标签时自动同步闭合标签）。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx:1977` 硬编码 `detectIndentation: false`，打开与全局 `tabSize`/`insertSpaces` 不同的文件会强制覆盖缩进设置；且未启用 `linkedEditing`。
  - 验收标准：默认开启或提供可配置的 `detectIndentation`（与状态栏缩进显示同步），并在编辑器偏好与 Monaco 选项中支持 `linkedEditing`。

- [ ] [FE-QUICK-OPEN-VSCODE-PREFIXES] [P2] 快速打开（`Cmd+P`）不支持 VS Code 前缀路由（`>` 命令、`@` 文件符号、`#` 项目符号、`:行号` 跳转）
  - 参考：VS Code / Cursor 的 `Cmd+P` Quick Open 支持输入 `>` 切命令面板、`@` 跳当前文件符号、`#` 搜工作区符号、`:42` 跳当前文件第 42 行以及 `file.ts:42` 打开文件并定位行号。
  - MiniCode 现状：`frontend/src.v2/overlays/QuickOpen.tsx:58-150` 仅将输入作为纯文件名搜索，不支持 `>` / `@` / `#` / `:` 前缀路由与 `path:line` 跳转。
  - 验收标准：在 `QuickOpen.tsx` 中支持 `>`（命令面板）、`@`（当前文件大纲符号）、`#`（项目符号）、`:line[:col]`（当前文件跳行）及 `query:line`（打开匹配文件并跳转到指定行）。

- [ ] [FE-EDITOR-LSP-INLAY-HINTS-AND-SEMANTIC-TOKENS] [P2] 编辑器缺少 LSP／TS 语义高亮、Inlay Hints（参数名／推断类型内联提示）与符号高亮／类型定义跳转
  - 参考：VS Code / Cursor 通过 Monaco 注册 `DocumentSemanticTokensProvider`、`InlayHintsProvider`、`DocumentHighlightProvider`、`TypeDefinitionProvider`、`ImplementationProvider` 提供语义级着色、行内参数/类型提示与同名符号高亮。
  - MiniCode 现状：`frontend/src.v2/panels/editorLanguageClient.ts` 与 `monacoLanguageServices.ts` 未注册上述任何 Provider。
  - 验收标准：接入 TS Worker 与后端 LSP 的 semantic tokens、inlay hints、document highlight 与 type/implementation definition，并在编辑器偏好设置中提供 Inlay Hints 开关。

- [ ] [FE-EDITOR-STATUSBAR-PROBLEMS-BADGE] [P2] 编辑器状态栏缺少可点击的错误／警告诊断计数徽标（`⊗ E ⚠ W`）
  - 参考：VS Code / Cursor 状态栏常驻显示当前工作区/文件的错误与警告数量，点击直接展开并聚焦底部 Problems 面板。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx` 状态栏未订阅 `workspaceProblems`，无错误/警告计数徽标与一键跳转 Problems 面板的入口。
  - 验收标准：在编辑器状态栏展示实时错误与警告计数（区分全局/当前文件），点击直接打开并聚焦底部 `problems` 面板。

- [ ] [FE-BROWSER-DEVTOOLS-TOGGLE] [P2] 内置浏览器面板缺少打开／切换开发者工具（DevTools）入口
  - 参考：VS Code Simple Browser / Cursor 内置浏览器支持一键打开页面 DevTools 检查 DOM、Console 与 Network。
  - MiniCode 现状：`desktop/embedded-browser-manager.js:131` 仅检测 `isDevToolsOpened()` 防止与 CDP 调试器冲突，未向用户暴露 `openDevTools` / `toggleDevTools`；`BrowserPanel.tsx` 与 `BrowserPageActions.tsx` 也无 DevTools 入口。
  - 验收标准：在桌面端内置浏览器页头/更多菜单提供「打开开发者工具」入口，妥善处理与 CDP 自动化代理的独占冲突提示。

- [ ] [FE-COMPOSER-WORKBENCH-CONTEXT-MENTIONS] [P2] 对话输入框 `@` 引用缺少 Cursor 风格的 `@git` / `@problems` / `@terminal` 工作台上下文源
  - 参考：Cursor / VS Code Chat 在输入框输入 `@` 可直接引用 `@git`（当前改动/最近提交）、`@problems`（当前代码诊断）与 `@terminal`（终端最近输出）。
  - MiniCode 现状：`frontend/src.v2/composer/Composer.tsx` 与 `MenuOverlay.tsx` 的 `@` 引用仅支持文件/文件夹、`skill`、`plugin`、`conversation`、`url`、`diff_comment`、`browser_annotation`，不支持 `@git`、`@problems`、`@terminal`。
  - 验收标准：在 Composer `@` 补全菜单中新增 `@git`、`@problems` 与 `@terminal` 结构化上下文引用并支持在回合前安全截断注入。

- [ ] [FE-EDITOR-BREADCRUMBS-SYMBOLS] [P3] 编辑器面包屑缺少当前光标所在的 AST 符号层级与下拉跳转
  - 参考：VS Code / Cursor 面包屑在文件名右侧追加当前光标所在符号链（如 `EditorPanel > mountTextSurface > syncSelection`），点击可展开同级符号树并跳转。
  - MiniCode 现状：`frontend/src.v2/panels/EditorBreadcrumbs.tsx:44-47` 仅展示相对文件路径段，未接入 Monaco `DocumentSymbol`。
  - 验收标准：在代码文件面包屑末尾追加当前光标对应的文档符号层级（随光标移动节流更新），点击符号段弹出同级/子级符号列表并支持点击或键盘跳转定位。

- [ ] [FE-EDITOR-GIT-BLAME] [P3] 编辑器缺少行内 Git Blame 注解与提交悬浮详情
  - 参考：VS Code / Cursor 在编辑器当前行尾提供轻量 Git Blame 注解（作者、相对时间、提交摘要）及悬浮查看完整 commit 信息。
  - MiniCode 现状：前后端均无 `git blame` 接口与编辑器内 Blame 装饰。
  - 验收标准：支持按需读取当前文件 `git blame`（缓存并随保存/分支切换失效），在当前光标行尾显示可关闭的轻量 Blame 注解与悬浮详情。

- [ ] [FE-EDITOR-MULTI-ROOT-AND-MD-SPLIT-PREVIEW] [P3] 工作台缺少多根工作区（Multi-Root Workspace）与 Markdown 左右分屏实时预览
  - 参考：VS Code / Cursor 支持单窗口添加多个项目根目录（Multi-Root Explorer）以及 Markdown 源码与渲染预览左右联动分屏（`Cmd+K V`）。
  - MiniCode 现状：前端全局仅支持单一 `workingDirectory`（无 `workspaceFolders` 多根模型）；Markdown 仅支持单一 `LiveMarkdownEditor` 视图，无源码/预览并排同步滚动模式。
  - 验收标准：支持 Markdown 编辑器一键切换「源码 + 预览左右联动分屏」，并支持多根工作区文件夹挂载（Explorer 多根分组与跨根搜索）。
