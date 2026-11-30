# 队列 Composer 浏览器续审：方案与执行记录

2026-11-30。Root 已全文复读并批准下述 7 场、最多 22 个队列命令的有限方案，以及分支拒绝/启动失败清理防护。当前执行过 2 个独立新 attempt：第一轮仅构建失败；明确依赖绑定小修后第二轮构建成功，**Q1/Q2 通过，Q3 成功重试后新稿被 backup 替换而失败，Q4/Q5/Q6-same/Q6-other 未执行**。实际浏览器执行 3、通过 2、失败 1、未执行 4，共 10 个队列命令，三场自有 context 均正常关闭且无残留。Q3 已由主 agent 独立复读原状态、公开帧、源码及旧 ID，沿用原 ID 记录复验补充，仍待修复；不新增重复产品 ID，也不改旧 `[x]`。本 agent 只写本页和 `queue-browser/`，已完成的 user-edit.md、原测试/业务、正式 ISSUES、Git/index 和旧封存失败域不变。

## 第一次执行：构建失败，未进入浏览器

新域为 `queue-browser/attempt-IJnd1o`，只执行一次组件构建，进程退出码 1；不就地重试、不运行该 partial dist。原始[BUILD-FAILURE.txt](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-IJnd1o/BUILD-FAILURE.txt)记录 `Rolldown failed to resolve import "react" from .../queue-browser/entry.tsx`；原始[PREFLIGHT.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-IJnd1o/PREFLIGHT.json)记录指定分支、2052225c 文档 HEAD、8e427803 业务基线、空暂存区、Root 的 ISSUES.md/verify-audit.mjs 两项既有修改，以及 headless-shell hash。

此失败在 `run.mjs` 的 buildProbe 前置调用发生。只有构建成功后才创建 Q1 目录并调用 launchPersistentContext；本域没有 Q1/profile，也没有原始 RESULT/SUMMARY/CLOSED。实际 context 0、队列命令 0、Q1/Q2/Q3/Q4/Q5/Q6-same/Q6-other 全未执行；不存在可伪造补写为“通过”的场景或关闭结果。失败文件 SHA256 为 `8d81222ecd734cf22ec81a1e1d87843a26eadf2531b3aa0670e09379e3f9c669`，PREFLIGHT 为 `748e9e3c79dfa21c49ba334599712d4b4b45f5aae98e19755d0e18b5e00379bd`。执行时的四个宿主文件另逐字保存于本域 `prepared-scripts/`，是审计溯源文本，不执行其中旧 runner。

归因限于宿主准备：entry 位于 output 域，裸 React import 不在 frontend/node_modules 的祖先解析范围；只读 createRequire 已确认 `react`、`react/jsx-runtime`、`react-dom/client` 均可从既有 frontend 依赖解析。业务源码对 8e427803 仍无差异，因此不是队列产品失败。初次仅绑两条 React 包目录的提议经 Root 复读进一步收紧：真实 Vite `node.js:29483` 的 dedupe.includes(pkgId) 会把裸包及 deep import 的 basedir 都设为 output root，PM/CSS 也须显式绑定。

Root 已授权只修 build.mjs 的 alias 为数组：`@queue-product` 原路径不变；react/react-dom 指向既有包目录并保留 jsx-runtime/client 深路径解析；精确的 prosemirror-state/prosemirror-view 指向既有 `dist/index.js` ESM（不取 require.resolve 得到的 .cjs）；精确 `prosemirror-view/style/prosemirror.css` 指向既有 CSS 文件。目标文件只读确认存在，不 install/externalize，不改变 dedupe、断言、I/O、7 context/22 命令预算。此明确小修获直接另建一次新 attempt 的执行许可；第一次失败域及其 partial 输出和逐字脚本快照不变，任何新的准备或 gate 失败仍保存即停。

## 第二次执行：2 通过、1 失败、4 未执行

新域为 `queue-browser/attempt-AYo6BQ`，执行同一显式命令，组件构建成功，仅进入 Q1/Q2/Q3；Q3 断言失败后进程退出码 1，未继续后四场、未修改断言或再运行。原始[SUMMARY.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/SUMMARY.json)与[完整 runner 输出](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/RUNNER-OUTPUT.txt)保留。每场有原始 RESULT/STATES/REQUESTS/PROCESSES/PROCESSES-FINALLY/CLOSED；Q1/Q2 有最终截图/HTML，Q3 有 FAILURE.txt/FAILURE-STATE.json/FAILURE.html，没有把失败阶段命名当成通过。

