# MiniCode 对齐审计：2026-11-30 会话承接

来源会话：`Respond to greeting`，ID `01a21144-b5f6-7f20-8d64-e970bdc29f4b`。继续原要求：读取 Codex 桌面端与 Cursor／VS Code 的真实调用链，测试实际行为，按条提 Issue，由修复人认领并填写 commit。

本批源码基线：`8e427803e6d45451e82cba0a01a826f83c85717f`；目录 `/Volumes/D/MiniCode`；分支 `codex/local-issues-20261129`。编辑器、后端、覆盖记录由三个子 agent 分工核对，主 agent 汇总并验证。

交付形式为仓库内 Markdown，不发布 GitHub Issue。当前登记 **2 条新增已确认 P2**、**1 条沿用原 ID 的旧 P2 复验补充**，另列 **7 组验收任务**；验收缺口不是新产品缺陷。旧勾选与修复 commit 原样保留，不新增重复问题编号。后续修复人只勾选已修且验证过的缺陷，并补 commit；复验补充与验收任务须另附完成范围和仍未覆盖的条件。

旧的 [2026-11-27 清单](../parity-audit-2026-11-27-c40cbfc/ISSUES.md) 当前 258 项均已勾选，旧的 [2026-11-25 清单](../parity-audit-2026-11-25-33477ad/ISSUES.md) 405 项均已勾选。末次 STATUS／OPEN-ISSUES 的 254／241／13 快照已过期。勾选是修复人记录，独立验收范围以本批实际执行结果为准。

## 已确认问题

- [ ] [FE-FILE-TREE-CREATE-NOT-OPENED] [P2] 文件树成功新建文本文件后只刷新列表，没有打开并保留新文件的编辑标签
  - 位置：[FileTree.tsx:543](/Volumes/D/MiniCode/frontend/src.v2/shell/FileTree.tsx:543)、[FileTreeContextMenu.tsx:77](/Volumes/D/MiniCode/frontend/src.v2/shell/FileTreeContextMenu.tsx:77)；已有打开请求 producer [workspace-slice.ts:588](/Volumes/D/MiniCode/frontend/src.v2/stores/workspace-slice.ts:588) 与 consumer [EditorPanel.tsx:889](/Volumes/D/MiniCode/frontend/src.v2/panels/EditorPanel.tsx:889)；文件变化 consumer [EditorPanel.tsx:1298](/Volumes/D/MiniCode/frontend/src.v2/panels/EditorPanel.tsx:1298)。
  - 现象与根因：工具栏“新建文件”和目录右键“新建文件…”都在创建成功后仅刷新文件树，没有调用既有 `openEditorFile`；`file.changed` 也只更新已有标签，没有新标签时直接跳过，因此新文件不会进入编辑区，用户必须另找文件并打开。
  - 触发与调用链：在当前工作区创建不存在的 `src/new.ts`，或目录右键创建 `new.ts` → 对话框确认 → `writeWorkspaceFile(targetPath, "", workingDirectory)` 成功 → `refresh`／`onRefresh` → 没有 `editorOpenRequests` → 原编辑标签和激活路径保持不变。这里记录成功创建后的编辑器衔接；同名保护仍由现行后端处理。
  - 参考依据：固定 VS Code `6d819674258f6de6e5c918cc58e8ebc1664e91df` 的 [fileActions.ts:962](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-explorer-create-static-10dd7ed6/reference/fileActions.ts:962)，新建普通文件成功后调用 `editorService.openEditor({ resource, options: { pinned: true } })`。`pinned` 对应保留编辑标签，MiniCode 应复用 `preview: false` 的打开流程；不等同于固定不可关闭的标签。
  - 验收标准：两个创建入口在成功创建文本文件后复用现有 owner／workspace 打开链，自动激活新文件、显示空文本并进入编辑区，后续单击预览其他文件不会替换它；新建目录仍走目录行为；取消、同名冲突、权限失败不产生编辑标签；旧工作区的迟到成功不能抢占新工作区焦点或覆盖现有 dirty buffer／主侧聊天草稿。
  - 验证方式：静态 producer→consumer 已核对；两个真实组件入口在 JSDOM 接收成功 I/O 回执后均未发打开请求。另有旧工作区提示取消、创建失败保护两项控制，共 4 场事实取证；[结果 JSON](./frontend/create-results-run03.json) 与 [专项报告](./frontend.md)。两个反例的观察断言通过不等于产品对齐通过；对话／读写为替身，没有真实 HTTP 或原生焦点结论。修后应新增创建→真实打开请求→EditorPanel 的链验证，并检查后继预览、失败与工作区切换边界。
  - 修复状态：待认领（由修复人填写 commit 与验证结果）。

