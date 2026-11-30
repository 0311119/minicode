# 用户消息编辑与队列恢复：续审结果

2026-11-30，本域执行基线为 `8e427803e6d45451e82cba0a01a826f83c85717f`，目录 `/Volumes/D/MiniCode`，分支 `codex/local-issues-20261129`。本域没有新增产品缺陷，没有修改业务源码、原测试、旧 Issue 勾选或修复 commit，也没有 Git/index 写入、后端/模型调用或原生 UI 操作。

最终 **61/61 用例通过**：当前原用户消息链 30、原队列链 25、补充 U2–U7 6。这里的通过是限定组件/公开协议夹具证据，不代表全 App 或旧设计全部验收完成。U2–U6 补上实际 Cell/ProseMirror/owner 导航链；U7 的 `native_completion:unknown` 注入不能由当前普通编辑路径的生产者产生，只计健壮性观察。Q1–Q6 仍有下述真实输入与 owner 条件缺口。

## 证据与执行

本次从[原复核设计](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-user-queue-edit-fix-design-6a3becc6/DESIGN.md)继续，扣除[旧 U1 复核结果](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-user-queue-edit-recheck-6a3becc6/REPORT.md)和后来记录的 ReadingContext/document 身份核对；没有把旧版本的反例当作当前版本通过，也没有重写旧封存证据。

| 本次运行 | 原始结果 | 判读 |
| --- | --- | --- |
| 首次补充用户链初始化 | [USER-RESULTS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/USER-RESULTS.json) | 0 用例，初始化失败。前缀别名错误改写了 `prosemirror-view/style/prosemirror.css`；不能算产品失败或通过 |
| 修正 CSS 别名后的补充用户链 | [USER-RESULTS-RUN02.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/USER-RESULTS-RUN02.json)、[OBSERVATIONS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/OBSERVATIONS.json) | 6/6；保留，不被最终运行覆盖 |
| 首次原 55 项回归 | [EXISTING-RESULTS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/EXISTING-RESULTS.json)、[终端失败输出](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/EXISTING-TERMINAL.txt) | 24 通过、1 失败；逐项结果另有 5 pending、25 skipped，因 bail 未完成。队列 PM 初始化出现 CJS/ESM 不同 keyed plugin 实例，随后出现空 input 的级联 TypeError；不登记产品缺陷 |
| 最终统一精确 ESM 别名运行 | [FINAL-RESULTS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/FINAL-RESULTS.json)、[OBSERVATIONS-RUN03.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/OBSERVATIONS-RUN03.json) | 3 个文件、61/61、0 failed、0 pending。最终新场景保存 15 个阶段观察与完整生产生成的 user_message 命令 |

只修正本域[独立 Vitest 配置](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/vitest.config.mts)：`prosemirror-state`、`prosemirror-view` 改为正则全名匹配各自 ESM `dist/index.js`，不再误改 CSS 子路径或混用模块实例。没有为通过测试改业务断言或业务文件。最终运行命令如下，工作目录为 `/Volumes/D/MiniCode/frontend`：

```sh
NODE_OPTIONS=--no-experimental-webstorage node ./node_modules/vitest/vitest.mjs run \
  --config /Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/vitest.config.mts \
  --maxWorkers=2 --reporter=json \
  --outputFile=/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/FINAL-RESULTS.json
```

实际版本：Node v26.13.1、Vitest 4.1.12、React 18.3.1、JSDOM 29.1.1、prosemirror-state 1.4.4、prosemirror-view 1.42.6。NODE_OPTIONS 仅作用于该测试进程，使 JSDOM 使用自己的 Web Storage；没有改用户环境。独立配置的 envDir/cacheDir 指向本域，PostCSS 显式为空，没有加载产品 Vite/dotenv/PostCSS 配置。

