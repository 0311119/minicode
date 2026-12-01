# MiniCode 续审 Issue：2026-12-01

承接 `Respond to greeting`（`01a21144-b5f6-7f20-8d64-e970bdc29f4b`）及用户“继续审计，遵守 AGENTS.md”的要求。目录 `/Volumes/D/MiniCode`，任务分支 `codex/local-issues-20261129`；开工 HEAD `9fd937d091a3964339e205c9874a9d91819e55a7`，业务基线仍为 `8e427803e6d45451e82cba0a01a826f83c85717f`。本轮仅审计与本地 Markdown，未实施业务修复、合并、推送或创建 PR/GitHub Issue。

三个子 agent 分别负责队列剩余场景、配置层隔离预检、typed 工具预算；主 agent 全文复读新执行方案、核对真实调用链和原始证据，并负责去重与提交。所有截图、证据及准备失败保存在本地 `output/`；不把回执结清、材料校验或准备成功写成完整产品验收。

## 继承的未解决缺陷（本轮不重测）

- [ ] [FE-FILE-TREE-CREATE-NOT-OPENED] [P2] 新建文本文件成功后未接入已有编辑器打开链
  - 原始定位、复现、参考与验收标准保留在[上一批 Issue](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/ISSUES.md:13)。本轮未重测、未修复，不新增编号。
  - 修复状态：待认领，修复人填写 commit 与验证范围。

- [ ] [BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY] [P2] typed 图片遗漏既有媒体大小恢复
  - 原始合法 PNG、真实 CodeRuntime/QueryEngine/loopback 回路及验收标准保留在[上一批 Issue](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/ISSUES.md:22)。本轮不重跑封存的媒体恢复域；预算豁免与媒体大小恢复是不同合同。
  - 修复状态：待认领，修复人填写 commit 与四种 typed 字段的独立验证范围。

## 旧问题补验（沿用原 ID）

- [ ] [FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT] [P2] Q4：取消等待期间切换会话，A 无新输入却未恢复备份
  - 原问题与去重：[原条目](/Volumes/D/MiniCode/output/parity-audit-2026-11-27-c40cbfc/ISSUES.md:3393) 已勾选并记录 `6a3becc6`，其合同包含无新输入恢复、备份可达与跨 owner 隔离。本轮沿用该 ID 补 Q4，不新增重复缺陷、不改旧勾选或修复 commit。[上一批 Q3 首失败后成功重试补验](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/ISSUES.md:55) 仍未闭合，本轮没有重跑 Q1–Q3。
  - 位置与调用链：[实际 Edit 菜单](/Volumes/D/MiniCode/frontend/src.v2/composer/QueuedMessageList.tsx:199) → [Escape 转发](/Volumes/D/MiniCode/frontend/src.v2/composer/ComposerTextarea.tsx:210) → [实际取消调用](/Volumes/D/MiniCode/frontend/src.v2/composer/Composer.tsx:508) → [取消入口](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:200) → 原消息 add/reorder；等待期间[公开切换 reducer](/Volumes/D/MiniCode/frontend/src.v2/stores/chat-slice.ts:668) → [snapshotWorkbenchState](/Volumes/D/MiniCode/frontend/src.v2/stores/ui-slice.ts:799) → [cloneConversationWorkbenchState](/Volumes/D/MiniCode/frontend/src.v2/stores/ui-slice.ts:131)；迟到结果进入[恢复分支](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:219)。
  - 触发与实际行为：A 有独立未发送 rich/File/quote/comment 备份 → 真实队列菜单 Edit → 真实 Escape、暂扣恢复 add → 公开 reducer 切到 B → 在 B 真实输入 → 释放 A add/reorder。三个唯一 A 命令均匹配公开 `command.result`，`resolved=true`、kind=acceptance、held=0、本域未结清命令为空，原队列 ID、内容和邻序已恢复。B 的完整 live 草稿、rich 文档、File、quote/comments 与迟到结果前相同，hidden 草稿保持；但 A cache 仍为 `ORIGINAL_QUEUED_MESSAGE`、`queuedEdit.completed=true`，A 当前评论为空，没有恢复备份。
  - 实际／预期与根因：A 未在取消等待期输入，本应恢复其备份且不改 B。源码的[草稿引用比较](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:22) 把 snapshot 克隆后的附件、mentions、skills、domains 等外层引用当作 owner 内容变化，能解释进入 completed 分支；这是源码推导，没有读取或改写私有 `ownerChanged`。备份 rich 文档、File 字节、quote 与评论仍完整嵌套保存；本轮未切回 A 或消费它，不声称永久丢失或后续不可达，也不声称 B 被覆盖。
  - 验收标准：正常 A→B 导航产生的等值快照不能被当成 A 的后继用户输入。A 晚到成功后恢复当前最新备份、评论与原队列位置，B 当前 owner/root/rich/File/quote/comment 不变、不抢焦点；真正 A 后继输入仍须保护。保留 Q3 失败重试、Q5 上传更新和 Q6 quote/comment 消费合同。不能直接取消全部变更保护或清空 completed 来制造通过。
  - 验证方式与证据：[专项报告](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining.md)、[冻结计划](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/PLAN.md)、[失败前状态](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/STATES.json)、[teardown 前独立失败取证](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/FAILURE-STATE.json)、[结果](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/RESULT.json)。同步布尔 wait 等待 A 恢复达到 8 秒上限；主 agent 另读实际 JSON 核对结清与备份，未依据阶段名判通过。修后应在新固定源码、新 profile 复验完整 Q4，补切回 A 及真实消费，不复用失败域。
  - 证据限制：实际 Composer/ProseMirror/store/outbox，Edit、Escape、B 输入为真实浏览器操作；导航是公开 reducer 夹具而非 Sidebar，transport/result 为内存夹具，上传与上下文初值亦明示。没有 backend/完整 App/native/Codex 1:1 结论。仅一次 build、一个 context、三条 queue 命令；Q4 `completed=false`、`sceneAssertionsPassed=false`、`cleanupFailed=false`，首失败即停，Q5/Q6-same/Q6-other 未执行。四个自有浏览器进程正常关闭，无信号或残留；没有成功 final 截图。
  - 修复状态：Q3/Q4 剩余边界待认领／复审；原 `6a3becc6` 与旧勾选保持，修复后另填 commit 和新域证据。