- [ ] [BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY] [P2] 媒体大小恢复遗漏 Code Mode 原生图片，短历史的压缩 fallback 后回合失败
  - 位置：当前固定 `8e427803` 的 [context.py:3808](/Volumes/D/MiniCode/backend/agent/context.py:3808) 只识别并列 `images/documents`；[context.py:1800](/Volumes/D/MiniCode/backend/agent/context.py:1800) 即使标记 withheld，也只清这两个字段；[context.py:3339](/Volumes/D/MiniCode/backend/agent/context.py:3339) 对 typed 工具结果有意令并列 `images=[]`；[loop_recovery.py:34](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:34) 依据零计数返回 False；[responses_input.py:149](/Volumes/D/MiniCode/backend/llm/responses_input.py:149) 后继发送完整 `code_mode_output`。
  - 触发与真实调用链：支持图片的模型执行真实 `tool_exec` cell `text("before"); image(validPngDataUrl); text("after")`；[code_execution_output.py:68](/Volumes/D/MiniCode/backend/agent/code_execution_output.py:68) 生成 `input_image` → [code_execution.py:171](/Volumes/D/MiniCode/backend/agent/code_execution.py:171) 返回 images 与 typed body → ContextBuilder 入历史时保留 typed body 并清并列 images。稍后用户发不带新附件的下一轮。若 provider 将历史媒体判为过大，[provider_stream_error_event.py:372](/Volumes/D/MiniCode/backend/agent/provider_stream_error_event.py:372) → [turn_recovery_runtime.py:36](/Volumes/D/MiniCode/backend/agent/turn_recovery_runtime.py:36) → [loop_recovery.py:95](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:95) 的先行历史去图策略调用实际 `ContextBuilder.strip_historical_media(keep_recent_user_turns=1)`，但旧 tool 的并列字段为空，被跳过。
  - 实际／预期：最终取证使用 Pillow 生成并独立 verify/load 的同一合法 1×1 PNG。真实 CodeRuntime→ToolExec→QueryEngine 在第一轮写入 typed 图；下一无附件用户轮经真实 adapter 收到受控 loopback HTTP 400（媒体大小分类）后，先行去图计数为 **messages=0/images=0/documents=0**，真实 emergency compaction 抛 `CompactionNoopError: Nothing to compact`，回合终态 **failed/api_error**，该轮只有一条仍带 1 图的 400 请求。同图由真实 `ReadFileTool` 产生的普通工具结果作正控：400 → 去图 images=1 → rebuild → 200/0 图 → **completed**，没有进入 emergency compaction。两侧 canonical 原图均保持。预期 typed 图复用同一先行恢复合同，不应因承载字段不同漏掉媒体；当前请求保留 call_id、前后正文并使用大小提示，不能永久清图。
  - 可复用的现有能力：[LLMMessage.has_image_inputs / without_image_inputs](/Volumes/D/MiniCode/backend/llm/base.py:764) 已统一处理 `code_mode_output/mcp_output/history_notes_output/native_tool_output`；媒体大小恢复没有复用这一识别／不可变请求投影。修复时应为“大小拒绝”提供准确占位，避免误用“模型不支持图片”的提示。
  - 参考合同：本项依据 MiniCode 自身 `strip_historical_media` 的已实现恢复合同及现有普通附件回归，不宣称已证明 Codex 有同名媒体大小恢复实现。已修 text-only Issue 针对能力拒绝；本项明确是 **image-capable 模型的 size recovery**，根因和分支独立。
  - 验收标准：普通图及四种 typed 图片均纳入去图计数和当前请求投影；最新 user 附件按现有 `keep_recent_user_turns` 合同保护；保留每个 typed result 的 call_id、结果类型、文本顺序、错误状态和其他字段，不能删除整条 tool result或永久清 canonical 图片。恢复请求不得继续带被 withheld 的 typed 图片；下一新回合／模型切换／snapshot 冷恢复仍能恢复原图。图片大小恢复提示和统计应反映实际剔除内容。
  - 验证方式：在新域使用真实 CodeRuntime／ToolExec／QueryEngine 生成 typed 图，新增无附件下一轮，注入确定的 provider 媒体大小错误并追真实恢复／后继 HTTP；核对原图未再发送、artifact 可读、call_id／before-after 保持。补四字段受控 SDK admission、普通用户图片／PDF、无媒体、最新用户附件保护、重复恢复、模型切换与冷恢复正控；检查恢复 notice 来源。不能仅 spy 去图函数返回值。
  - 本批主证据：[自动恢复专项报告](./harness.md)、[真实自动恢复脚本](./harness/test_media_size_auto_recovery.py)、[最终 2/2 XML](./harness/pytest-auto-recovery-verified.xml)、[typed 观察](./harness/auto-recovery-tests-04/test_observe_full_automatic_me0/OBSERVATION.json)、[普通 read_file 正控](./harness/auto-recovery-tests-04/test_observe_full_automatic_me1/OBSERVATION.json)。原始请求分别在两观察目录的 `wire/request-2.body`；普通去图成功后的请求为 `wire/request-3.body`。**2/2** 是缺陷事实及恢复正控的断言通过，不是新缺陷修复验收。
  - 早期证据校正：[第一轮报告](./backend.md)与[早期观察](./backend/media-recovery-tests/test_observe_real_code_image_s0/OBSERVATION.json)原样留存；其中固定 PNG 虽能 load，但 CRC verify 不完整，不能作为合法图片入 provider 的证明。最终合法图的完整错误回路替代这一部分依据。其余手工 user 未走 admission、漏传 ReadFileTool store、无效 PNG 被正确拒绝等准备失败均保留 XML，不登记产品缺陷。
  - 验证限制：这是自有 loopback 对合法小图故意返回媒体大小错误，不是实测云 provider 的 5 MB 限制或 HTTP 413。动态 fallback 结论限于 **小历史、低于默认保留尾、native_compaction=false** 的当前路径；没有证明所有 provider/fallback 必然失败、无限重试或大型历史压缩结果。四种 typed 字段在该恢复分支的遗漏为源码确认，最终动态 typed producer 只使用 Code Mode；其他三种仍需修后独立链验收。
  - 修复状态：待认领（由修复人填写 commit 与验证结果）。

