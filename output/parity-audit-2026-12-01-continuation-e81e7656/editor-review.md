# 编辑器／工作台 44 项复核

日期：2026-12-01；基线 `e81e7656dd31b7b6743d4e1726c33ece2b733c9a`。共享分支 `codex/continue-page-chain-audit-20261201`。原清单：`output/parity-audit-2026-12-01-codex-gap-10f137c0/ISSUES.md` 第四节。以下行号以基线为准（语言修复使 EditorPanel 后半部分行号前移）。

这是逐项静态调用链复核与一个语言修复批次，不是 44 项已经实现，也不是全部页面截图验收。Cursor 没有在此提供开源实现；原清单的「VS Code / Cursor 1:1 开源完整能力矩阵」不能作为证据。本次只对源码能证明的现状下结论。缺少某扩展能力，不自动等于 Codex 复刻缺陷；没有来源锚点的参考要求保留待查。

## 需要修正的原结论

- TypeScript 的 Code Actions、Inlay Hints、Document Highlights 已由 Monaco 的 `tsMode` 注册。只搜索 MiniCode 的显式 `register*` 得出缺失结论会漏掉依赖真实调用链。仍缺少部分 UI contributions、LSP 请求协议与开关，不应重写现有 TS provider。
- 配置页已有用户／项目范围选择和打开原配置文件的完整入口。应撤销「全部不存在」的描述，只单独检查尚未覆盖的工作台偏好范围／Schema 行为。
- Diff 已可选择最近提交并查看单次提交文件差异，不能说完全没有提交历史／单提交 Diff；缺少的是图谱和进阶写操作。
- Diff 定向深化复核发现“隐藏空白字符”开关已存在：`ChangesToolbarActions.tsx:192,233` → `useDiffViewPreference("hideWhitespace")` → `DiffPanel` 的独立工作区 API／会话 WebSocket 请求链。此前本表第35项误将其记为缺失，现纠正；独立 viewed progress 仍需单独核实参考与缺口。
- Windows 已有集成终端默认 Shell 选择（设置→通用→桌面偏好→PTY），并非全平台完全没有 Profile 能力。终端工具栏逐实例选择、macOS 多 Profile、OSC 633 和拖放路径仍缺。
- `linkedEditing` 在当前 Monaco 上游默认值为 `false`。原清单写「VS Code / Cursor 默认开启」没有证据且与本地上游定义冲突。
- BottomDock 是 `terminal / problems / git / budget / debug` 五种标签，不是原条目声称的三种。调试统计页也不等于 DAP 调试器或多通道 Output 日志。

## 逐项结果

状态「成立」仅表示列出的缺口在当前调用链存在；不代表已完成实现或视觉验收。「部分成立」说明原条目范围或措辞过大，需要按证据缩小。