| 场景 | 原始结果与有效观察 | queue 命令 / public 帧 |
| --- | --- | --- |
| Q1 | [RESULT](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q1/RESULT.json) completed=true，5 个状态；真实菜单/Escape、原队列身份与邻序恢复；最终 backup rich/quote/comments 与初始相等，File bytes 对照保持 | 3 / 10 |
| Q2 | [RESULT](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q2/RESULT.json) completed=true，8 个状态；hold 重复 Escape 无重复 add，受信文本/加粗的新 rich 保持到 ACK/后续 Escape，缓存一致；真实 Backspace 消费后 backup 返回 | 3 / 10 |
| Q3 | [RESULT](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q3/RESULT.json) completed=false，7 个状态；首次 error 后新稿保持，真实 Escape 新-ID 重试也保持到 held 阶段；成功 ACK/reorder 后新稿被 backup 替换，`run.mjs:185` 新稿断言失败 | 4 / 11 |
| Q4/Q5/Q6-same/Q6-other | 未建场景目录、未启动 context、未执行；既有 helper 正控不冒充本批浏览器通过 | 0 / 0 |

本次三个 context 均各只导航一次。出站命令全是声明的 queue.cancel/add/reorder，共 10 个，没有 user_message/start/steer/Stop 或未知命令。每场只读取一次 draft-selection 空 workspace 与一次 official-agents 的声明内存 GET；所有其他请求为自有 dist 静态 GET，REQUESTS 无 aborted/非 GET，page/console/transport boundary errors 均空。受信输入事件实际计数为 Q1=2、Q2=17、Q3=9；Q2/Q3 各有真实 beforeinput/input，新稿不是 store/DOM 注入。

### Q3：命令、公开帧与新稿取证

以下编号均为 **从 1 起**，对应 [Q3/STATES.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q3/STATES.json) 内 `commands[]` / `frames[]` / `states[]` 的顺序；原数组从 0 起。原队列目标始终 `queue-answer-target` / `queue-user-target`，所有 queue 命令 owner 均为 A。两个 add 都只运输原 `ORIGINAL_SERIALIZED_QUEUE_MESSAGE` / 显示 `ORIGINAL_QUEUED_MESSAGE`，新文字没有被发送或消费。

| 命令编号、client_command_id | 对应公开帧与结算 | 可核阶段 |
| --- | --- | --- |
| #1 queue.cancel，`cmd_bb358e3268d640c2a7e82804e35dd1b3` | frame #1 cancelled；#2 cancel result success/cancelled=true/resolved=true | state #2 真菜单进入 original 编辑稿 |
| #2 首次恢复 add，`cmd_9b8c2381b1b54a55b8b469335110a55d` | 暂扣时只有 #1–2；释放为 frame #3 error/queued=false/`OWNED_RESTORE_REJECTED`/resolved=true，没有 queued/reorder | state #4 新稿已输入；#5 首次错误仍保留新稿，UI 错误可见 |
| #3 真实 Escape 后 retry add，`cmd_2011b161770f434f928de278767b3a61` | 新 client ID、相同 original；state #6 仍 held=1。释放后 frame #4–6 是 before/after/target 的 queued 投影（目标先 position=3），#7 retry add success/queued=true/resolved=true | state #6 pending 新稿/rich 身份仍保持；不是就地改命令或手调 cancel helper |
| #4 queue.reorder，`cmd_3bacb53500df4f149ab598fd4cb22ed6` | frame #8–10 是 before/target/after，目标恢复 position=2；#11 reorder success/reordered=true/resolved=true | state #7 与随后 FAILURE-STATE 均已是 backup；原队列仅一个目标、原文与邻序正确 |