## 本批验证

| 验证域 | 当前结果与证据 | 证据边界 |
| --- | --- | --- |
| 前端 TypeScript／生产 build／bundle budget／UI debt | 均 exit 0；[构建记录](./BUILD-VERIFICATION.json) | 独立 outDir，未覆盖运行中的 frontend/dist；不等于像素或性能对齐 |
| 后端已修 Hook／compaction／monitor／typed text-only | 69/69；[第一轮报告](./backend.md) | 含实际 loopback、工具／artifact／冷恢复；不是全部 provider 组合 |
| 编辑器快捷键／文件树既有回归 | 40+36；[编辑器报告](./frontend.md) | MacIntel 与模拟 Win32 分开；不是 Windows 原生执行 |
| 浏览器站点信息／宠物大小／预览菜单 | 28/28；[覆盖报告](./coverage.md) | JSDOM 组件，原生 I/O 为明确替身 |
| 用户编辑／队列既有链及新增用户场景 | 61/61；[用户编辑报告](./user-edit.md) | 原 55 + U2–U6 五场组件证据 + U7 一场不可达协议注入；不证明真实 unknown／后端双执行 |
| 预测／保存分层链 | 前端 142+6，另 110 命名过滤未执行；后端 4；[预测报告](./prediction.md) | 原生 Monaco 消费者与 loopback API 是独立运行，不能拼接为一次完整 App 多行保存 |
| 桌面 PTY／窗口生命周期／browser bridge | 27/27；[桌面报告](./desktop.md) | macOS 有真实 node-pty 进程组控制；其他平台／窗口/native 操作为 VM 或叶层替身 |
| 新建文件与媒体恢复事实 | 创建 4 场；有效自动媒体恢复 2 场 | 对缺陷实际行为的断言通过，不代表业务符合预期 |
| 队列真实 Composer 浏览器补验 | 新 attempt 执行 3 场：Q1/Q2 有限状态验收通过、Q3 失败、其余 4 场未执行；[队列浏览器报告](./queue-browser.md) | 真实受信输入与组件/store/outbox；transport/result 为夹具。async 等待 helper 有限制，不额外声称时序 gate 已验收 |
| 当前完整 App 预测补验 | 3 次隔离 run 均在功能入口前停止，模型／inline／compare-write／WS 均为 0；[完整 App 报告](./prediction-app.md) | 归档与隔离宿主准备失败，末次 blocked managed-policy 读取；不是产品缺陷或预测保存通过 |
| 指令／记忆后继与冷读取补验 | 两次均在 V1 停止，V2 均未执行；末次仅两个来源的 Phase1 真实 HTTP／落盘成功，首次 Phase2 未成功；[记忆报告](./memory-instructions.md) | 隔离宿主的系统时间、临时目录与策略配置访问被 gate 拒绝；未完成汇总发布、撤权或 warm/fresh/cold，不登记产品缺陷 |