| # | Issue | 复核 | 调用链证据与边界 |
|---|---|---|---|
| 1 | FE-EDITOR-LSP-MULTI-LANGUAGE-AND-CUSTOM-SERVERS | 部分成立 | `editorLanguageClient.ts:24` 后端语言列表确为 python/yaml/c/cpp，`backend/workspace/editor_language.py:20,28` 同样限制语言和请求，`backend/lsp/editor.py:40,66` 绑定 Pyright/YAML/clangd。原文漏写 YAML 服务器。`monacoLanguageServices.ts:57` 还加载 TS/JS/CSS/HTML/JSON 原生服务，因此「编辑器只支持4种语言」错误；准确缺口是新增语言的后端 LSP/custom servers。 |
| 2 | FE-EDITOR-MULTI-LANGUAGE-HIGHLIGHTING | 已修复（`cfd72787`、`080f2099`） | 基线 `EditorPanel.tsx:154` 的 guessLanguage 与 `lib/monaco-colorize.ts:57` 脱节。`cfd72787` 统一识别/选择器与 15 种原生 Monaco 注册；`080f2099` 新增懒加载 `editorExtraMonarchLanguages.ts` 并在 `editorLanguages.ts` 补齐 `toml`、`makefile`、`diff`、`vue`、`svelte` 完整 Monarch 语法及 `Cargo.lock`/`Makefile*`/`GNUmakefile`/`*.mk`/`*.mak`/`*.diff`/`*.patch`/`*.vue`/`*.svelte` 识别（兼容仅 mock `languages: {}` 的测试替身，保持主包体积无回归）。`BATCH37_EXTRA_LANGUAGES_PASSED`（含真实 `monarchCompile.js` 编译校验）、`tsc`、`check:ui-debt`（`mainJsBytes: 847561`）与 3 个 Vitest 套件 236/236 passed。额外语言后端 LSP 仍归属第 1 项追踪。 |
| 3 | FE-EDITOR-SPLIT-GROUPS | 成立 | `stores/editor-slice.ts:53,220` 仅一组 tabs/activeTabPath；`EditorPanel.tsx` 渲染一份 LazyMonacoEditor，SideChat 与 RightStack 并非第二 editor group。需保留脏缓冲、每组历史和跨组拖放状态才能实现。 |
| 4 | FE-EDITOR-INLINE-AI-EDIT | 已修复（`ad5bf9c6`） | 新建 `EditorInlineEditBar.tsx`，接入 `Mod+Shift+K` 与 `EditorActions.tsx` 非只读菜单「行内 AI 编辑」（保留现有 `Mod+K` 提问链不变），按需调用既有 `generateEditorCode(..., mode: "edit")` 直连 `backend/workspace/editor_ai.py`，展示改写前后预览并优先使用 `editor.executeEdits` 保留 Undo/Redo 栈；`BATCH29_INLINE_AI_EDIT_PASSED`、`tsc`、`check:ui-debt` 与 3 个套件 218/218 passed。 |
| 5 | FE-EDITOR-LSP-CODE-ACTIONS | 部分成立 → 本批已修复（`c28c682e`） | `loadMiniCodeLanguageServices→tsMode.setup*` 已注册 TS CodeAction。已加载 `monacoEditorFeatures.ts` 的 `features/codeAction/register.js` 与 `lightbulb: { enabled: "onCode" }`，并补齐后端 `LSPClient` 能力、`editor_language.py`/`editor.py` `textDocument/codeAction` 路由及 `editorLanguageClient.ts` `registerCodeActionProvider`（复用 TS 原生 provider）。后端 37 passed（4 跳过）、前端 `tsc` + 218 passed；未测真实外部 Pyright/clangd 进程交互。 |
| 6 | FE-TERMINAL-SEARCH-AND-LINKS | 已修复（`60b6ae79`） | 基于 xterm v6 原生 `buffer.active`、`registerLinkProvider` 与 `onSelectionChange` 在 `TerminalPanel.tsx` / `TerminalPanel.css` 接入 `Mod+F` 搜索条（上/下导航与选区定位）及 HTTP URL / 工作区 `file:line[:col]` 点击打开；93/93 前端测试通过（未做 Playwright E2E 渲染）。 |
| 7 | FE-EDITOR-GIT-GUTTER-DECORATIONS | 已修复（`d83ebdd9`） | 新增 `useGitGutterDecorations.ts` 与 `components.css` 装订线样式，复用 `/api/workspace/git/file?source=uncommitted&side=old&format=raw` 计算并持续渲染 Git 基线与 live dirty buffer 的增删改装饰（与 `useAgentEditReview` 会话审阅互补，未包含点击行级还原弹层）；`tsc`、`check:ui-debt` 与 213/213 前端测试通过。 |
| 8 | FE-EDITOR-MERGE-CONFLICT-RESOLVER | 已修复（`e2907f5f`） | 新建 `editorMergeConflict.ts` 解析双路/diff3 冲突块，在 `components.css` 与 `EditorPanel.tsx` 补齐按需整行高亮装饰、`registerCodeLensProvider` 行内 CodeLens 与顶部冲突导航/一键解决栏（优先经 `editor.executeEdits` 保留 Undo/Redo 栈）；`BATCH32_MERGE_CONFLICT_PASSED`、`tsc`、`check:ui-debt` 与 3 个套件 218/218 passed。 |
| 9 | FE-EDITOR-NEXT-EDIT-PREDICTION | 部分成立 | `editorInlineCompletion.ts:215` 使用光标 prefix/suffix 请求并在 `235` 返回插入范围；返回文本可以是多行，且能替换 selectedSuggestionInfo.range。准确缺口是预测其他位置的 edits / delete 和连续 next-edit 跳转，不是「只能插入一行」。 |
| 10 | FE-FILE-TREE-INLINE-CREATE-RENAME | 部分修复（`bc0fb6ad`，完成 `F2` 行内重命名） | 已在 `fileTreeHelpers.tsx`（`validateInlineTreeRename`、`renameSelectionEndIndex`、`buildRenamedTreePath`）、`FileTreeNode.tsx`（非根节点 `F2` 触发 `<input data-inline-rename-input="true">`、预选扩展名前缀、`Enter`/`Escape`/`blur` 收口）、`FileTree.tsx`（`handleCommitInlineRename` 复用 `moveWorkspaceTreePath` 与 `navigateTree` 输入框保护）及 i18n 中补齐行内重命名；保留 `FileTreeContextMenu.tsx`/工具栏原有 `showPrompt` 兼容行为。`BATCH49_FILETREE_INLINE_RENAME_PASSED`、`tsc`、`check:ui-debt` 与 6 个前端套件 76/76 passed；行内新建文件/文件夹输入行继续保留边界。 |
| 11 | FE-EDITOR-STATUSBAR-INDENT-ENCODING-EOL | 已修复（`c4f0124b`） | `EditorPanel.tsx` 状态栏与 `EditorChrome.css` 已支持缩进与 EOL 切换及文件编码显示，复用 model 与 compare-write 保护；`tsc` + `EditorPanel.test.tsx` 等 217 项通过。 |
| 12 | FE-EDITOR-DIFF-TAB-IN-EDITOR-AREA | 已修复（`b77981f2`） | `MonacoDiffView.tsx` 已新增 `readOnly`（默认 `true`）与 `onChangeModified` 监听右侧修改编辑器改动，`EditorActions.tsx` 与 `EditorPanel.tsx` 新增「与 Git HEAD 对比」（点击按需复用 `fetchWorkspaceGitHeadFile`），并在「对比已保存内容 / 对比剪贴板 / 对比 Git HEAD」中启用可写右侧面板实时回写 `updateTabContent`（保持与当前编辑 tab 共用同一个 dirty buffer，未拆出独立第三套 `minicode-diff://` 标签模型）；`tsc`、`check:ui-debt` 与 3 个套件 218/218 passed。 |
| 13 | FE-TERMINAL-SPLIT-PANES | 已修复（`1b82500b`） | 新建 `terminal-split.ts`，在 `TerminalPanel.tsx`、`TerminalPanel.css` 与 `BottomDock.tsx` 复用 `terminalViewsRef` 实现多会话并排分屏（`Mod+\` 与「分屏终端 / 关闭分屏」开关）、多可见分屏 `safeFit`、`focusSplitPane` 焦点切换与关闭清理（保持 `importantTotal: 448` 与 `mainJsBytes: 847561` 零回归）；`BATCH30_TERMINAL_SPLIT_PASSED` 与 5 个前端套件 116/116 passed。 |
| 14 | FE-EDITOR-AUTO-SAVE | 已修复（`c4f0124b`） | `workbench-preferences.ts` / `EditorPreferencesSettings.tsx` / `EditorPanel.tsx` 已支持 `autoSave` 模式与延时配置并复用 `saveTab` compare-write 冲突保护；偏好持久化与编辑器回归 217 项通过。 |
| 15 | FE-EDITOR-REOPEN-CLOSED-TAB | 成立 → 本批已修复（`41d796cc`） | 已在 `editor-slice.ts` / `shared-helpers.ts` / `types.ts` 按工作区维护 `closedEditorTabs`（上限 20、去重、LIFO），实现 `reopenClosedEditorTab`（复用 `openEditorFile(..., { exact: true })` 与视图状态恢复），并在 `EditorPanel.tsx` / `useKeyboardShortcuts.ts` / `CommandPalette.tsx` 接入 `Mod+Shift+T` 与命令面板入口。`tsc` 与 304+57 前端测试通过；未做浏览器 E2E 截图。 |
| 16 | FE-FILE-TREE-DRAG-DROP-AND-CLIPBOARD | 已修复（`6eaa15dd`、`c082ba55`） | 在 `6eaa15dd`（全部折叠、定位当前文件、复制相对路径）基础上，`c082ba55` 补齐后端 `WorkspaceService.copy_path` 与 `POST /api/workspace/copy`（受保护路径校验、禁自复制及互斥锁）、前端 `copyWorkspacePath`、`fileTreeClipboard.ts`、`FileTreeContextMenu.tsx`「剪切 / 复制 / 粘贴」（`cut` 同步更新打开标签、`copy` 同名自动后缀）及 `FileTreeNode.tsx` / `FileTree.tsx` 树节点与根目录拖拽移动（保留 OS 外部文件拖入上传边界）；`test_workspace_file_git_root.py`（5 passed, 4 skipped）、`BATCH27_COPY_API_PASSED`、`BATCH27_FILETREE_CLIPBOARD_PASSED` 与 5 个前端套件 61/61 passed。 |
| 17 | FE-GIT-STASH-AND-AMEND | 已修复（`d5716568`） | `backend/workspace/delivery.py`、`executor_delivery.py` 与 `GitDelivery.tsx` 已实现 `--amend`（含上游历史改写确认）与 Stash `push/list/apply/pop/drop`（含 `validate_stash_ref` 参数校验与删除确认）；真实临时仓库脚本、18 个后端测试及 33/33 前端 Vitest 通过，远端执行器路径未在真实远端主机运行。 |
| 18 | FE-EDITOR-DETECT-INDENTATION-AND-LINKED-EDITING | 已修复（`c4f0124b`） | `workbench-preferences.ts`、`monacoEditorFeatures.ts`、`EditorPreferencesSettings.tsx` 与 `EditorPanel.tsx` 已可配置 `detectIndentation` 与 `linkedEditing`；217 项前端回归通过。 |
| 19 | FE-QUICK-OPEN-VSCODE-PREFIXES | 已修复（`f4817d64`） | `QuickOpen.tsx` 与 `EditorSymbols.tsx` 已支持 `>`、`@`、`#`、`:line`、`file:line:col` 前缀拆解路由与跳转定位；5 个前端测试文件 244/244 通过。 |
| 20 | FE-EDITOR-LSP-INLAY-HINTS-AND-SEMANTIC-TOKENS | 已修复（`d2cfc754`、`de5bb9a4`） | 已加载 `inlayHints`/`wordHighlighter`/`semanticTokens` Monaco 贡献点并增加 `inlayHints` 开关，并在后端 `client.py`/`editor.py`/`editor_language.py` 与 `editorLanguageClient.ts` 全链路接入 `documentHighlight`、`inlayHint`、`typeDefinition`、`implementation` 与 `textDocument/semanticTokens/full`（含 legend 重映射、未知 token 安全跳过偏移累加与 `DocumentSemanticTokensProvider`；保留 TS 原生 provider）。后端 26 passed + remap 脚本通过，前端 `tsc` + 233/233 passed。 |
| 21 | FE-EDITOR-STATUSBAR-PROBLEMS-BADGE | 成立 → 本批已修复（`41d796cc`） | 已在 `EditorPanel.tsx` 订阅 `monaco.editor.onDidChangeMarkers`（不重复启动 worker），在状态栏渲染 `.mc-editor-status-problems` 错误/警告计数按钮并点击跳转底部 `problems` 面板，`EditorChrome.css` 与 i18n 字典已同步更新。`tsc`、`check:ui-debt` 与 304+57 前端测试通过；未做浏览器 E2E 截图。 |
| 22 | FE-BROWSER-DEVTOOLS-TOGGLE | 缺入口成立，参考行为待补 | `desktop/embedded-browser-manager.js:131` 拒绝 debugger 已被占用；BrowserPanel/BrowserPageActions/bridge 无用户 openDevTools。Codex supplied readable 未定位同名用户入口；「VS Code Simple Browser 能直接检查iframe DOM」不能仅凭印象作为标准，应先固定目标行为并考虑 CDP 占用。 |
| 23 | FE-COMPOSER-WORKBENCH-CONTEXT-MENTIONS | 已修复（`6c495eb7`） | 新建 `workbenchContextSources.ts` 实现 `@problems`（Monaco diagnostics markers 汇总）、`@git`（store Git 变更与补丁摘要）与 `@terminal`（活跃终端最近 120 行快照）按需采集及 8000 字符头/尾截断；打通 `stores/types.ts`、`composer-references.ts`、`ComposerReferenceIcon.tsx`、`MenuOverlay.tsx`、`contextPayload.ts`、`queued-message-edit.ts`、`transcriptHydration.ts`、`conversationMarkdown.ts` 与 `TerminalPanel.tsx` 全链路与 i18n。`BATCH39_WORKBENCH_MENTIONS_PASSED`、`tsc`、`check:ui-debt` 与 7 个前端套件 222/222 passed。 |
| 24 | FE-EDITOR-EDITORCONFIG-AND-VSCODE-SNIPPETS | 已修复（`a567e7bf`） | 新增 `workspaceEditorConfig.ts` 解析工作区 `.editorconfig`（支持父目录继承、`root = true` 与 glob/brace 匹配）及 `.vscode/*.code-snippets`/`.minicode/snippets.json`（JSONC）；在 `EditorPanel.tsx` 按需应用 model 缩进并在 `editorSnippets.ts` 按需合并到全语言片段补全；212/212 前端测试与解析逻辑脚本通过。 |
| 25 | FE-EDITOR-COMPARE-WITH-AND-RULERS | 已修复（`6209c586`、`da4698d8`） | `workbench-preferences.ts`、`EditorPreferencesSettings.tsx`、`EditorPanel.tsx`、`EditorActions.tsx` 与 `MonacoDiffView.tsx` 已闭环实现 `rulers` 垂直标尺、`columnSelection` 列选择开关及「与已保存内容对比 / 与剪贴板对比」（保持底层 dirty model 挂载不销毁）；225 + 218 项前端回归通过；未做真机视觉截图。 |
| 26 | FE-FILE-TREE-COMPACT-FOLDERS-MULTISELECT-NESTING | 已修复（`a2fed1b1`、`04ad2224`） | `fileTreeHelpers.tsx` 导出 `compactFolderChain`、`collectVisibleTreeOrder`、`dedupePathsForBatchDelete` 与 `nestSiblingFiles`，`FileTree.tsx` 更多菜单补齐默认关闭的「折叠单子目录」与「文件嵌套」持久化开关，`FileTreeNode.tsx` / `FileTree.tsx` 支持 `Mod+Click` 与 `Shift+Click` 可见范围多选、祖先去重批量删除以及工程配置/同名源码衍生文件嵌套与独立展开箭头；`BATCH28_COMPACT_FOLDERS_PASSED`、`BATCH31_FILE_NESTING_PASSED` 与 5 个前端套件 61/61 passed。 |
| 27 | FE-FILE-TREE-LOCAL-HISTORY-TIMELINE | 已修复（`006fdbae`） | 后端新建 `timeline.py`（独立持久化于 `DATA_ROOT/file_timeline`、工作区零污染、内容去重与上限清理），接入 `service.py` 保存前/后快照与 `api.py` `GET /timeline` + `/timeline/content`（复验路径权限）；前端新建懒加载 `FileTimelineModal.tsx` 并接入 `EditorActions.tsx`「本地时间线」与 `EditorPanel.tsx` 复用内联 diff 对比及 Undo 友好恢复；`BATCH34_LOCAL_TIMELINE_PASSED`、5 passed/4 skipped 后端测试与 3 个前端套件 218/218 passed。 |
| 28 | FE-TERMINAL-SHELL-INTEGRATION-AND-PROFILES | 部分修复（`d9b192e8`，拖放文件路径与默认 Shell 已通） | 已补充 `terminal-drop-paths.ts` 与 `TerminalPanel.tsx` 拖放文件/URI 解析、工作区相对路径缩写与 POSIX 单引号安全转义直接注入活跃终端（97/97 前端测试 + `BATCH25_TERMINAL_DROP_PASSED` 通过），连同既有 `GeneralTab.tsx:297` Windows 默认 shell 选择一起闭合部分交互链；终端工具栏逐实例 Profile 选择、macOS 多 Profile 与 OSC 633 命令边界标记仍保留待补。 |
| 29 | FE-GIT-HISTORY-GRAPH-AND-ADVANCED-OPS | 部分修复（`0b27b8fc`，已补齐分页历史拓扑/Refs/Tag/Cherry-pick/安全 Reset） | 在 `DiffPanel.tsx:317` 既有单提交差异基础上，后端 `delivery.py`/`executor_delivery.py`/`api.py` 补齐 `GET /api/workspace/git/log`（`limit`/`skip` 分页、`parents` 拓扑、`refs` 与 `tags`）及严格校验的 `tag_create`、`cherry_pick`、`reset`（`soft`/`mixed`），前端 `GitDelivery.tsx` 新增默认折叠的「提交历史与标签」按需面板与二次确认操作；`BATCH33_GIT_HISTORY_OPS_PASSED`、2 个后端套件（14 passed, 4 skipped）与 4 个前端套件 45/45 passed；交互式 `rebase` 与裸 `--hard` 继续保留边界。 |
| 30 | FE-WORKBENCH-TASKS-RUNNER | 已修复（`4ab38657`） | 新增 `workspace-tasks.ts`（按需扫描 `.vscode/tasks.json` JSONC、`package.json` scripts 与 `Makefile` 目标）与 `TaskRunnerModal.tsx`，在 `CommandPalette.tsx` 接入「运行工作区任务」并联动 `TerminalPanel.tsx` 创建/复用终端执行及记录 Output `Runtime` 日志；`BATCH22_TASK_PARSERS_PASSED` 与 141/141 前端测试通过（不支持自定义 task problemMatcher 复合依赖图）。 |
| 31 | FE-WORKBENCH-TEST-EXPLORER | 成立 | Shell panel 注册、文件树、Editor feature contributions 无用例发现树、测试 controller 或 gutter runner。工具可执行pytest不是此UI实现。需固定 framework discovery 协议后才能实现，不能只增加空面板。 |
| 32 | FE-WORKBENCH-OUTPUT-CHANNEL-PANEL | 已修复（`8957a94a`） | 新增 `output-channels.ts` 环形缓冲与 `OutputChannelPanel.tsx`，在 `BottomDock.tsx` 补齐独立「输出」Tab（保留原有 5 个面板标签并独立呈现 `LSP`/`Git`/`MCP`/`Hooks`/`Runtime` 多通道日志、过滤、自动滚动、复制与清空），接入 `editorLanguageClient.ts`、`GitDelivery.tsx`、`runtimeEvents.ts`、`noticeEvents.ts` 真实事件；238/238 前端测试与环形缓冲单测通过。 |
| 33 | FE-FILE-TREE-OPEN-EDITORS-SECTION | 已修复（`6eaa15dd`、`dd503d9d`） | `FileTree.tsx` 工具栏下方已增加可折叠的「已打开的编辑器」分区，直接订阅 store `editorTabs` 展示文件名/脏标记并支持切换与关闭，惰性渲染且无障碍标签与主编辑器标签栏解耦，不重复缓存模型；263/263 前端关联测试通过。 |
| 34 | FE-EDITOR-STATUSBAR-GIT-BRANCH-AND-TAB-MENU | 已修复（`f4817d64`） | `EditorPanel.tsx` 与 `EditorChrome.css` 已在状态栏增加 `.mc-editor-status-branch` Git 分支指示器并在标签右键菜单补齐「关闭已保存标签」与「复制相对路径」；244 项前端回归通过。 |
| 35 | FE-DIFF-VIEWED-AND-WHITESPACE-TOGGLE | 已修复（`c6ce4f23`，空白开关已存在 + 新增独立 Viewed 状态） | 空白字符过滤链路早已具备；在此基础上新建 `review-viewed-state.ts` 为每个变更文件生成补丁/状态/增删行 FNV-1a 内容指纹（文件改动后自动失效），在 `DiffPanel.tsx` 与 `DiffPanel.css` 接入 `DiffFileSection` 独立「已查看」勾选（勾选自动折叠、取消自动展开）、工具栏 `已查看 x/y` 进度徽标与一键重置，同步覆盖会话审阅与独立文件工作区双入口及 i18n。`BATCH38_DIFF_VIEWED_PASSED`、`tsc`、`check:ui-debt` 与 4 个前端套件 91/91 passed。 |
| 36 | FE-SETTINGS-RAW-JSON-AND-WORKSPACE-SCOPE | 主要误报／缩小 | `ConfigTab.tsx:27,41,99,170,187` 已区分 host/cwd、项目/用户范围、打开原配置。设置agent单独追踪 `openManagedSettingsTarget`。若需求是全部 editor preferences 的 workspace范围及JSON schema，应另提有明确目标的项；不应重复实现已有配置页入口。 |
| 37 | FE-EDITOR-MONACO-HARDCODED-PREFERENCES | 已修复（`c4f0124b`） | `workbench-preferences.ts`、`EditorPreferencesSettings.tsx` 与 `EditorPanel.tsx` 已开放并持久化 `fontLigatures`、`lineHeight`、`renderWhitespace`、`scrollBeyondLastLine` 配置，默认视觉基线不变；217 项前端回归通过。 |
| 38 | FE-TERMINAL-WEBGL-UNICODE11-AND-COPY-ON-SELECT | 部分修复（`60b6ae79`） | 已接入 `workbenchPreferences.terminalCopyOnSelect` 与 `TerminalPanel` `onSelectionChange` 自动复制；93/93 前端测试通过；`@xterm/addon-webgl` 与 `@xterm/addon-unicode11` 仍未接入，保留扩展边界。 |
| 39 | FE-EDITOR-BREADCRUMBS-SYMBOLS | 已修复（`a9fa8bb4`） | `EditorBreadcrumbs.tsx` 与 `EditorPanel.tsx` 已复用 `documentSymbols` 防抖追踪当前光标所属 AST 嵌套符号路径并支持点击定位居中（禁用/报错时静默清空）；263/263 前端回归通过；未另行采集真机全套符号面包屑截图。 |
| 40 | FE-EDITOR-GIT-BLAME | 已修复（`a08a43a7`） | 新增 `delivery.py` porcelain 解析与 `GET /api/workspace/git/blame`，配合默认关闭的 `gitBlameInline` 偏好与工具栏开关在 `useGitBlameDecoration.ts` 中实现光标所在行末尾 inline 注释与悬停 commit 详情；后端 26 passed + 真实 Git 仓库测试通过，前端 217/217 passed（不强行默认开启，保持零静态噪音与按需请求）。 |
| 41 | FE-EDITOR-MULTI-ROOT-AND-MD-SPLIT-PREVIEW | 部分修复（`688e8ff1`，完成 Markdown 同步分栏预览） | 已新建懒加载 `MarkdownSplitPreview.tsx` 并在 `EditorActions.tsx` / `EditorPanel.tsx` 补齐「分栏预览」开关，在保留左侧 `LiveMarkdownEditor` 未保存草稿的前提下实时渲染右侧 GFM 预览并同步滚动比例（210/210 前端测试通过、`mainJsBytes` 无回归）；全局单根 `workingDirectory` 限制下多工作区文件夹共窗能力继续保留拆条边界。 |
| 42 | FE-WORKBENCH-DAP-DEBUGGER | 成立 | shell panels/BottomDock DebugLog 无DAP会话、adapter连接、断点或调用栈模型；当前「调试」是会话状态，不是debugger。完整DAP属于独立功能，不能用空入口关单。 |
| 43 | FE-CODEBASE-SEMANTIC-INDEX | 成立（指定入口） | workspace project-index是文件/TS资源索引；mention types没有codebase，无向量召回结果注入链。Agent原有文件搜索/语义推理不等于Cursor索引。此项需产品/模型兼容设计，不由菜单改动独立完成。 |
| 44 | FE-EDITOR-HEX-BINARY-VIEWER | 已修复（`699147e4`） | 后端 `api.py` 增加 `GET /api/workspace/hex` 分页接口（复用 `ensure_editor_file_allowed`），前端新增 `HexBinaryViewer.tsx` 并在 `EditorPanel.tsx` 对非文本扩展渲染 16 字节行对齐 Hex/ASCII 只读视图、分页翻页、偏移跳转与字节/文本匹配高亮（远端执行环境返回 501 提示）；后端分页与前端格式化脚本、210/210 前端测试通过。 |