| 状态 | live / UI / selection | queuedEdit / rich / cache |
| --- | --- | --- |
| #4 受信新输入、#5 首次 error、#6 retry held | live/UI=`NEW_TYPED_WHILE_CANCEL_PENDING`；rich selection `{start:30,end:30,composing:false}`，DOM selection anchor/focus=30 | queuedEdit 存在，completed 字段 **absent**；originalStable=true、checkpointRichStable=true；A cache 仍是此前 original 编辑稿，不能误说 pending 新稿已同步到 cache |
| #7 `accepted-keeps-successor`（仅预先阶段名，实际失败） | live=`**BACKUP_UNSENT_DRAFT**` / UI=`BACKUP_UNSENT_DRAFT`；rich selection 21/21，DOM anchor/focus=19；strong backup document 取代新稿 | queuedEdit=null、checkpointRichStable=false；live/cache 同为 backup，BACKUP_UNSENT_COMMENT 与 backup File 回来 |
| 后续原始 [FAILURE-STATE](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q3/FAILURE-STATE.json) | 再次取证仍是 backup + rich selection 21/21 | queuedEdit=null，live/cache 同 backup；hiddenStable/backupFileStable=true，原队列 before/target/after 正确 |

Q3 新文本输入后只有真实 Escape 重试，没有后续 Backspace/Send/清空输入；故不能把成功回执后的替换解释为新稿已消费。失败发生于断言 `last.live.draft.includes("NEW_TYPED_WHILE_CANCEL_PENDING")`，原始[FAILURE.txt](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q3/FAILURE.txt)保留。该状态捕获早于 teardown；closeFixture 未注入任何 teardown result（held=0、teardownFrames=[]），不能用关闭过程解释覆盖。

### 源码归因与旧 ID 去重

真实调用链为 [Textarea Escape:210](/Volumes/D/MiniCode/frontend/src.v2/composer/ComposerTextarea.tsx:210) → [Composer queuedEdit 分支:505](/Volumes/D/MiniCode/frontend/src.v2/composer/Composer.tsx:505) → [cancelQueuedMessageEdit:200](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:200)。该分支仅调用 cancel helper、不会进入 Stop，也没有宿主调用 helper 或给“用户新稿” setState。

`cancelQueuedMessageEdit:205` **每次调用**捕获当前 ownerDraft，`:206–207` 新建 initialComments/ownerChanged=false，`:208–213` 只跟踪本次 await 区间相对此新基线的变动。首 add error 经 [addMessage:68](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:68) 的 queued/success 检查 throw，`:223–225` 只 toast/return false；[finally:227](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:227) 删除 WeakSet 并取消订阅。原 edit/backup 留着，但第一次等待时“用户已经写了新稿”的布尔只在局部闭包，没有跨失败保留。

因此第二次真实 Escape 用 state #6 的 **新稿**重新作为 initialDraft；如果第二次等待没有再输入，它相对此基线不再是 changed。成功 [restoreQueuedMessage:96](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:96) 的 add→reorder 后，original 身份仍匹配，[:219](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:219) 的 `!ownerChanged || isOwnerDraftEmpty` 可走 restoreBackup，而不是保留并置 completed=true。[:56](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:56) 整份写回旧 backup/comments，[:48](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-edit.ts:48) 同时替换 active A 与 A cache，吻合 state #7/FAILURE-STATE。这里是 **源码推导的局部基线丢失原因**，未插桩读取内部 ownerChanged，不能把推导写成观察到该内部变量值。

旧共享清单[原条目 :3393](/Volumes/D/MiniCode/output/parity-audit-2026-11-27-c40cbfc/ISSUES.md:3393) 已 `[x] FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT`（6a3becc6），其原验收明确要求保留恢复失败重试。旧浏览器 rejected 正控止于首 add error，没有随后成功 retry；当前 [chain:461](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-chain.test.tsx:461) 只测单次成功期间新稿、ACK 后 no-op 与清空恢复，[chain:519](/Volumes/D/MiniCode/frontend/src.v2/composer/queued-message-chain.test.tsx:519) 错误正控也止于保留编辑稿/原身份，没有再成功调用 cancel。Q2 已补单次成功的真实浏览器正控；Q3 补的是原保护合同下“首 error→新 ID retry→success，沿用同一新稿”的遗漏组合，适合挂 **原 ID 的剩余重试边界/待复审证据**，不生成重复新 ID，不改旧 `[x]` 或否认整批 6a3becc6 正控。当前 AUDIT-QUEUED-EDIT-CANCEL 的 Q3 与后四项仍不能勾全。