[只读请求边界](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/read-only-io.setup.ts)只提供 `GET /api/llm/draft-selection?workspace_root=` 的声明夹具，其他 fetch 记录并抛错。最终各文件的边界记录为 [io-91d6ac59](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/io-91d6ac59-bee8-4317-b813-27400514b18d.json)、[io-0953be2d](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/io-0953be2d-21d5-459e-90c6-6e53ba8667f7.json)、[io-11ab8525](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/io-11ab8525-02db-4a42-b4df-3a29af16d6f2.json)，均为 denied=[]、实际网络请求 0；补充测试自己的启动请求另记于最终 OBSERVATIONS。该请求不计为真实配置域验收。

## 用户消息：真实调用链与覆盖

[补充测试](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/user-edit/UserMessage.continuation.test.tsx)挂实际 `UserMessageCell`、生产 turn projection 和 `TranscriptReadingContext`。编辑从真实按钮进入，文本替换经过 PM selection 和实际 paste handler，提交用 Enter/按钮；没有直接 setDraft 冒充用户输入。导航调用真实 `applyConversationSwitched`，不是只替换组件 props。JSDOM fireEvent 与 selection 事务仍不是 OS/browser trusted 输入，不声称 Sidebar 或全 App 导航。

实际链为 [UserMessageCell.tsx:119](/Volumes/D/MiniCode/frontend/src.v2/chat/cells/UserMessageCell.tsx:119) → [UserMessageEditor.tsx:33](/Volumes/D/MiniCode/frontend/src.v2/chat/cells/UserMessageEditor.tsx:33) → [editUserMessage.ts:64](/Volumes/D/MiniCode/frontend/src.v2/chat/editUserMessage.ts:64) → [sendChatMessage.ts:404](/Volumes/D/MiniCode/frontend/src.v2/chat/sendChatMessage.ts:404) → 生产格式保存函数、outbox 和 [admission reducer:777](/Volumes/D/MiniCode/frontend/src.v2/chat/sendChatMessage.ts:777)。底层 IndexedDB API 由既有 setup 的 fake-indexeddb 提供，测试生产保存/事务完成/派发顺序，不是用户真实磁盘数据库或冷恢复。transport/会话初值和公开 result 是明确夹具；业务锁、rich document、ReadingContext、store 和 reducer 均未替换。

| 原设计项 | 当前证据 | 可以确认 / 尚不能确认 |
| --- | --- | --- |
| U1 receipt 前重挂防重 | 最终原 30 项中 `preserves pending edit state across remounts...` 通过；之前 U1 身份复核保持原结论 | pending 前后取消/发送按钮禁用、aria-busy、同 retry target 仅一命令。原例 props 重挂不能冒充真实导航；本次 U3 补导航 reducer，但不是同一个 receipt 前完整场景 |
| U2 receipt 后重挂 | 新例通过，3 阶段、1 命令 | receipt 不结算 admission；持续挂载及重挂的 Enter/发送均被阻止，接受后原行隐藏。remount 的 document 引用变化、旧 ReadingContext key 仍在均如实记录，不能写成所有接受都会删除旧 key |
| U3 A/B 独立 owner | 新例通过，2 阶段、1 个 A 命令 | 真 A→B→A→B reducer 导航；B 可编辑，A 仍 pending；B 可见时接受 A 不改 B 内联 document、主 draft、A owner draft、隐藏 workspace draft。主/其他草稿 File bytes 用 `.text()` 核对，不以 JSON 中 `{}` 等同 File |
| U4 明确拒绝后重试 | 新例通过，2 阶段、2 命令 | 注入 admitted:false/error 后原 history/draft 保留、锁释放；真实 Enter 恰一新-ID重试、retry target 不变、格式先保存，第二接受后 key 清除 |
| U5 明确取消后重试 | 新例通过，2 阶段、2 命令 | 注入 cancelled:true/warning 后恢复重试，第二接受；这里是公开结果夹具，不是用户按 Escape 发起后端取消 |
| U6 pending Escape | 新例通过，2 阶段、1 命令 | Escape 收起并清旧编辑 key，不发后端取消；重开、paste 新文档仍被原消息锁阻止；旧接受不误清更新的 ReadingContext draft。旧行消失之后如何从实际 UI 重新访问该新稿，尚未验收 |
| U7 unknown | 新例断言通过，4 阶段、2 命令；仅健壮性观察 | 注入 unknown 后按钮恢复、重挂 Enter 发第二个不同 client/user ID 的命令；第一晚到接受与第二明确取消分别结算。不能证明真实普通编辑会收到此 native result，更不能证明后端执行两次 |

