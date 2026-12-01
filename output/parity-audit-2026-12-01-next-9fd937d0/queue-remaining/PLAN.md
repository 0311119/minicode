# Queue remaining：Q4 / Q5 / Q6-same / Q6-other 有限准备计划

状态：仅准备，等待主 agent 全文独立复读与明确执行授权。准备日期为 2026-12-01，Asia/Shanghai。没有构建、浏览器上下文、场景执行、通过结论或新复现证据。

## 范围与基线

项目 `/Volumes/D/MiniCode`，任务分支 `codex/local-issues-20261129`，准备 HEAD `9fd937d091a3964339e205c9874a9d91819e55a7`。业务基线仍为 `8e427803e6d45451e82cba0a01a826f83c85717f`。执行前、每场景前后均检查该分支、基线业务树及依赖哈希；允许准备 HEAD 之后仅有 `output/` 提交或本地修改，不允许新业务文件或业务改动。

本子 agent 仅写当前 `queue-remaining/` 与相邻 `queue-remaining.md`。不编辑 `frontend/`、`backend/`、`desktop/`、`AGENTS.md`、ISSUES、验证器、Git/index，不提交、不合并、不推送、不建 PR。主 agent 负责问题归档与 Git。

旧 `parity-audit-2026-11-30-continuation-8e427803/queue-browser/` 的两个 attempt、raw、prepared-scripts、dist、profiles，以及相邻 `queue-browser.md` 全部冻结。Q1/Q2/Q3 不进入新脚本；Q3 retry 结果仍由既有 ID `FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT` 归档，不新增重复 ID，不重写旧勾选。

## 已重读的真实链路

- `frontend/src.v2/composer/QueuedMessageList.tsx:199`：实际菜单项调用 `beginQueuedMessageEdit`；不是直接调用编辑 helper 来冒充 UI 操作。
- `ComposerTextarea.tsx:210` → `Composer.tsx:505`：真实 Escape 优先进入队列编辑取消；没有 queuedEdit 且仍 streaming 才会进入 Stop。Q5 明确用 idle fixture。
- `queued-message-edit.ts:119` 捕获 backup、Diff 评论和原队列位置；`:200` 的 WeakSet 以 `edit.original` 防重；`:205` 是每次取消时重新捕获当前草稿；`:219` 判断恢复 backup 还是保留 successor 并置 completed；`:227` finally 释放。
- 同文件 `:22` 的 `hasOwnerDraftChanged` 含 rich/attachment/quote 等引用比较；`:42` / `:48` 按 owner 写 active 或 cache；`:56` 恢复当前 wrapper 的最新 backup；`:68` / `:96` 走公开结果等待器 add → reorder；`:278` 安装真实空输入恢复观察器。
- Q4 `stores/chat-slice.ts:668` 的 `applyConversationSwitched` → `ui-slice.ts:799` 的 snapshot → `:816` 的 restore。快照会克隆 attachment/quote 等外层对象，localFile 仍引用原 File。`shared-helpers.ts:1086` 在没有 desktop bridge 时不会调用 trustWorkspace。
- Q5 `composer-slice.ts:100` 的公开 `updateAttachment` → `composer-drafts.ts:74` 递归更新 queued/retained backup。新 queuedEdit wrapper 保留 original 引用。
- Q6 `lib/diff-comment-storage.ts:17`：已有 conversation ID 就直接用 ID 做 scope；不是“会话 ID + workspaceRoot”。`Composer.tsx:1408` 实际挂载 Diff 评论移除按钮；`:1411` 挂载 quote 移除按钮。
- `protocol/ws-outbox.ts:116` 建立结果等待器；`:195` 的 `resolveClientCommandResult` 匹配 ID + command、删除 waiter 并 resolve。`clientCommandIsAwaitingReceipt` 只观测 onReceived，不证明语义结果 waiter 结清，新脚本不使用它作通过标准。
- `Composer` minimal 跳过 catalog effect；Footer 的 official accounts 是公开 HTTP 只读；没有 `getWebSocket()?.sessionId`，所以会话 official binding hook 不 active。stores 初始恢复可发空 workspace 的 draft-selection GET。没有调用完整 App/Sidebar/Electron/backend，也没有改 hook 或私有 pending maps。

