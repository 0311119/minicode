# 原会话覆盖与修复状态承接

日期：2026-11-30（Asia/Shanghai）。本轮基线和复核结束均为 `/Volumes/D/MiniCode`、`codex/local-issues-20261129`、`8e427803e6d45451e82cba0a01a826f83c85717f`，开工及检查时工作树和暂存区为空。已完整读取根 `AGENTS.md`。本报告只新增审计文件，未改业务源码、旧清单、配置或 README，也未操作用户原生应用。

结论：原覆盖快照已经落后于修复清单。旧快照中的 13 个未勾选问题，以及中断后追加的 4 个问题，当前均有已合入 HEAD 的修复提交。应承接剩余的验证范围；不能再把这 17 个问题作为当前未修缺陷重新提单。勾选和修复人报告保持原有归属，本报告的独立运行范围另述。

## 以当前原件更新计数

| 文件 | 本轮读取结果 | 边界 |
| --- | --- | --- |
| `output/parity-audit-2026-11-25-33477ad/ISSUES.md` | 405 条、405 个唯一 ID，全部 `[x]` | 原件 5109 行；SHA-256 `d731bf249fdfc6ebc58ee916d700b91db66802524d1b44b59b6d858e926488ca` |
| `output/parity-audit-2026-11-27-c40cbfc/ISSUES.md` | 258 条、258 个唯一 ID，全部 `[x]` | 原件 5359 行；SHA-256 `971c10338cc46ced0ce802dbfc92d47be24a3e2c94860a40fe757b35b760e8d6` |
| `current-coverage/STATUS.md`、`OPEN-ISSUES.md` | 仍为 2026-11-29 22:32 的 254 / 241 / 13 | 这是历史快照，不能作为当前未修数量 |
| `PENDING-ACCEPTANCE-20261129-next-batch.json` | `goalComplete=false`，`sharedHead=cd96b8c9…`、`engineerCheckedNow=237`、`currentMatrix` 指向第十三批 | 内部字段与第十四批快照也不同步；`pendingAcceptance=[]` 只说明当时待接收报告为空，不表示剩余审计为空 |

两份正式清单之间没有重复 ID；合计 663 个唯一历史问题。该数量不是功能覆盖率或全量验收完成率。旧清单及勾选没有被本 agent 改写。

## 旧 13 项与当前修复提交

下表只接收正式清单的修复申报，并核对当前 `git log` 包含对应提交，不冒称本轮重跑了修复人全部材料。

| 原 Issue ID | 本轮读取的旧清单快照行号 | 当前提交 |
| --- | ---: | --- |
| BE-APPLY-PATCH-HOOK-COMMAND-CONTRACT | 5032 | `8c5cbea4` |
| FE-EDITOR-TABS-ARROW-NAVIGATION-WRAPS-ENDS | 5087 | `155b793d` |
| FE-MARKDOWN-EDITOR-ACTION-SHORTCUT-HINTS | 5096 | `155b793d` |
| BE-LOCAL-COMPACTION-DROPS-HOOK-CONTEXT | 5105 | `510cbefc` |
| FE-BROWSER-SITE-INFO-ANCHOR-TOGGLE | 5117 | `19a61788` |
| FE-PROBLEMS-QUICKFIX-CLOSED-READONLY-FILE | 5152 | `61567b91` |
| FE-EDITOR-BREADCRUMB-FILE-ICON-MISSING | 5164 | `0bf44ad7` |
| FE-PETS-SIZE-PENDING-DISABLES-CONTROL | 5176 | `32c7275d` |
| FE-PETS-SIZE-ERROR-OUTSIDE-CUSTOMIZER | 5188 | `32c7275d` |
| FE-WORKSPACE-REPLACE-ESCAPED-BACKSLASH | 5210 | `e25012fc` |
| FE-MARKDOWN-EDITOR-SAVE-ALL-SHORTCUT-ROUTING | 5261 | `b753e501` |
| FE-EDITOR-SELECTION-ASK-SHIFT-DELETE-HIJACK | 5275 | `b753e501` |
| FE-WORKSPACE-REPLACE-PRESERVE-CASE-MISSING | 5287 | `e25012fc` |

末轮中断后追加的 4 条也已修复：`B-FE-PREVIEW-STOP-FAILURE-STATE-NOT-PROJECTED`（5298）和 `B-PREVIEW-READINESS-URL-SNAPSHOT`（5312）均为 `2eb88d34`；`FE-FILE-TREE-TOOLBAR-DISMISS-STEALS-FOCUS`（5327）为 `5f2f7c0b`；`BE-TYPED-TOOL-IMAGES-BYPASS-TEXT-ONLY`（5349）为 `f66ae18a`。括号与表中行号均为本轮读取的旧清单快照位置，ID 是稳定检索依据。另一个 monitor 上下文边界是旧 `B-READ-FILE-DUPLICATE-PREVIEW-CONTEXT` 的补充，已记录 `9f6201fe`，不新增重复 ID。