## 验收任务进度（沿用七组 ID，均未整组闭合）

以下各组的详细原入口、验收标准和历史成功范围以[上一批验收清单](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/ISSUES.md:65)为准。仅补本轮进度，不把未执行项计为成功，不重复旧缺陷编号。

- [ ] [AUDIT-VISUAL-STATE-PARITY] [P2] 同状态视觉与交互对照
  - 证据缺口与进展：无新增配对截图；Codex 原生 CUA 拒绝仍有效，未换标识或通道绕过。
  - 认领状态：待验；不能由单独 MiniCode DOM/组件推导 1:1。

- [ ] [AUDIT-USER-EDIT-ADMISSION] [P2] 用户编辑真实准入与后继／冷恢复
  - 证据缺口与进展：本轮未增测；上一批 U2–U6 有限成功与 U7 注入限制保持，完整 WS/timeout/断线/冷恢复仍缺。
  - 认领状态：待验；不从 queue 回执外推普通 user edit。

- [ ] [AUDIT-QUEUED-EDIT-CANCEL] [P2] 队列取消与备份消费链
  - 证据缺口与进展：新增 Q4 有限观察，A 恢复失败、B 隔离保持；Q5/Q6-same/Q6-other 未执行。Q1/Q2 旧有限成功、Q3 旧失败与 async helper 限制保持，不重写旧文件。本轮新等待器同步且强制 boolean，不能追溯升级旧证据。
  - 认领状态：待验；Q3/Q4 归属上方原缺陷 ID，备份仍嵌套保存不等于实际消费链通过。

- [ ] [AUDIT-PREDICTION-REPAIR-END-TO-END] [P2] 当前完整 App 多行预测与真实保存
  - 证据缺口与进展：本轮仅静态核对配置层宿主依赖和准备候选，成套预检尚未完成、未执行；它只拟复用真实 load_config 和自有平台策略叶层输入，App/server/browser/model 预算为零。上批三次失败域封存，不修宽重跑。当前候选不是可执行交付，下一批须重新核 HEAD、全文复读并解决收尾缺口；见[配置阶段报告](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation.md)。
  - 认领状态：待验；配置成功也不等于完整 App 启动、预测、接受或磁盘保存通过。

- [ ] [AUDIT-INSTRUCTIONS-MEMORY-TOOLS] [P2] 指令／记忆及工具预算组合
  - 证据缺口与进展：typed producer→history→budget→wire 本轮仅完成静态核对与候选草稿，未执行；见[工具预算阶段报告](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/tool-budget.md)。四种 aggregate 的显式 per-message 预算豁免不直接登记 Bug，需分别核 producer 自有预算和真实请求。隔离 fence、依赖钉住、成套计划与有证据的收尾仍需补齐。旧 memory 两次 V1 失败/V2 未执行域封存，不重跑媒体恢复或记忆失败域。
  - 认领状态：待验；预算矩阵即使成功也不认证记忆撤权后发布或 UI/冷恢复整组。

- [ ] [AUDIT-NATIVE-BROWSER-DESKTOP] [P2] 原生浏览器／焦点／平台边界
  - 证据缺口与进展：本轮无原生增测；旧 macOS PTY 等有限成功保留，其他 OS、Electron guest/native 焦点及 Codex 配对仍缺。
  - 认领状态：待验；新 Chromium Composer 不冒充完整桌面平台。

- [ ] [AUDIT-REAL-PERFORMANCE] [P3] 首字／冷启动／工具流／终端关闭样本
  - 证据缺口与进展：本轮无合格性能配对；8 秒测试等待上限不是产品性能指标，build/本地回执耗时不算云 TTFT 或 p95。
  - 认领状态：待验；不由单个快样本或测试超时登记性能缺陷。

## 保护与交付

旧 405＋258 条勾选及原修复 commit 保持；上一批 2 条新增缺陷和 Q3 补验不重测、不重编号。当前 Issue 记录 Q4 的同 ID 补验，没有新缺陷 ID。本批交付只包含相关 Markdown、证据索引及已复读的队列审计脚本；raw、profile、dist、失败文件和未齐候选留本地，不暂存未复读完的可执行包。不写 README 或业务文件。整体审计目标仍 active，七组未完成验收不能标为完成。

证据一致性校验使用[只读验证器](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/verify-audit.mjs)，只读保存数据、哈希和 Git 状态，不运行产品或旧封存域。原始文件索引为[EVIDENCE-MANIFEST.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/EVIDENCE-MANIFEST.json)，最终结果见[VERIFICATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/VERIFICATION.json)；材料校验通过不表示 Q4 或七组产品验收通过。索引分开标明 Q4 冻结证据和静态未执行的阶段交接，不冻结未齐候选，也不把准备阶段算入队列的一个 build/context。