补充六例每例结束前结算已产生的等待命令，并断言 `clientCommandIsAwaitingReceipt=false` 与原消息 pending 锁已释放；测试 reset 只用于下一例初始化，不用于掩盖等待中的命令。原 30 项还覆盖 saved-format 与 global 冲突、rich document/selection、composition、提交快捷键、public envelope 的附件/引用/review 重试和隐藏 owner 提交；这些是各自限定现有测试，不是本次新增六例都执行了附件变化或完整 UI 操作。

### U7 生产者合同校正

旧设计把 `native_completion:unknown` 作为 unknown 候选，但当前代码不能将它等同普通编辑真实 outcome：

1. [editUserMessage.ts:81](/Volumes/D/MiniCode/frontend/src.v2/chat/editUserMessage.ts:81)始终传 `retryFromMessageId=original.id`，生产命令有非空 `retry_from_message_id`。
2. [command_dispatcher.py:2115](/Volumes/D/MiniCode/backend/ws/command_dispatcher.py:2115)的本地 slash 路由明确要求 **not retry_from_message_id**；所以普通 edit 不能进入此路由。
3. [command_dispatcher.py:1670](/Volumes/D/MiniCode/backend/ws/command_dispatcher.py:1670)的 native completion 发射器在 local slash 未捕获结果时发 unknown，实际 shape 含 `admitted:false`、warning 和 slash_command；本例注入的是 success + native_completion:unknown，未含这些生产字段。
4. [sendChatMessage.ts:640](/Volumes/D/MiniCode/frontend/src.v2/chat/sendChatMessage.ts:640)将注入 unknown 留待晚到记录；[editUserMessage.ts:93](/Volumes/D/MiniCode/frontend/src.v2/chat/editUserMessage.ts:93)随后释放 Promise 锁，解释观察到的客户端行为，但不能建立正常 edit 可达反例。普通重试另有[后端 transition/latest-user 防线](/Volumes/D/MiniCode/backend/ws/command_dispatcher.py:2235)，本域也未执行它。

因此 **0 新 Issue，U7 不是完整 unknown 验收**。真实 receipt 后 timeout、断线/重连、canonical 恢复及其与不同新-ID重试的关系仍未测；不能据此撤掉已完成的 pending-remount 修复勾选。U2 的旧 key 与 U6 的新稿保留亦未构成已证明的可见数据丢失，本域不重新登记旧 ReadingContext 身份候选。

## 队列：回归通过不等于真实 Composer 验收完成

本次仅重跑[原 queued-message-chain.test.tsx](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-chain.test.tsx)，未新开 Chromium 宿主、未重走旧反例的 trusted 输入，没有新增 Q5/Q6 动态例。大部分队列场景直接调用 begin/cancel/send helper 或写 store 来安排 draft，不可写成真实 Composer 菜单/键盘流程。

当前真正调用链为 [Composer.tsx:505](/Volumes/D/MiniCode/frontend/src.v2/composer/Composer.tsx:505)优先处理 queuedEdit Escape → [queued-message-edit.ts:200](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:200)按 original WeakSet 去重 → queue.add → queue.reorder → owner draft/completed 判定 → [Composer 安装 recovery:158](/Volumes/D/MiniCode/frontend/src.v2/composer/Composer.tsx:158)及[空稿恢复:278](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:278)。这些主 Composer caller 本次静态读取，不冒称均被动态挂载。