## 本轮独立复核的浏览器、宠物、预览菜单范围

当前源码已保留原有行为入口，具体变化是：

- 浏览器站点信息入口：`frontend/src.v2/panels/BrowserPanel.tsx:1631` 的按钮传给 `:1688` 的 `BrowserSiteInfo`；`BrowserPageActions.tsx:163` 根据真实入口及 offset parent 定位，监听 resize / scroll；`:189` 的外部 pointerdown 排除入口，随后入口 click 可以直接关闭，不再先关闭后重开。
- 宠物大小：`frontend/src.v2/overlays/SourcePetsTab.tsx:66` 接受连续输入，`:75` 序列化实际写入，使用 revision 和订阅身份保护晚到反馈；`:149` 的自定义弹窗提供就地错误状态，滑块没有依保存请求禁用。
- 预览菜单：`frontend/src.v2/panels/PreviewServerManager.tsx:197` 记录操作 revision，旧 start 回执无法清掉新 stop 状态；`:256` 允许同服务 start 待决期间提交 stop；权威 unhealthy 事件清除旧 HTTP 验证，`:245`、`:251` 根据实际状态禁用旧 URL。

运行现有测试，不新写镜像实现的测试：

```sh
cd /Volumes/D/MiniCode/frontend
env NODE_OPTIONS=--no-experimental-webstorage ./node_modules/.bin/vitest run \
  src.v2/panels/BrowserPanel.site-info.chain.test.tsx \
  src.v2/overlays/SourcePetsTab.size.chain.test.tsx \
  src.v2/panels/PreviewServerManager.lifecycle.chain.test.tsx --reporter=dot
```

结果：3 个文件、28 个测试全部通过，退出码 0。运行版本 Node `v26.13.1`、Vitest `v4.1.12`。覆盖重复入口点击/子页/待决回复/owner 与 tab 变化、连续大小写入/失败/重试/退出重进，以及同菜单 HTTP 待决 stop、失败投影与重试。原桌面 I/O、页面权限、网络回执部分由测试叶层替身提供；这是 jsdom 组件与状态消费证据，不是可信 OS 指针、原生 guest、真实 provider 或完整 Electron 像素对照。

首次未加该 Node flag 的同一命令退出码 1，3 个 suite 都在 import 阶段因宿主实验 webstorage 暴露的 `localStorage=undefined` 失败：`appearance-storage.ts:21` 调 `getItem` 报 TypeError，实际运行测试为 0。已核对 `node --help` 支持 `--no-experimental-webstorage`，仅第二次命令设置该运行选项，未改配置或测试。初次失败不能算产品反例；通过结果也不删除这次初始化失败记录。两次均保留 Vite 对未来 native configLoader 的提示，它不影响本轮测试结果。

## 新 issue 文件应承接的可执行验证任务

这些条目是已有证据的未覆盖范围，属于验收任务；除非取得新反例，不标为当前业务缺陷。每项开始前须以当前提交与后续材料扣除已经补齐的范围。

