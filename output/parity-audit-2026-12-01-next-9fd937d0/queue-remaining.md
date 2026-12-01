# Queue remaining 单次执行交接（2026-12-01）

状态：唯一授权执行已结束，Q4 的 A backup 恢复条件失败；Q5、Q6-same、Q6-other 未执行。业务基线为 `8e427803`，准备与执行 HEAD 为 `9fd937d0`，项目 `/Volumes/D/MiniCode`，分支 `codex/local-issues-20261129`。

仅覆盖旧 attempt 中从未执行的 Q4、Q5、Q6-same、Q6-other。Q1–Q3 及其旧 raw/脚本/报告冻结；既有 Q3 retry 仍归属 `FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT`，本子 agent 不编辑 ISSUES 或验证器。

完整方案在 `queue-remaining/PLAN.md`。新域宿主仅复用实际 Composer、ProseMirror、公开 store/reducer/outbox；方案将菜单、Escape、文本清空、quote/comment 移除指定为真实浏览器操作。本次 Q4 实际只到菜单、Escape、会话切换和 B 输入；文本清空与上下文移除没有执行。会话切换、上传完成、上下文新增与 transport 的夹具边界逐项明示，不能当作全桌面或 backend/model E2E。

新等待器为同步 peek + 同步 waitForFunction + strict boolean guard。File bytes 只在一次同步 capture 之后读取，DOM/comments/commands/identity 同时冻结。每场景接受证明要求三个唯一 queue command 的公开匹配 result 全部 `resolved=true`，held 和本域未结清命令为零；不使用 receipt=false 代替结果 waiter 结清。

预算：一次构建 worker、最多四个新 context / 自有 profile、每场景 3 条 queue 命令，总计最多 12。场景顺序 Q4 → Q5 → Q6-same → Q6-other。任一失败或清理/边界/漂移不确定就停域，原失败先保存，不同域内重试或改断言再跑。

准备时已标注 Q4 风险：真实 snapshot 会克隆 attachment/quote 外层引用，可能触发 ownerChanged；脚本保留 A backup 恢复/B successor 不被覆盖的原有限目标。获准的唯一实测结果与边界见下文，未为失败修改断言。

现有依赖的绝对路径、版本、固定 SHA-256 在 `queue-remaining/DEPENDENCIES.json`；使用现有 chromium_headless_shell-1223，不下载、不换依赖、不 externalize PM、不装 desktop bridge，不启动 TCP server。新域允许两个精确内存 GET，其余 API、所有 WS/写/上传/下载均失败。

准备阶段已做 Node 语法检查、TSX 仅内存 transpile（零诊断、未执行产品 imports、未写编译产物）、21 个静态产品 import 路径与 13 个固定依赖 bytes/SHA-256 核验。随后主 agent 全文独立复读全部文件、实际调用链和冻结哈希，明确授权一次执行；本报告以下区分实际观察与未执行范围，不把准备检查或 transport acceptance 当作 Q4 整体通过。

## 唯一执行与实际边界

新 attempt 为 `/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba`，唯一执行句柄 session 34424，续接同一句柄后 exit 1。没有新命令重启、没有修改冻结脚本/PLAN/依赖记录/原 raw，也没有追加重试。原始合并输出和句柄元数据分别保存在 [RUNNER-OUTPUT.txt](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/RUNNER-OUTPUT.txt) 与 [EXEC-SESSION.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/EXEC-SESSION.json)。

实际只进行一次 component build worker（code 0，无超时、无信号、无 build 残留），一次自有 headless-shell context，三条 queue 命令。Vite 记录 401 个 source 文件、5165 个依赖文件；没有 App.tsx source module。只请求 22 个自有 dist static GET，以及各一次已声明的 draft-selection / official-agents 内存 GET；无 WS、写、上传、下载、额外页面或边界错误。未连接实际 backend/model，未装 desktop bridge。

## Q4 的有限观察与失败

STATES 保存五个同步捕获检查点：initial-fixtures → editing-from-real-menu → real-Escape-add-held → real-switch-restores-B-before-input → trusted-B-input-before-late-A-result。实际浏览器记录 7 个 isTrusted 事件（keydown 3、beforeinput 1、input 1、click 2），包含真实菜单、Escape 与 B 输入；不存在用 helper 伪造这些输入的步骤。

释放 late A add/reorder 后，等待“ownerA 没有 queuedEdit 且已经恢复 BACKUP_UNSENT_DRAFT、三个结果已结清”的同步 boolean wait 达到 8000 ms 上限。原始 [FAILURE.txt](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/FAILURE.txt) 为 `Synchronous boolean state wait exceeded 8000ms`；没有放宽断言或再次执行。