### 等待宿主与关闭证据边界

只读复核发现本次 [run.mjs:139](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/run.mjs:139) 的 waitState 给 page.waitForFunction 返回 async inspect predicate。已装 Playwright 1.60.0 的 [coreBundle.js:18397](/Volumes/D/MiniCode/frontend/node_modules/playwright-core/lib/coreBundle.js:18397) 直接 `if(success)` 判断 Promise 并 fulfill，而不是等待布尔为真再轮询。因此 **waitState 返回和预先阶段名不能作为已采到 completed=true 的证据**；Q3 原始 states #4–6 的 completed 字段 absent，#7 已 null，没有保存 completed=true 瞬间。Q1/Q2 的最终 rich/缓存/队列保护是原 runner 的直接 snap 断言及已保存状态，限定为实际观察成功；不额外声称所有 async 等待 gate 已证明时序正确。本次不修此等待 helper、不重跑、不放宽断言；未来任何重新验收先审此宿主限制。Q3 的失败事实是两个原始取证都已替换为 backup，并与 retry 基线源码一致，不靠阶段名字证明。

三个 [Q1 CLOSED](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q1/CLOSED.json)、[Q2 CLOSED](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q2/CLOSED.json)、[Q3 CLOSED](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/attempt-AYo6BQ/Q3/CLOSED.json)均为 contextReturned=true、closeError=null、remaining=[]、signalled=[]。PROCESSES + FINALLY 记录 runner PID 2477 的每场 4 个 headless-shell 身份，共 12 个，creation stamp 与 command 明确；正常 close 后全部已退出，没有 TERM 或广泛 kill。teardown 全部 held=0/boundaryErrors=[]/teardownFrames=[]。

第二次执行脚本逐字保存于本域 prepared-scripts：build SHA256 `73481ddad08969ec021af48d090d2ad5280d4400e0b50b8b3bd55af2728f9dbc`、run `b9c664576b226e78ef6665201b3a4af802b5226e5e0736726af02f2e2e25eaae`、entry `81383a48112b112eaf3bc21af2f41e911f93fa828ac88988f4e7bd6782d116df`。构建记录 403 个非 node_modules 可达本地源码 hash；失败后另做只读 verifyModules + preflight 全部匹配，仍为指定分支/2052225c、8e427803 业务无差异、index 空，Chromium hash 与执行前相同。旧首轮失败文件及快照不变；所有截图仅状态佐证，不认证像素、完整 App/Sidebar、上传网络、真实后端、云 provider、原生 UI 或冷恢复。

执行时文档 HEAD 为 `2052225cd03d913b4a363ffac1448283a6ff68bb`，业务基线仍为 `8e427803e6d45451e82cba0a01a826f83c85717f`。Root 的 2052225c 只提交 11 个审计文档。本批 preflight 分别记录两者，要求 frontend/backend/desktop/AGENTS 对 8e 无差异；允许 205 之后仅 output 文档提交，不把文档 HEAD 变化误报为源码漂移。开工读取时目录 `/Volumes/D/MiniCode`、分支 `codex/local-issues-20261129`、工作树/index 干净，不新建分支。

## 已复读的真实入口与旧证据

完整读取[旧设计](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-user-queue-edit-fix-design-6a3becc6/DESIGN.md)、[旧队列报告](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-queue-cancel-pending-input-dbcee1e7/REPORT.md)、旧 entry.tsx/run.mjs/build-probe.mjs，仅作 inert 文本，不运行旧 build/run/verify、不打开旧 profile/dist。旧 new-input 断言验证的是旧反例“新稿被覆盖”，不能原样搬来做当前通过；旧 runner 的任意 API GET 兜底和直接 setState 切 B 本批均不复用。

现行链已复读：`QueuedMessageList.tsx:199`真实编辑菜单 → `queued-message-edit.ts:119`原始/备份 capture → queue.cancel 的公开投影/result → 原 Composer rich input → `ComposerTextarea.tsx` Escape → `Composer.tsx:505` queuedEdit 分支 → `queued-message-edit.ts:200` original WeakSet 去重 → queue.add/queue.reorder → owner/completed 保护 → Composer 安装真实 recovery，输入消费后还 backup。宿主不直接调用 begin/cancel/recovery，不替换业务 Map/WeakSet。