按每次运行保留数量，不合并为唯一测试总数或全量验收率。早期初始化／配置／fixture 失败记录保留，不能算产品缺陷，也不能把未执行／过滤用例算通过。仅修改本批审计输出，不改业务、旧 `[x]`、修复 commit 或 README。

## 旧问题复验补充（保留原 ID）

- [ ] [FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT] [P2] 复验：恢复 add 首次失败后重试成功，等待期间已输入的新稿仍被旧 backup 替换
  - 原问题与去重：[旧条目 :3393](/Volumes/D/MiniCode/output/parity-audit-2026-11-27-c40cbfc/ISSUES.md:3393) 已记录 `6a3becc6` 修复并勾选，原验收明确要求保留“恢复失败重试”。本条沿用该 ID，只补未闭合的 error→retry→success 组合；不修改旧 `[x]`、不否认单次成功正控，也不计为第 3 条新增问题。
  - 位置与调用链：[ComposerTextarea.tsx:210](/Volumes/D/MiniCode/frontend/src.v2/composer/ComposerTextarea.tsx:210) → [Composer.tsx:505](/Volumes/D/MiniCode/frontend/src.v2/composer/Composer.tsx:505) → [cancelQueuedMessageEdit:200](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:200) → 原消息 add／reorder → [restoreBackup:56](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:56)。
  - 触发与实际行为：旧未发送 backup → 真实队列更多／编辑 → Escape 暂扣恢复 add → 真实输入 `NEW_TYPED_WHILE_CANCEL_PENDING` → 首 add 回 `error/queued=false`，新稿与错误提示保持 → 真实 Escape 以新 client ID 重试同一原队列消息，本次等待不再输入 → 公开 queued／成功 add／reorder 后，live/UI 与 A cache 都变回旧 backup，`queuedEdit=null`。新稿 rich selection 从 30/30 变成 backup 的 21/21；两次独立状态取证均确认替换。其间没有 Backspace、Send 或其它新稿消费；原队列内容、ID 和邻序正确。
  - 根因（源码推导，非内部插桩）：[:205–213](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:205) 每次调用重新捕获当前草稿并把局部 `ownerChanged` 重置；[:223–229](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:223) 首次失败只保留 edit/backup，释放并发锁和订阅，没有保留首个等待区间的新输入身份。重试以已有新稿作新基线，无再次输入时 [:219](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:219) 的 `!ownerChanged` 可恢复 backup。当前 [成功正控 :461](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-chain.test.tsx:461) 与 [错误正控 :519](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-chain.test.tsx:519) 分开执行，后者没有随后成功重试。
  - 验收标准：同一取消事务首次失败后重试，仍保护首次等待期间已产生的新文字、rich document/selection、附件／引用／评论；成功后保留新稿并使旧 backup 在新稿真正消费后可达。原消息只恢复一次，错误无 reorder，新 client ID 重试准确结算；重复 Escape、无新输入取消、备份上传更新和跨 owner 晚结果维持既有合同。不能把进入首次取消前的普通编辑与首次等待期间的后继新稿混为一谈。
  - 验证方式与证据：[专项报告](./queue-browser.md)、[Q3 原始状态](./queue-browser/attempt-AYo6BQ/Q3/STATES.json)、[失败后独立取证](./queue-browser/attempt-AYo6BQ/Q3/FAILURE-STATE.json)、[结果](./queue-browser/attempt-AYo6BQ/Q3/RESULT.json)。主 agent 已独立核对受信输入、两个不同 add client ID、失败/成功公开帧、唯一 reorder、未消费的新稿及最终 cache。修后用新独占域复跑此完整组合，并保留 Q1/Q2 正控与后四场；不得复用封存失败 profile。
  - 证据限制：浏览器为真实 Chromium/Composer，运输与回执为明确夹具，不是后端／完整 App／OS 原生输入验收。原 runner 的 async `waitState` 会把 Promise 当真值，不能用阶段名或等待返回证明曾看到 `completed=true`；本项依据实际保存状态、失败前后两次取证及源码推导。未来重验先修正该宿主等待。未证明新稿在 ProseMirror 历史或冷存储里绝对不可找回。
  - 修复状态：剩余重试边界待认领／复审；原 `6a3becc6` 与旧勾选不改，本条完成后另填修复 commit 与新域证据。