在 teardown 之前保存的 [FAILURE-STATE.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/FAILURE-STATE.json) 与 [FAILURE.html](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/FAILURE.html) 显示：

- 活跃 owner 仍是 B，workspaceRoot 仍是 B；B 的完整 live rich draft、File bytes、quote 与 release 前 snapshot 相同，B 评论和 hidden 草稿也相同。B 新输入为 `**B_NEW_TYPED_DURING_A_CANCEL**`，strong mark 和 rich document 保留。
- A owner cache 的 draft 仍为 `ORIGINAL_QUEUED_MESSAGE`，queuedEdit 仍在且 completed=true；A 当前 comments 为空，并没有恢复原 backup 输入/评论。
- backup 本身没有被擦除：仍嵌套保存 `**BACKUP_UNSENT_DRAFT**` 的 rich 文档、`backup-file protected bytes`、原 quote 和 BACKUP_UNSENT_COMMENT。这里的问题是取消后没有恢复到 A 的可用草稿，不能声称所有 backup 数据丢失。
- 三条 A queue cancel/add/reorder 使用三个唯一 command ID，公开 matching command.result 均为 resolved=true、kind=acceptance，held=0、unresolvedKnownQueueCommands=[]；原 queue IDs/payload 和真实 messages 的 before/target/after 顺序已恢复。因此失败不是未收到语义结果或旧 Promise 假真值误判。

失败状态捕获时间为 UTC `2026-11-30T22:14:38.697Z`，即北京时间 2026-12-01 06:14:38.697；File serialization 完成在 `.698Z`。同步 capture 与后续 File byte hydration 没有混用两个状态时刻。

源码解释仍需与 raw 分开：`ui-slice` 的真实 snapshot/restore 克隆 attachment 等外层引用，`queued-message-edit.ts` 用引用比较判定 ownerChanged；该链路能够解释 A 未输入却进入 completed 分支的结果。本次没有读取或改写 private ownerChanged/WeakSet，因此不把推断写成直接记录的私有 flag。

[RESULT.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/RESULT.json) 明确 completed=false、sceneAssertionsPassed=false、cleanupFailed=false。上述 release 后观察是原始失败状态的事后只读核验，不是把未到达的 final-invariants 阶段补成通过，也没有 final.png/PAGE.html 成功产物。

## 清理与完整后置复核

[CLOSED.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/Q4/CLOSED.json) 记录 context 正常 close；4 个自有 headless-shell PID 35288、35289、35290、35291 无 close error、无 observed residual、无 TERM、无 signal error、无 remaining。关闭复核时间 UTC `2026-11-30T22:14:39.102Z`。随后以 PID + creation stamp + full command 重新读取 live ps，精确自有残留仍为空；没有按名称清理其它 Chrome 或进程。

teardown 的 held=0、unresolvedKnownQueueCommands=[]、boundaryErrors=[]、teardownResults=[]。本次所有 owned queue 结果在失败捕获前已结清，没有发送 teardown rejection；teardown 仍和三个 acceptance 结果独立记录，不被算成接受成功。

完整只读后置核验已通过：6 个冻结准备文件、401 个 source、5165 个 dependency、13 个固定依赖 bytes/SHA-256 均匹配；branch/HEAD 为 codex/local-issues-20261129 / 9fd937d0，staged 为空，业务基线未变。旧 frozen queue-browser.md SHA-256 仍为 `5a783d40449ba3ce9d3b08e6c1af801dfa8b8a035ed6d14a8fcccc4f3c2d9215`。记录见 [POST-RUN-VERIFY.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/POST-RUN-VERIFY.json)。旧域、业务、ISSUES、验证器和 Git/index 未编辑。

## 未执行范围与交接

[SUMMARY.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/queue-remaining/attempt-Z5nZba/SUMMARY.json) 仅有 Q4 failed，notExecuted 为 Q5、Q6-same、Q6-other；三者没有 context、输入或 queue 结果，不写通过或失败。Q1–Q3 没有重跑。本域在首失败后停止，后续问题归档与是否另开准备域由主 agent 决定，不在此域改脚本、改断言或重试。

关键原始哈希：FAILURE-STATE `78e5affcb7a1f4ee5682e06e94d3d7a3cf3addf46f5e39fd7445a9aebabfee5e`；RESULT `92f2876009b428ccb077e4f8401d56e5a212f5e3fe106471f962fef785212b6e`；STATES `2a788ab557d82830134fbea1301783a4ef0672af3cbe77471f842ec498cc7fda`；CLOSED `49767b69539de5f417b205c7c8c6a5c1e187ef27fa3ed269d8ac1be3822f9950`；SUMMARY `4960ce1fbe301cf23e71ad0944690d6bc2b9e1094bfe478361f17022b6b23d08`。