这些链路只定义检查点，不证明剩余场景通过。尤其 Q4 的快照引用克隆可能让 ownerChanged 变 true，即使 A 没有实际新输入；本方案保持“B 不被覆盖且 A backup 恢复”的有限断言，不为此放宽断言。

## 明确区分真实操作与叶层夹具

| 范围 | 真实生产入口 | 明确夹具，不作其上游 E2E 声称 |
| --- | --- | --- |
| 队列编辑/取消 | 实际 Composer、菜单 Edit、contenteditable Escape、queued helpers、reducer、outbox | 初始会话/消息/草稿、内存 transport、公开 queue.updated / command.result |
| Q4 导航 | 公开 `applyConversationSwitched` 及真实 snapshot/restore | 不点击 Sidebar，不连接 backend；目标 B 的权威切换由 host 调用公开入口 |
| Q5 上传 | 公开 `updateAttachment` 递归更新 | 只注入上传完成结果；不上传、不读取用户文件、不调用 cloud 或上传 API |
| Q6 上下文新增 | 公开 `setDiffComments`、`setQuotedMessage` | 评论和 quote 新增不冒充 Diff Reader 或消息引用按钮链路 |
| Q6 上下文移除 | 实际“取消引用”“移除所有 Diff 评论”按钮 + recovery | 没有直接清空评论、quote 或 queuedEdit 来制造恢复 |
| 文本/富文档 | 实际 ProseMirror Composer 输入、ControlOrMeta+a、insertText、Backspace | 初始 rich 文档由现有 parser 建立，不伪造输入事务 |

A/B/hidden 的初始草稿各有独立 rich document、quote、真实浏览器 File 及不同内容字节。备份 File 是 `backup-file protected bytes`，B 是 `b-file protected bytes`，hidden 是 `hidden-file protected bytes`。只在新自有 profile 的 storage/IndexedDB 持久化，不载入用户 profile。

初始 A 队列固定 before / target / after 三个 user ID 与 answer ID；target display 为 `ORIGINAL_QUEUED_MESSAGE`，backend 为 `ORIGINAL_SERIALIZED_QUEUE_MESSAGE`，attachments/context_refs 空、quoted_message null。公开 sender 限制每场景恰好 `cancel → add → reorder`，同 owner A、原 target ID 与原 payload；拒绝 start/steer、user_message、interrupt、其它业务命令以及重复 ID。

## 四个场景与预算

按 Q4 → Q5 → Q6-same → Q6-other 顺序。任何一场失败、越界、漂移或清理不确定，保留原失败后停止整个新域，不继续后场，不同域内重试，不更改断言后重新运行。

| 场景 | 关键时序与有限断言 | 新 context 上限 | queue 命令上限 |
| --- | --- | --- | --- |
| Q4 | A 菜单编辑 → Escape/add held → 真实 switch reducer 到 B → B trusted 输入 → A late add/reorder。B 的 live owner/root/rich/File/quote/comments 完整保留；A backup + 原队列位置恢复，不隐式切回 A。 | 1 | 3 |
| Q5 | idle A 编辑/held add → 公开 backup upload 完成。original 引用不变、wrapper 改变；恢复最新 artifact/doc/native attachment/status/File。之后真实 Escape 不重复 add，也不得触发 Stop。 | 1 | 3 |
| Q6-same | held 时真实 A 文本输入 + 同 scope 评论/quote fixture；ACK 后保留 successor 且真实 completed。真实文本清空时 quote/comment 仍阻止 backup；实际先移除 quote，再移除评论，之后 recovery 才返回 backup。 | 1 | 3 |
| Q6-other | held 时只向 B scope 新增评论，不给 A 新输入；A 正常恢复 backup，B 新评论和 B/hidden 草稿保留。 | 1 | 3 |
| 总上限 | 一次构建、最多四个自有 profile，无重试。失败后实际数可以低于上限，不写“全部完成”。 | 4 | 12 |