## 未完成验收（非已确认缺陷）

以下任务先扣除本批和既有有限成功证据，再按真实入口验收；参考不可达时保留待验，不强行挂载 gate 或猜测行为。补验的实际执行、失败与未执行分别记录，不因局部成功勾选整组。

- [ ] [AUDIT-VISUAL-STATE-PARITY] [P2] 完成真实可见页面的同状态视觉与交互对照
  - 位置与入口：[App.tsx:110](/Volumes/D/MiniCode/frontend/src.v2/App.tsx:110)、[WorkbenchShell.tsx:423](/Volumes/D/MiniCode/frontend/src.v2/shell/WorkbenchShell.tsx:423)、[SettingsCenter.tsx:301](/Volumes/D/MiniCode/frontend/src.v2/overlays/SettingsCenter.tsx:301)；完整入口和 gate 见[覆盖报告](./coverage.md)。
  - 证据缺口与进展：已读实际导航与 overlays，不把 27 个设置声明项等同同时可见页面；尚无逐页、同 fixture、同主题／缩放的 Codex/Cursor 动态配对。
  - 验收标准：覆盖主聊天／Code、左右栏、摘要、浏览器地址栏／权限、工具投影与选区、展开／拖动／空白区域；逐项量按钮尺寸、间距、图标、圆角、边框、颜色及命中区。记录宽窄、深浅、default/hover/pressed/focus、加载／错误／空态、动画首末帧、reduced-motion 与快速反向；不能创造参考未有界面。
  - 验证方式：每组截图附源码/build、viewport、DPR、zoom、主题和 fixture；用同状态参考和实际 CSS/DOM 测量，无法确定的色值或 gate 明记未知。原生参考受限制时只完成允许的 MiniCode 自测，不宣告 1:1。
  - 认领状态：待认领；类型为验收任务，完成后填写证据范围，不凭此登记视觉 Bug。

