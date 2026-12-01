# MiniCode 修复与独立验收记录：2026-12-01

承接 `output/parity-audit-2026-12-01-config-probe-0812290d/ISSUES.md` 与 `AGENTS.md`。目录 `/Volumes/D/MiniCode`，任务分支 `codex/local-issues-20261129`，基线 HEAD `0812290d18fa990e1b6ed7c8066195e338ef9da4`。旧清单（405＋258 条已勾选及 `2026-11-30`／`2026-12-01` 审计目录）均原样保留。

## 已修复并验证的产品缺陷（3/3）

- [x] [FE-FILE-TREE-CREATE-NOT-OPENED] [P2] 新建文本文件未接入已有编辑器打开链
  - 修复 commit：`631f90f5`（`frontend/src.v2/shell/fileTreeHelpers.tsx`、`FileTree.tsx`、`FileTreeContextMenu.tsx`、`FileTree.create-open.chain.test.tsx`）。
  - 验证范围：Vitest `FileTree.create-open.chain.test.tsx`、`FileTree.menu-editor.chain.test.tsx`、`FileTreeContextMenu.test.tsx`、`FileTree.test.tsx` 共 **56/56** 通过；覆盖工具栏新建、目录右键新建、保留非预览标签、后继单击预览不替换、新建文件夹／取消／写入失败不建标签，以及工作区或会话切换后迟到写入不抢占焦点／草稿。

- [x] [FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT] [P2] Q3／Q4 取消恢复与跨 owner 备份边界
  - 修复 commit：`79c08cbb`（`frontend/src.v2/composer/queued-message-edit.ts`、`queued-message-chain.test.tsx`）及本次补充 Q6 消费链验证。
  - 验证范围：Vitest `queued-message-chain.test.tsx` **29/29** 通过；覆盖 Q3 首次取消失败等待期新输入保护与重试成功保留新稿、普通编辑正控、Q4 `snapshotWorkbenchState`/`cloneConversationWorkbenchState` A→B 切换后等价快照恢复 A 备份与 diff comments 且 B 隔离、Q5 备份上传更新、Q6 引用与 diff 评论消费后恢复备份。

- [x] [BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY] [P2] typed 图片遗漏媒体大小恢复
  - 修复 commit：`abf5cb09`（`backend/llm/base.py`、`backend/agent/context.py`、`tests/test_typed_tool_media_size_recovery.py`）。
  - 验证范围：Pytest `test_typed_tool_media_size_recovery.py` + `test_anthropic_media_ownership.py` 共 **12/12** 通过；覆盖全部四种 typed 工具输出（`code_mode_output`、`mcp_output`、`history_notes_output`、`native_tool_output`）的 `strip_historical_media` 计数、wire 投影去除 `input_image` 与 `[media-size recovery]` 占位、保留 `call_id`/`is_error`/前后正文顺序、普通图片与 PDF、最新用户附件保护、重复恢复幂等、text-only 占位保持、模型切换／新回合／快照冷恢复原图恢复，以及 `try_error_withholding_recovery` 自动恢复不误入 `emergency_compact`。
  - 边界说明：本机沙箱无网络权限时 `asyncio.start_server("127.0.0.1", 0)` 返回 `PermissionError`，真实 loopback HTTP 400 端到端链路需在允许本地 loopback 绑定的环境中复跑。

## 独立验收任务进度（7 组，按真实可执行边界记录）

- [ ] [AUDIT-VISUAL-STATE-PARITY] [P2] 同状态视觉与交互对照
  - 本批验证：前端 `tsc -b`、`vite build`（隔离 outDir 已清理）、`check-bundle-budget.mjs`、`check-ui-debt.mjs`（`hardcodedMotionValues=0`、`brokenTransitionTokens=0`、`importantTotal=448/1034`、`mainJsBytes=847561/1280000`）全部通过。
  - 未闭合边界：Codex 原生 CUA 拒绝与同状态配对视觉截图仍受外部环境限制，不以 MiniCode 单方构建宣称 1:1 视觉闭合。

- [ ] [AUDIT-USER-EDIT-ADMISSION] [P2] 用户编辑真实准入、后继输入与冷恢复
  - 未闭合边界：真实公开 WS、timeout／断线／重连与冷恢复端到端需在线服务与浏览器环境，保持待验。

- [ ] [AUDIT-QUEUED-EDIT-CANCEL] [P2] 队列取消与备份消费链
  - 本批进展：`queued-message-chain.test.tsx` 已完整覆盖 Q1–Q6（含 Q3 重试保护、Q4 真实 `snapshotWorkbenchState` 跨 owner 恢复、Q5 上传更新、Q6 quote/diff comment 消费恢复）共 **29/29** 通过。
  - 未闭合边界：真实 Chromium 浏览器下的完整 Q4/Q5/Q6 交互验收待在可启动独立浏览器的环境中复跑。

- [ ] [AUDIT-PREDICTION-REPAIR-END-TO-END] [P2] 当前完整 App 多行预测与真实保存
  - 本批验证：`editorInlineCompletion.test.ts` **17/17** 通过。
  - 未闭合边界：完整桌面 App 启动、真实模型预测与磁盘 compare-write 串联仍待验。

- [ ] [AUDIT-INSTRUCTIONS-MEMORY-TOOLS] [P2] 指令／记忆及工具预算组合
  - 本批验证：四种 typed 工具图片媒体大小恢复与冷恢复 **12/12** 通过。
  - 未闭合边界：真实 loopback 下的 `CodeRuntime`/`QueryEngine` 与记忆 Phase2 汇总／撤权组合待在允许本地端口绑定与完整宿主依赖的环境中复验。

- [ ] [AUDIT-NATIVE-BROWSER-DESKTOP] [P2] 原生浏览器、焦点与平台边界
  - 本批验证：`desktop/pty-cleanup-regressions.test.js` **6/6** 通过（含真实 Unix PTY 进程组 `SIGTERM`→`SIGKILL` 清理）。
  - 未闭合边界：`desktop/browser-capture.test.js` 在当前 macOS 沙箱中因 Electron `MachPortRendezvousServer: Permission denied (1100)` 无法拉起，需在非受限桌面会话运行；其他 OS 原生边界仍待验。

- [ ] [AUDIT-REAL-PERFORMANCE] [P3] 首字、冷启动、工具流与终端关闭样本
  - 本批参考：前端隔离生产构建 4.95s，PTY 清理回归 0.90s。
  - 未闭合边界：真实云端 TTFT、全局 p95 与 Codex 同负载配对样本仍待在联网环境中采集。