Q4 调用真实 `chat-slice.ts:668` applyConversationSwitched：生产 snapshotAgent/Workbench、cache 与 restore 都执行；不是 Sidebar/完整 App。它尾部会 requestWorkspaceTrust，但 `shared-helpers.ts:1086` 在没有 desktop bridge 时直接 no-op。宿主只声明自己的 windowOwnerId，不提供 Electron/desktop bridge，因此不会操作用户窗口、信任、真实 workspace 或个人草稿。

Q5 使用公开 updateAttachment，真实递归更新 backup；观察原 original 引用稳定、queuedEdit 外壳变化，不能把外壳变动当新输入。Q6 使用真实 getDiffCommentScope：有 conversationId 即 conversationId，仅无会话工作区稿才用 window-owned workspace；异 owner 对照是 B，不用同一 A 换 root 伪造对照。

## 提供 Root 复读的有限脚本

- [entry.tsx](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/entry.tsx)：真实 Composer minimal/ToastContainer；真实 stores、rich document、queue reducer/outbox；仅初始会话/队列/未发送备份、transport 与公开结果为夹具。A 队列有前后哨兵，原消息 ID/原始序列化内容固定；备份、B、hidden workspace 均有独立 rich draft、quote、File bytes 对照。
- [build.mjs](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/build.mjs)：仅组件构建，configFile/envFile=false，envDir=本域，Babel 禁外部 config、PostCSS 显式为空，publicDir=false；读当前共享源码及既有 frontend node_modules，不复制/修改业务。记录可达源码模块 hash、包版本和 Chromium binary hash；构建后与每例前后比对。
- [run.mjs](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/run.mjs)：只有显式 `--execute-reviewed-plan` 才执行；每次 mkdtemp 新 attempt，最多 1 次组件构建、7 个独占 context，各只导航一次、任何失败停后续例。Root 已复读；第一次止于宿主构建失败，第二次在 Q3 断言失败停止，原始证据及等待宿主限制均见上文。

复读授权后的候选命令为 `node /Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/queue-browser/run.mjs --execute-reviewed-plan`，不 install、不运行产品 server/Electron/后端/模型。准备时只核依赖元数据：Node v26.13.1、Vite 8.3.5、Playwright 1.60.0。默认完整 chromium-1223 可执行路径不存在，但已有同 revision 的明确 headless-shell：`/Users/wujiawei/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell`。只读检查该 runtime 目录，没有读/接入用户 Chrome profile；候选使用上述 executablePath 和新 attempt/<scenario>/profile，不使用系统 Chrome 或任何已有 profile。

## I/O 白名单与硬预算

浏览器 origin 为 `https://queue-audit.invalid`，请求全部 route fulfill/abort，不建立 TCP 服务。只允许 GET 到新 attempt/dist 内已构建的 HTML/JS/CSS/已知静态类型；无 public 或缺失文件兜底。其他 origin 仅 `https://queue-audit-api.invalid` 的两个精确 GET：

| endpoint | 声明 shape / 真实来源 | 预算 |
| --- | --- | --- |
| `/api/llm/draft-selection?workspace_root=`，无其它参数 | 生产 store 新草稿启动 selection 的显式空 catalog/config fixture，非 Config 功能验收 | 每 context 最多 2 次 |
| `/api/official-agents`，无 query | FooterRow 的 useOfficialAccounts 读取；fixture connections/providers 均空，不进行账号或云模型操作 | 每 context 最多 2 次 |

未挂 useWebSocket hook，真实 getWebSocket singleton 初始为 null；official conversation selection 没有 session owner，不能读其 endpoint。useComposerPlugins(open=false) 不读取插件 API。真实 API 依赖超出上述集合时立即 abort、保存完整 URL/method/resource 并停，不把未知 GET 改成空成功 JSON。任何 WebSocket、POST/PATCH/PUT/DELETE、上传/外链请求都禁止。