- [ ] [AUDIT-USER-EDIT-ADMISSION] [P2] 补真实准入、晚到结果及保留草稿的完整用户编辑链
  - 位置与入口：[UserMessageCell.tsx:119](/Volumes/D/MiniCode/frontend/src.v2/chat/cells/UserMessageCell.tsx:119) → [editUserMessage.ts:64](/Volumes/D/MiniCode/frontend/src.v2/chat/editUserMessage.ts:64) → [sendChatMessage.ts:404](/Volumes/D/MiniCode/frontend/src.v2/chat/sendChatMessage.ts:404) → outbox/admission；[本批用户报告](./user-edit.md)。
  - 证据缺口与进展：U2–U6 已补实际 Cell/ProseMirror、真实导航 reducer、拒绝／取消后的实际重试、pending Escape 重开与新 document 保护。U7 注入不具普通 edit 生产可达性，不算真实 unknown 验收；完整 Sidebar／公开 WS、timeout／断线／重连／冷恢复仍未完成。
  - 验收标准：receipt 不等于接受；真实超时或连接丢失后，以 command ID、retry target、canonical owner 和后端 transition 判定晚结果与重试，不推断双执行。A/B 导航互不串稿；U6 旧行消失后保留新稿必须仍可由真实 UI 访问；ReadingContext 身份不同不误清，附件 File bytes 和主侧草稿不丢。
  - 验证方式：自有会话走真实输入、公开 WS/result 和后端准入；收集命令、history、ReadingContext、IndexedDB 冷恢复及各 owner draft，分别标记真实 transport 与受控回执。保留旧 U1／修复勾选，不重开封存失败域。
  - 认领状态：待认领；类型为验收任务，不将 injected unknown 登记为缺陷。

- [ ] [AUDIT-QUEUED-EDIT-CANCEL] [P2] 补 Q1–Q6 的真实 Composer 取消、输入与备份可达链
  - 位置与入口：[Composer.tsx:505](/Volumes/D/MiniCode/frontend/src.v2/composer/Composer.tsx:505) → [queued-message-edit.ts:200](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:200) → queue.add/reorder → [recovery:278](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:278)；[逐项缺口](./user-edit.md)。
  - 证据缺口与进展：现有 25 项 helper/store 正控通过；新独占 Chromium 已补 Q1 正常取消与 Q2 受信新输入／加粗、ACK 后 Escape、真实清空后 backup 恢复的有限状态链。Q3 首失败后成功重试覆盖新稿，见上方原 ID 复验补充；失败即停，Q4/Q5/Q6-same/Q6-other 四场未执行。Q5 既有上传／original 身份 helper 正控保留，但不冒充浏览器验收；Q6 的真实消费可达链仍缺。
  - 验收标准：hold add 期间重复 Escape 只恢复一次；实际新文本／格式、ACK 后 Escape 及真正清空／消费不丢新稿，旧 backup/comments 最终可达。add 失败无 reorder、可见错误后实际成功重试；A pending 切 B 后晚回执不改 B。Q5 外壳更新不误判新稿；Q6 仍有 quote/comment 时不提前恢复。
  - 验证方式：新独占 Chromium context 挂真实 Composer，公开 queue projection/result 只控制回执；记录 isTrusted、PM/richDraft、owner cache、队列 ID/顺序、附件 bytes。diff scope 按[真实合同](/Volumes/D/MiniCode/frontend/src.v2/lib/diff-comment-storage.ts:17)：有会话用 conversationId，无会话才用 window-owned workspace，不伪造 conversation+workspace 键。
  - 认领状态：待认领；类型为验收任务，不能把普通发送成功当队列取消通过。