| 建议任务 ID | 实际入口与需要覆盖的状态 | 可停止的验收条件与边界 |
| --- | --- | --- |
| AUDIT-VISUAL-STATE-PARITY | `App.tsx:110` 的实际 overlays；`WorkbenchShell.tsx:423` 项目、`:426` 市场、`:441` 已安排；主聊天/Code、右栏实际工具；`SettingsCenter.tsx:301` 的设置声明及 `:360` gate | 对真实可见入口建立宽/窄、浅/深、default/hover/pressed/focus、加载/错误/空态的参考配对；截图记录 build、CSS viewport、DPR、zoom 和 fixture；测尺寸、图标、圆角、颜色、动画首/末帧、reduced-motion 与快速反向、拖动命中。未知参考主题/缩放不猜 RGB；不可达 gate 不强行挂载成用户页面。 |
| AUDIT-USER-EDIT-ADMISSION | `UserMessageCell` → `editUserMessage` → `sendChatMessage` → outbox/admission；旧设计 U2–U7 | U2 receipt 后挂载/重挂防重；U3 A/B 切换与后台 A 接受；U4 明确拒绝重试；U5 明确取消重试；U6 Escape 收起/重开及改稿后旧接受；U7 unknown 准入→再次提交→晚到接受。保留 command ID、ReadingContext 草稿身份和真实历史；unknown 客户端再提交不自动等于后端执行两次。先完成有限组件链，再补真实 Sidebar/公开 WS/完整 App；旧失败域不重开。 |
| AUDIT-QUEUED-EDIT-CANCEL | Composer 队列菜单 → queued-message-edit → add / reorder / queued projection；旧设计 Q1–Q6 | 挂起恢复回执后真实输入新稿；重复 Escape 只恢复一次，ACK 后新稿不丢；清空新稿后原 backup 和 comments 可达；失败后重试、跨 owner 迟到、备份附件更新、新 diff comments 分别检查。不要用直接 setDraft 代替浏览器输入，也不要以普通消息发送成功覆盖队列恢复链。 |
| AUDIT-PREDICTION-REPAIR-END-TO-END | Monaco 预测 provider → API → executor/model 请求 → Tab / Undo / Redo / compare-write；状态弹层及选区/切文件 | 已有固定 `cfde4b8c` 的无首尾空白 `42;` 完整接受/撤销/保存正控，不能说完全未测。仍需对当前多行/末换行预测、重试/超时、pending Escape、等待期间选区或 owner 变化补终态，并保护其他行、文件、主/侧草稿；真实模型输入输出与磁盘字节须对应。单一成功样本不推出全部 provider/远程 executor。 |
| AUDIT-INSTRUCTIONS-MEMORY-TOOLS | 个人指令 / AGENTS 发现 → 当前回合请求与恢复；记忆写入/发布/注入；hook / native tool typed output / 预算 | 按现行修复和 backend 报告选择剩余有限组合：full App 改指令后实际请求与冷恢复，记忆撤权/发布争用/后继读取，工具外存与 typed 结果进入后继请求。模型线、持久历史、UI 原媒体分别核对；旧成功组合保留，不能笼统将所有链记为未测。 |
| AUDIT-NATIVE-BROWSER-DESKTOP | 浏览器遮挡快照、guest 焦点/owner 竞争、终端 UI 与实际 PTY、原生菜单/窗口、系统剪贴板与 IME | 核真实 capture IPC/PNG 与 snapshot DOM，记录 OS 前台和真实 focus；未实际触达的竞争不算通过。系统 IME、多屏、ConPTY/远端不能由 macOS jsdom 代替。历史 D1–D3 后续已有补证，不从旧矩阵重新认定未执行；D4/D6 保留具体外部约束。 |
| AUDIT-REAL-PERFORMANCE | 首次/后继发送到可见正文、冷启动、工具密集流、终端关闭、长时负载 | 使用明确相同 fixture、构建和测量点；真实云/网络可用时单列 provider 时间与 UI 时间，记录足够样本再给分位数。现有 loopback 门闩和本机有限时延不是云 TTFT、全局 p95 或 Codex 同负载比较。 |

U/Q 的既有有限设计见 `output/parity-audit-2026-11-29-user-queue-edit-fix-design-6a3becc6/DESIGN.md:60`，旧运行的 U1 已有具体证据，而 U2–U7/Q 没有被这份旧运行完成；后续当前材料仍须先核对。预测正常链参照 `output/parity-audit-2026-11-29-editor-prediction-accept-cfde4b8c/REPORT.md`，不要让泛化的“仍缺完整接受”覆盖该有限成功链。

## 参考与完成边界

本轮读取当前 App 和实际导航 gate：设置有 27 个声明项，但 `provider` 跳独立模型账号页、市场复用 PluginsTab、computerUse/appshots 有 gate，不能把声明数等同同时可见导航数；右栏 goal/inspector/diagnostics 同样有条件入口。

本轮主 agent 已正常取得 CUA `getState` inventory，随后以已确认 bundle ID `com.openai.codex` 调 `getApp`，工具明确返回：`Computer Use is not allowed to use the app 'com.openai.codex' for safety reasons`。主 agent 在该拒绝后停止该读取，没有改标识或换通道重试。此处记录的是本轮实际工具边界，不能报为 Codex 原生 A/B 通过，也不要求用户扩大权限；可继续当前源码与隔离验证。历史 `desktop.md:36` 及 R242 的旧拒绝单独保留，不由历史记录推定所有当前工具不可用。

当前本子 agent 只读检查 `/Applications/Cursor.app` 和 `/Users/wujiawei/Applications/Cursor.app` 均不存在；不能据此说任何其他路径绝不存在 Cursor。Cursor 官方静态图的主题、DPR、zoom 未公开，适合确认布局和资源依据，不能承担同状态逐像素验收。

本报告没有新增业务 Bug。它将过期的“13 项未修”改为可核对的当前修复状态，并提供可执行剩余验收范围。全量原生视觉、完整 App 的剩余用户编辑/队列与更多 harness 组合、真实云和平台性能仍不能宣告全部完成。
