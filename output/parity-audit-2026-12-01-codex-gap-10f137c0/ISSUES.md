# MiniCode 对照 Codex 源码、Codex 桌面端与 VS Code／Cursor 编辑器的差距审计

日期：2026-12-01。目录 `/Volumes/D/MiniCode`，分支 `desktop-updates`，基线 HEAD `10f137c0`。
对照来源：
- Codex Core 源码：`.tmp/codex-src/codex-rs`
- Codex 桌面端参考：`.tmp/codex-desktop-reference/readable/`
- 编辑器参考：VS Code / Cursor 开源编辑器标准交互

已与历史 663 条已关闭清单（`2026-11-25` 405 条 + `2026-11-27` 258 条）及今天刚修的 3 条缺陷（`631f90f5`、`79c08cbb`、`abf5cb09`）去重。同时核实 MiniCode **已具备**防休眠（`desktop/task-presence.js:58` `powerSaveBlocker`）、全局快捷键窗（`desktop/popout-window.js`）、全局听写快捷键（`desktop/dictation-hotkeys.js`）、外部代理记忆导入（`backend/services/external_agent_import.py`）、`rollout_budget`、`network_proxy`、`thread_section` 等能力，不重复提单。

本批共登记 **8 条已核实的真实差距**（1 条 P1、6 条 P2、1 条 P3），全部基于真实源码调用链核对：

## 一、Codex Core（`codex-rs`）后端差距（3 条）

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

## 二、Codex 桌面端交互差距（1 条）

- [ ] [FE-ASSISTANT-READ-ALOUD] [P3] 助手消息缺少 Read Aloud 朗读能力
  - Codex 参考：`.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js:18277, 18284`（`audio.read-aloud` / `read-aloud`）。
  - MiniCode 现状：前端已有语音听写与实时语音，但助手消息操作栏无 Read Aloud 朗读按钮与播放／停止状态管理。
  - 验收标准：在助手消息操作栏提供朗读入口，支持播放、停止与切换消息时自动停止前一条朗读，清理 Markdown 标记后朗读纯文本。

## 三、VS Code / Cursor 1:1 编辑器差距（4 条）

- [ ] [FE-EDITOR-SPLIT-GROUPS] [P1] 编辑器不支持 Split Editor（向右／向下拆分多编辑组与跨组拖放标签）
  - 参考：VS Code / Cursor 编辑器支持多 Editor Group（`Cmd+\` 向右拆分、向右/向下拆分菜单、跨组拖拽标签、各组独立激活文件与焦点边框）。
  - MiniCode 现状：`frontend/src.v2/panels/EditorPanel.tsx` 与 `stores/editor-slice.ts` 仅支持单一 `editorTabs` 列表与单一 `LazyMonacoEditor` 实例，无法在编辑区内并排打开和对照多个文件。
  - 验收标准：支持至少 2 组水平／垂直拆分编辑组，每组独立维护标签栏、激活文件与滚动/光标状态；支持 `Cmd+\` 与标签右键「向右拆分」，支持跨组拖拽标签，关闭组内最后一个标签时自动回收空组且不丢失脏缓冲。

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