- [ ] [AUDIT-PREDICTION-REPAIR-END-TO-END] [P2] 在当前源码串联完整多行预测、接受、恢复与真实保存
  - 位置与入口：[editorInlineCompletion.ts:102](/Volumes/D/MiniCode/frontend/src.v2/panels/editorInlineCompletion.ts:102) → [editor_ai.py:42](/Volumes/D/MiniCode/backend/workspace/editor_ai.py:42) → 原生 Tab/Undo/Redo → [saveTab:1074](/Volumes/D/MiniCode/frontend/src.v2/panels/EditorPanel.tsx:1074)；[本批分层证据](./prediction.md)。
  - 证据缺口与进展：当前 148 前端与 4 后端已补多行／尾空白、原生 Undo/Redo、同版本失败重试、选区／输入变更晚结果丢弃及 guarded save。旧 `cfde4b8c` 的 `42;` 完整 App 保存正控保留，不称从未测；[新完整 App 补验](./prediction-app.md) 的三次隔离 run 止于归档／import／managed-policy 宿主边界，均未到 ready 或 Chromium，没有模型／保存请求。当前多行完整 App、同目录 owner 变化、真实 30 秒无响应／断线仍未完成；后续须先提供自有 managed-policy 输入，不扩大个人或系统配置读取范围。
  - 验收标准：同一次当前生产 App 请求、首尾空白／LF 输出、Tab 接受、Undo/Redo、compare-write、磁盘字节对应，非目标 buffer／主侧 draft 保持。pending Escape 与状态弹层、等待时非空选区／模型／owner 变化不得误采旧预测；取消后 adapter 关闭且能重试。
  - 验证方式：新域自有 loopback 与磁盘 fixture，真实 provider/API/executor/Monaco/保存入口；原生键盘或合成键盘分别标记。单独测试真实超时与断线，声明其他 provider／source executor 未覆盖；Markdown 是 CodeMirror，不能当成缺失的 Monaco 预测入口。
  - 认领状态：待认领；类型为验收任务，局部 owner 订阅源码不直接构成新 Bug。

- [ ] [AUDIT-INSTRUCTIONS-MEMORY-TOOLS] [P2] 补指令、记忆与工具投影的剩余应用／冷恢复组合
  - 位置与入口：[PersonalizationTab.tsx:63](/Volumes/D/MiniCode/frontend/src.v2/overlays/PersonalizationTab.tsx:63)／[:88](/Volumes/D/MiniCode/frontend/src.v2/overlays/PersonalizationTab.tsx:88) → [settings-host.ts:20](/Volumes/D/MiniCode/frontend/src.v2/protocol/settings-host.ts:20) → [instruction_discovery.py:413](/Volumes/D/MiniCode/backend/agent/instruction_discovery.py:413)；[thread memory 读取](/Volumes/D/MiniCode/backend/services/memory_read_service.py:12)及[已验证 Hook/monitor/typed 链](./backend.md)、[媒体恢复专项](./harness.md)。按实际 producer/consumer 选组合，不另创配置入口。
  - 证据缺口与进展：69 项旧链已独立复验；新媒体 size 根因在上方独立登记。旧 `cfde4b8c` 已有[个人指令 clear／同回合刷新／冷恢复的完整后端有限成功链](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-personal-instructions-clear-cold-cfde4b8c/REPORT.md:3)，保留，不笼统称指令从未冷验；它不含桌面设置按钮。[当前记忆补验](./memory-instructions.md) 两次按 `-x` 在 V1 停止、V2 未执行：首次 owned 锁根准备失败；最小修订后的末次仅完成两个来源的 Phase1／2 个真实 loopback 请求，首次 Phase2 为 `error/MemoryConsolidationAgentError`，系统时间、临时目录与策略配置访问被隔离 gate 拒绝，未进入汇总成功、撤权、warm/fresh/cold。不再修宽或重跑，保留失败原件和收尾；后续须先提供实际依赖的自有宿主输入。当前 UI 到请求的适用边界、记忆撤权后再发布／后继与冷读取、争用和未覆盖的工具预算组合仍待验，不能由既有成功或 Phase1 局部成功外推。
  - 验收标准：UI 输入、持久 canonical、当前模型请求和冷 snapshot 各自对应；恢复不能丢 Hook／AGENTS 来源，发布或撤权不借旧 owner 内容跨域。工具外存／typed body 保留 call_id、正文顺序、预算与 UI 原媒体，最新 user 附件保护及恢复提示准确。
  - 验证方式：先读真实链再用自有配置／会话／artifact 及 loopback，有限组合逐次存 wire、snapshot 和权限结果；不读取用户秘密或联系云模型。修复媒体项另测四种 typed 字段、重复恢复和新回合原图恢复，不能只 spy 函数返回。
  - 认领状态：待认领；类型为验收任务，已有成功组合和修复归属不改。