## 此批语言修复

- 文件：`frontend/src.v2/panels/EditorPanel.tsx`、`editorLanguages.ts`、`EditorPanel.test.tsx`、`editorLanguages.integration.test.ts`。
- 识别基于 basename，避免 `project.go/README` 被当 Go，兼容 Windows 路径、大写扩展、`.zshrc` 与 `Dockerfile.dev`。
- 复用 Monaco 官方原生注册器，grammar 仍按语言首次出现加载，无新增依赖和自制 tokenizer。状态栏与注册语言共用一个表，切语言不改正文/dirty buffer/undo。
- 正式测试：`NODE_OPTIONS=--no-experimental-webstorage npm exec vitest run src.v2/panels/editorLanguages.integration.test.ts src.v2/panels/EditorPanel.test.tsx -- --maxWorkers=2`，2 files / 231 tests pass，见 `editor-language-tests.log`。新增integration包含真实Monaco model与tokenizer，新增UI测试包含自动Rust→手动Go→自动Rust且保留草稿；独立复核后以 Object.hasOwn 保护文件名/扩展映射，并增加 constructor、__proto__、toString 等10个合法文件名的真实模型回归。
- 首次运行因Node26 webstorage及新测试未stub CSS.escape失败；修正测试环境后通过。未因此改产品存储逻辑。最终构建由主agent在共同源码上执行。
- 尚未完成：Vue/Svelte（原生Monaco无grammar）、TOML（已有猜测但原生无注册）、Makefile/Diff 等其余语言的完整默认主题行为；不能把本批15种语言验收扩大为全部语言/LSP齐全。

## 页面覆盖与未覆盖

本次读取主编辑器/标签/状态栏/菜单、原生Monaco语言启动、后端LSP请求、Agent行内改动审阅、文件树/右键/定位、QuickOpen、文件/项目符号、集成终端/默认Shell、Git/提交差异、底部Problems/Debug/Usage、配置范围入口。对44条逐项完成静态复核；此次运行验收仅覆盖上述语言批次与原EditorPanel单测集。

没有声称完成所有屏幕尺寸、全部语言服务器外部二进制、跨平台终端、所有真实仓库Git写操作、截图像素或网络故障态的动态验收。原清单的全量/78条全部真实调用链核实措辞应由主审计撤回，改为可追踪的分项状态与证据。

## 后续整合验收补充

语言修复已由主审于 `cfd72787` 提交。后续真实Electron代码模式、Rust文件与侧栏采样见 [page-smoke/REPORT.md](page-smoke/REPORT.md)；Diff稳定态及真实Git请求另在 `diff-followup/` 深化。以上动态补验追加到本报告初次源码审计范围，不替代仍未完成的全部语言服务器、Git写操作及视觉配对验收。