每 context 额外只读初始化命令上限为 usage.inspect 3、commands.list 1、skills.list 1；必须不含 client_command_id，不能留下未枚举结果 waiter。旧 minimal host 实际为零；这三类不是 queue 接受证明。每 context 静态 GET 上限 64，允许的两个精确 API 各最多 2 次；记录的浏览器输入事件最多 180；runner 显式 operation 数最多 64。

时间上限：一次独立构建 Node worker 120 秒；每场景 active 部分 120 秒，启动单次最多 20 秒、其余操作/等待/快照最多 8 秒且还受场景剩余时间约束；失败状态和 DOM 各最多 8 秒；fixture cleanup 最多 8 秒；context close 最多 15 秒；自有 PID 正常退出复核 3 秒，必要时精确 TERM 后再复核 3 秒。没有 60 秒以上同步阻塞 sleep；worker 异步等待不触发新 attempt。

## 修正 Promise 假真值与证据一致性

旧 runner 的 waitForFunction callback 是 async 且 await File 字节读取。实际安装的 Playwright `playwright-core/lib/coreBundle.js:18397` 直接以 `if (success)` 判断 predicate 返回；Promise 自身为真会提前结束等待。

新 `entry.tsx` 的 `peek()` 完全同步，不读 Blob 字节；新 waitForFunction callback 同步调用 peek 和 predicate，并强制最终类型是 boolean。任何 Promise/thenable 或非 boolean 均抛错，而非当作成功。state stage 名称不产生 completed，也不据 stage 推断恢复。

`snapshot()` 第一段同步读取并 detach live、ownerA/B、cache、hidden、comments、queue、commands/results、held、identity controls、DOM/selection/buttons/inputEvents；同一 capture 记录 revision/performance/ISO。只在这之后读取已经捕获的不可变 File 引用的 arrayBuffer 并记录 bytes/text/SHA-256。不会在 File await 之后再读取另一时刻的 comments、commands 或 DOM 来拼接成一个“状态”。

接受标准是三个唯一 owned queue command ID 的三个匹配 public command.result 都返回 `resolved === true`、kind=acceptance、held=0、unresolvedKnownQueueCommands 为空，同时真实 draft 和实际生产 messages 符合场景断言。已有 outbox 没有公开枚举所有 private waiter 的接口，所以结论只针对 sender 严格枚举的本域命令，不借 receipt 标志声称全系统无 waiter。

teardown 给已知 held/scheduled 自有命令的终止性 rejection 单独标记 kind=teardown，不计入接受证据。任何 teardown 未知 waiter/错误会失败。`completed` 只能在场景断言、证据保存、源码/依赖检查和清理全部确认后为 true。

## 网络、依赖与构建边界

不启动 TCP server。浏览器 route 从该新 attempt 的 `dist/` 读取并内存 fulfill；真实 static 路径必须仍在 dist 下，拒绝缺失文件、其它扩展、非声明 query 或 symlink 逃逸。

只允许以下内存 GET API，无 fallback：

- `https://queue-remaining-api.invalid/api/llm/draft-selection?workspace_root=`：固定空 models/commands/features，默认 queue-fixture。
- `https://queue-remaining-api.invalid/api/official-agents`：固定空 connections/providers，无 query。

其它 method/endpoint/query/origin/缺失 static 全部 abort 并令场景失败，包括 POST/PATCH/PUT/DELETE/OPTIONS、upload、cloud、导出/下载及所有 WebSocket。禁止新的 popup/page，不载入全 App，不装 desktop bridge，不提供 sessionId。

依赖来自现有 `/Volumes/D/MiniCode/frontend/node_modules`，版本 Node v26.13.1 / Vite 8.3.5 / Playwright 1.60.0。全部固定入口、Vite/Playwright 相关实现、Node 可执行文件和 headless-shell 的本次只读 hash 在 `DEPENDENCIES.json`；执行 preflight 校验这些固定 hash，不安装、不 externalize、不搜索系统 Chrome、不使用用户 profile。

唯一 Chromium 可执行文件为 `/Users/wujiawei/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell`，SHA-256 `aa25f2e795c02d5cb5ef5d6987745cc5bbe7d8bea58827390c7a4c81c8d2dd7b`。不借缺失的 full chromium-1223 路径进行下载或替换。