| 原设计项 | 原 25 项已通过的证据 | 停止前仍缺的验收条件 |
| --- | --- | --- |
| Q1 无新输入取消 | helper 复原原队列 ID/内容/邻序、旧 draft、File bytes 和旧 diff comment；无 user_message | 实际 Composer 队列菜单进入、实际 Escape hold/add/reorder；editor/store/owner cache 与 comments 一起恢复，恰一次，无模型发送 |
| Q2 重复 Escape + 新稿 | `:461` helper 重复取消去重；直接 store 新稿、completed、ACK 后取消 no-op、store 清空后自动还 backup 均通过 | 实际 Composer 重复 Escape、真实新文本/格式输入、ACK 后再次 Escape；PM/richDraft/owner cache 不被覆盖，真正清空/消费后 backup 可由 UI 返回；不能用 setState/setDraft 替代 |
| Q3 add 失败再重试 | `:519` helper add error 保留 draft/queuedEdit 通过 | 实际输入与可见错误、失败无 reorder、锁释放后真实再次 Escape，恰一次成功恢复，原队列顺序/新稿均不丢；原例没有成功重试 |
| Q4 A pending 时切 B | `:498` 直接改 conversationId/draft，证明 A backup 写入 A workbench、B 文本保持 | 实际 applyConversationSwitched 与 B PM 输入；晚到 A 结果不得切回 A、改 B document/cache/附件/comment，恢复命令全属 A |
| Q5 backup 上传完成 | `:254` send/cancel/undo 三例用公开 updateAttachment 完成 backup 上传：queuedEdit 外壳变化仍正常恢复最新 ready/artifact，undo/redo 后更新也覆盖 | 实际 Composer 入口/取消动作，证明 **original 身份稳定而外壳更新** 不误判新稿，最新 File/artifact/status 与 owner cache 一致；ACK 后重复 Escape 不重复恢复。实际上传网络不在此验收范围 |
| Q6 comment/quote owner 与延迟恢复 | 旧 comment 的普通 backup 恢复有 helper 正控；当前相同 owner 新 comment dirty 判定只静态读取 | hold 时同真实 scope 加新 comment，保留可见新文/引用；ACK 不清它们、completed 保持；清空文本但仍有 quote/comment 时不还 backup，真实清空/消费所有相关输入后才还 backup；异 owner comment 对照不得让 A 误判 dirty，且晚到 A 不改 B。尚无这组专项动态证据 |

Q5 的真实更新来源为 [composer-slice.ts:100](/Volumes/D/MiniCode/frontend/src.v2/stores/composer-slice.ts:100) → [composer-drafts.ts:74](/Volumes/D/MiniCode/frontend/src.v2/stores/composer-drafts.ts:74)递归更新 backup，cancel dirty 比较使用 `queuedEdit.original` 而非外壳对象。Q6 的 scope 必须按[getDiffCommentScope:17](/Volumes/D/MiniCode/frontend/src.v2/lib/diff-comment-storage.ts:17)建立：有 conversationId 时直接用 conversationId，只有无会话的工作区草稿使用 window-owned normalized workspace；**不是 conversation+workspace 复合 key**。同一会话改变 root 不能伪造异 owner 对照。

旧 `FE-USER-EDIT-PENDING-REMOUNT-RESUBMIT` 和 `FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT` 的既有勾选/6a3becc6 修复记录原样保留。此表只明确独立复核尚未走完的条件，不把证据缺口虚构成产品缺陷，也不据此标记全设计完成。

## 收尾核对与限制

收尾再次确认 show-toplevel、branch、HEAD 与执行基线相同，`git diff --name-status` 和 `git diff --cached --name-status` 均为空；相关用户/队列业务、原测试和后端 producer 对 HEAD 的 `git diff --quiet` exit=0。本域只新增/调整自己的审计文件，没有共享业务更改、Git 提交/推送、PR 或 GitHub Issue 发布；正式 issue 文件由 Root 汇总。

本域未验证全 App、Sidebar trusted 导航、OS IME、冷恢复、真实 60 秒超时/断线/重连、后端幂等/执行次数、真实上传、DiffPanel 评论 UI、原生 Codex 同场景 A/B、截图像素/布局/动画、async Stop/context 或已冻结的 Config 失败域。没有为了覆盖缺口启动其他 profile 或扩大业务修改。最终测试临时 cache 已清理；原始成功/失败结果、输入测试和边界记录均保留。