- [ ] [AUDIT-NATIVE-BROWSER-DESKTOP] [P2] 补真实浏览器快照、焦点及原生桌面平台边界
  - 位置与入口：[BrowserPanel.tsx:1631](/Volumes/D/MiniCode/frontend/src.v2/panels/BrowserPanel.tsx:1631)、[browser capture](/Volumes/D/MiniCode/desktop/browser-capture.test.js)、[PTY 回归](/Volumes/D/MiniCode/desktop/pty-cleanup-regressions.test.js:182)、[桌面报告](./desktop.md)。
  - 证据缺口与进展：本批 27 项包括 macOS 真实 PTY 子进程组清理与 bridge HTTP 合同；不证明终端 UI、Electron guest/native 焦点、多屏、IME、系统剪贴板、ConPTY 或远端。历史 D1–D3 后续已有补证，不能按旧矩阵重新认定全部未执行。
  - 验收标准：真实 capture IPC/PNG 与 snapshot DOM 对应；遮挡、guest/owner 竞争和失焦后终态不串窗口。菜单／窗口关闭保留未保存内容，终端退出确认真实进程已消失；其他 OS 按独立平台实测。
  - 验证方式：只操作自有窗口／进程，记录前台、focus、owner、退出与清理。CUA 本轮明确拒绝 `com.openai.codex`，不换标识／通道绕过；允许的 MiniCode 自测与 Codex 原生 A/B 分开，参考不可用保留待验。
  - 认领状态：待认领；类型为验收任务，原生对照受工具限制。

- [ ] [AUDIT-REAL-PERFORMANCE] [P3] 取得可复现的首字、冷启动、工具流与终端关闭性能样本
  - 位置与入口：实际发送 → 可见正文、桌面冷启动、工具密集流、终端关闭；当前有限构建与 PTY 记录见[构建记录](./BUILD-VERIFICATION.json)及[桌面报告](./desktop.md)。
  - 证据缺口与进展：已有 loopback 门闩和本机回归耗时，不是云 TTFT、全局 p95 或 Codex 同负载对照；当前没有合格的配对样本。
  - 验收标准：相同 fixture/build/资源条件，记录首次与后继发送、可见首字、完成、主线程响应、终端关闭及长时负载。网络/provider 时间与 UI 时间分列，有足够样本才给分位数；丢事件、失败和取消样本保留，不只取成功快例。
  - 验证方式：预先固定测量点、样本量与重复次序，输出原始时序和环境。真实云或参考不可用时只交本机有限结果，不宣称性能等价；需要云费用、账户或新权限时另行取得明确授权。
  - 认领状态：待认领；类型为验收任务，不由单一毫秒数提性能 Bug。

原生限制、旧清单校验与阶段覆盖见[覆盖报告](./coverage.md)；本批脚本、结果和准备失败均保留在本目录。对业务修复未获实施要求，不自行修复、合并任务分支、推送或创建 PR。

文档与证据校验：[VERIFICATION.json](./VERIFICATION.json)、[只读校验脚本](./verify-audit.mjs)。已核 ID 与旧复验补充的去重、必需字段、报告本地链接／行号、原始 JSON/XML 数量、有效 PNG、浏览器保存状态／公开帧、隔离 App 与记忆执行／未执行边界、收尾及源码指纹，旧 663 项清单 SHA-256 不变。脚本不会运行产品测试或写文件，校验通过只表示审计证据一致，不表示产品全部通过；需本机归档证据仍存在。