build 配置 configFile=false / envDir=false / publicDir=false，Babel 外部配置关闭，PostCSS 显式空配置，outDir/cacheDir 均为当前 attempt，不清空其它输出。`Vite node.js:37789` 明确支持 envDir=false；`node.js:29483` 的 dedupe 以 output root 为 basedir，所以保留 dedupe 但必须显式 alias：

- `@queue-product` → `/Volumes/D/MiniCode/frontend/src.v2`。
- `react` / `react-dom` → 各现有 package directory，覆盖 JSX runtime/client 子路径。
- 精确 `prosemirror-state` → `/Volumes/D/MiniCode/frontend/node_modules/prosemirror-state/dist/index.js`。
- 精确 `prosemirror-view` → `/Volumes/D/MiniCode/frontend/node_modules/prosemirror-view/dist/index.js`。
- 精确 `prosemirror-view/style/prosemirror.css` → 对应现有 CSS 文件。

不改成 require.resolve 的 PM CJS 入口，不扩大 fallback。构建记录所有真实可达 `frontend/src.v2` source 与 `frontend/node_modules` dependency 文件 hash，过滤虚拟 ID、剥离 query 后按实际文件记录；构建完成和各场景前后验证。reviewed PLAN/DEPENDENCIES/entry/build/run/index 的 hash 也写入 attempt 并每场景校验。

## 自有进程、失败停止与落盘

`run.mjs` 只有显式 `--execute-reviewed-plan --plan-sha256=<全文复读的 PLAN SHA-256>` 才可进入执行。它创建一个全新 mkdtemp attempt；不复用旧 attempt/profile，不后台自动重试。

构建由直接 spawn 的独立 Node worker 执行一次。超时只可对启动时记录且当前仍为本 runner 子进程、PID/creation/full command 完全匹配的该 worker 发 TERM；没有按 Node 名称批量 kill。若无法确认 identity，不发信号，报告失败；未知/遗留 build 子进程仅记录，不猜测或扩大清理。构建失败不开始 Chromium。

每 context 启动后以及 finally（包括 launch 未返回 context 时）采集本 runner 进程树。context.close 后再次采集；PID 清理只针对该树记录的预声明 headless-shell 可执行文件，发送前复查 PID + creation stamp + full command。没有 broad kill、SIGKILL 或用户 Chrome 操作。出现残留（即使精确 TERM 后退出）、close error、信号错误、未清楚记录的 waiter 或边界错误都停止域，不启动后续 context。

失败先保存 FAILURE.txt、捕获当时 FAILURE-STATE/DOM（若仍可访问），再 teardown 与 close。保存受限失败也单独记 CAPTURE-FAILURE，不能把缺失捕获补成通过。RESULT 中独立记录 sceneAssertionsPassed / cleanupFailed / completed；SUMMARY 列明未执行场景。

保存：准备脚本哈希、PREFLIGHT、BUILD stdout/stderr/process/result、SOURCE/DEPENDENCY 模块、逐场景 STATES、REQUESTS、commands/frames/results/input（随状态及结果保存）、FAILURE、PAGE、final.png、PROCESSES/PROCESSES-FINALLY、CLOSED、RESULT、SUMMARY。所有资料仅在新的 attempt 下，保留失败原文；未生成的资料仍标为未执行。

## 本次准备交接

主 agent 必须全文读 `PLAN.md`、`DEPENDENCIES.json`、`index.html`、`entry.tsx`、`build.mjs`、`run.mjs` 和相邻 `queue-remaining.md`，特别核对同步等待、Q4 owner 快照、Q5 wrapper/File、Q6 scope/UI、队列结果结清、叶层 fixture、路径/网络白名单、时间/命令预算、launch failure cleanup 和 build-worker 超时 identity。

只允许准备阶段语法检查、依赖路径/哈希读取、文本和 Git 只读检查。当前没有 component build，也没有 browser/产品执行。全文复读与授权之前停在这里；授权后最多执行一次本计划，失败则返回主 agent 归档，不重试。