出站只允许 A owner 的 queue.cancel/add/reorder，全文、client ID、帧和释放顺序落盘。额外初始化命令仅 session.usage.inspect ≤3、commands.list ≤1、skills.list ≤1，记录但不计验收；minimal 原组件可自然省略这些读取。**user_message、queue.start/steer、interrupt/Stop、配置/权限写、上传、未知命令一律 throw 停止**。Q1–Q4 各保留 running assistant 显式 fixture；Q5 为 idle queued fixture，确保恢复后重复 Escape 不落入 Stop。Q2/Q3/Q6-same 的 ACK 后 Escape 发生在 completed queuedEdit 仍存在时，也不进入 Stop。

| 场景 | 真实动作与验收 | 队列命令上限 |
| --- | --- | --- |
| Q1 | 菜单编辑 → Escape hold add → 不输入 → queued/add/reorder；backup rich/quote/comment/File/原队列身份邻序恢复，恰一次 | 3 |
| Q2 | hold 时重复 Escape；浏览器选择/insertText/加粗产生受信输入；ACK 保持新稿 rich 与 cache/completed；再 Escape no-op；真实 Backspace 消费新稿后 backup 返回 | 3 |
| Q3 | 同真实新输入；add error 无 queued/reorder，错误可见；真实 Escape 新-ID成功重试；新稿保留后消费恢复 backup | 4 |
| Q4 | A hold → 真实 applyConversationSwitched 到 B → B 浏览器输入 → A晚到结果；B rich/File/quote/comment不变、无隐式切回；A backup/队列恢复 | 3 |
| Q5 | 菜单/Escape；hold 时公开 updateAttachment 完成 backup上传，original稳定/外壳更新；最新artifact/status/File恢复；idle ACK后 Escape不重复add | 3 |
| Q6-same | 同 scope 新comment/quote为公共API夹具，文本为真实输入；ACK不清后继稿；真实清空文本仍被quote/comment阻止恢复，UI依次删除quote/comment后backup才回来 | 3 |
| Q6-other | A hold 时只给 B scope 新comment，无 A新稿；A正常还backup，B新增comment保留，不误判A dirty | 3 |

共最多 22 个队列命令、7 个浏览器 context。Q6 拆成两个有限对照，因此不是原设计的单一 focused case 数；Root 已复读确认这项明确预算。单场景 ≤120 秒，单操作/状态等待 ≤8 秒，记录输入事件 ≤180。build ≤120 秒只一次。trusted 标记实际从浏览器 event.isTrusted 采集，菜单与输入均由 Playwright browser interaction 触发；不使用 setDraft/DOM.textContent/page.evaluate 注入“用户新稿”。comment/quote/upload completion 的 public API fixture 与真正 DiffPanel/上传网络明确分开。

## 关闭与失败保留

每阶段即写 STATES/REQUESTS，记录完整生产命令/公开帧、rich document/selection、active/cache A/B、hidden draft、File name/type/size/bytes 与引用对照、评论真实scope。最后才做限定文字状态截图；不认证像素/布局/动画。失败保存 FAILURE.txt、FAILURE-STATE/HTML 与此前记录，绝不覆盖旧域或原成功/失败文件、不在相同 attempt 就地重试放宽断言。

成功前所有队列 outbox waiter 均由声明公开结果结算。若失败时仍有已知 held add，先保留失败状态，再仅对此 owned command 注入 teardown error，单列 teardownFrames，不算测试接受或成功；随后 root unmount、flush 本 context 的 draft store。每例用 context.close，≤15 秒；记录 runner/直属后代 PID+lstart creation stamp，核只属于该 runner 的 headless-shell 后代退出。若正常关闭仍留匹配 PID+creation+command 的自有 Chromium，最多发送 SIGTERM 并限时确认；不批量 kill、不碰用户浏览器，不自动 SIGKILL。残留进程则停止新 context 并报告。

 profile/缓存/日志都在新 attempt；完成封存前只清理本批可重建 cache，自有 profile 保留供关闭核对，不读取旧 profile。旧证据、主 App 未保存内容/草稿不在此 VM，也无 desktop bridge 或真实服务连接。原方案执行复读门禁已完成；第二次 Q3 失败后已停止并交 Root 独立复读原证据/旧 ID 边界，未再次修脚本或重跑。任何未执行项仍是缺口，不能写成已通过。
