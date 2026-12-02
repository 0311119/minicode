# 设置、集成、自动化与桌面桥复核

基线：`e81e7656dd31b7b6743d4e1726c33ece2b733c9a`。共享工作目录 `/Volumes/D/MiniCode`，任务分支 `codex/continue-page-chain-audit-20261201`。未切换分支、提交或联系原会话。产品编辑为 `SchedulerTab.tsx`、`ConfigTab.tsx`、对应已有测试与 configuration 中英文词条；其他内容为只读审计。

## 已确认并修复：自动化历史请求串到后续选择

`SchedulerTab.tsx` 原 162–176 行仅在成功结果之后检查工作区与任务 ID；`catch`/`finally` 不检查，错误 ACK 也先发 toast 后检查。同时切任务未清掉旧的 `historyLoading`。因此 A 的历史仍在读取时切到 B，会阻塞 B 的读取按钮；A 的迟到失败/结束会写 B 的错误与加载状态；A→B→A 后旧成功结果能穿过 ID 相等检查。

现修复为有代数的请求所有权：切任务、工作区、创建页、隐藏/卸载时使旧请求失效，切选择时重置历史加载态。仅当前请求可显示结果、错误 ACK、异常及结束加载；草稿和定时任务配置不受影响。没有发新协议或替换后端历史接口。

真实链：`SettingsCenter.tsx:604` → `SchedulerTab.tsx` → `sendClientCommandAwaitResult({type: "scheduler.history"})` → `backend/ws/handlers/mcp.py:1172`（按 scheduler scope 查询并回 ACK）。Codex 参考 `readable/739301.37a39f26d6.js:23745` 的 `Ro2M` 自动化数据层明确使用按账号/筛选/任务标识分开的 query key，并在等待异步请求后 `signal.throwIfAborted()` 才发布状态；此修复复用 MiniCode 现有请求方式落实同样的生命周期约束，未照搬云服务接口。

回归：新增 4 个用例。修前 `scheduler-history-before.json`：10 通过、4 失败；分别覆盖旧请求 reject、错误 ACK、成功回包对新请求的隔离，以及 A→B→A。修后四个自动化相关测试文件共 59 个用例全部通过，见 `scheduler-history-after.json`。这是组件与实际 store/调度协议发包边界测试，网络返回由测试控制，不能当成 Electron 真机 UI 验收。

## 旧 issue 校正

`FE-SETTINGS-RAW-JSON-AND-WORKSPACE-SCOPE` 原文“前端设置面板缺少原始 JSON 编辑入口与 User/Workspace 作用域切换”不成立，至少需拆小：

- `ConfigTab.tsx:27-46` 按主机及工作目录分开页面状态，区分 project/global scopes；168–184 行已有“配置范围”菜单，提供项目配置、用户配置及管理员配置。
- `ConfigTab.tsx:100-106,188-190` 已有当前范围的“打开”按钮；`desktop/runtime.ts:1247` → `desktop/ipc-handlers.js:940` → `backend/api/routes_llm.py:195` → `agent_config_settings_service.py:85` 从后端已注册范围解析真实文件，匹配主机与工作区后打开编辑器。
- `RegisteredSettingsTarget.chain.test.tsx` 本次通过，覆盖注册目标、原生拒绝、项目祖先范围、晚到响应与未保存编辑器内容保护。`ConfigTab.test.tsx`、`SettingsScope.chain.test.tsx` 亦通过。
- 若需求仅指“完整 UI 偏好统一 raw JSON、JSON Schema 与 VS Code 式两个页签”，应单列这个更窄的差距，不能把已有配置文件打开与范围选择记为缺失；本轮未证明所有 JSON 配置已具有 Schema。
- Codex 对照：已先读 `readable/885910.79b4f4977c.js:21501` 的路由表，配置页映射 `906818` chunk；`formatted/906818.dcd05d6b7a.js:1583-1666,1880-1950` 有 project/user/managed 范围与 `Open config.toml`。MiniCode 的作用域选择符合该结构。

另确认并修复文件名说明错误：`ConfigTab.tsx:182-184` 原始文案始终说明打开 `config.toml`，但 `agent_config_settings_service.py:44-49` 对 project 返回 `config.toml`、对 user/admin 返回实际 `layer.source.file`，用户文件可能是 `settings.json`，管理员文件也可能有其他名称；MDM 或合并策略源则返回 null。现在根据所选 `scope.path` 的真实 basename 显示文件名，兼容 Windows/POSIX 分隔符，不伪造路径。无单独文件的管理员配置使用不限定 TOML 的说明，打开按钮的原有规则保持。已有 ConfigTab 测试增加用户 `settings.json`、项目 `config.toml`、管理员 `admin-policy.json` 的切换断言，并保留 null 管理员层不可打开的验证。

## 页面覆盖清单

入口以 `SettingsCenter.tsx:300-328` 的 27 个注册 tab 与 `580-620` 实际渲染为准；`provider` 重定向 `ModelsAccountsPage`，`marketplace` 复用 `PluginsTab`；不能把这两项重复计作独立加载实现。以下“覆盖”只描述这次实际完成的代码/测试范围，不宣称像素级完成。

| 页面 | 本地调用链与本轮覆盖 | Codex 路由 / 参考入口 |
|---|---|---|
| 常规 | `GeneralTab` → `useDesktopPreferences`、`/api/llm/settings`；普通、语言、推理、无项目场景测试通过 | `general-settings` → `GeneralSettings`，readable 路由表；本地参考无 `492348` 页面 chunk，不能完整视觉复核 |
| 外观 | `AppearanceTab` → store、字体目录、desktop preferences；桌面设置链测试含相关偏好保存，未做本次逐像素截图 | `appearance` → `543908.5ede621b78.js`，已有 formatted |
| 通知 | `NotificationsTab:26,59` → preferences 列表/导入音效；`notification-sounds.test.js`、`notifications-source.test.js` 通过 | `notifications` → `88610.605fafe173.js` |
| 语音 | `VoiceSettings` → `dictation` 桥、录音列表/下载与 preferences；两个 VoiceSettings 测试文件通过 | `voice` → `971635.d8ceb90522.js` |
| 配置 | host → scope → 带版本写入 → 注册文件打开完整静态链；ConfigTab、SettingsScope、注册目标链通过 | `agent` → `906818.dcd05d6b7a.js` |
| 个性化 | `PersonalizationTab:38-124` 按 host 缓存、写入与读请求 epoch、防止晚到读覆盖已写值；`remote-desktop.js:185` → memory/personalization API；组件及 native 测试通过 | `personalization` → `464477.6e7962c333.js`（同时包含 ChatGPT 专属内容，不宜全量移植） |
| Mini/宠物 | `SourcePetsTab` → desktop pet bridge；SourcePetsTab、设置 desktop 链通过 | `pets` 路由；本地参考未包含最终 `566048` 页面 chunk |
| 快捷键 | `ShortcutsTab` → shortcut bindings/native preferences；`shortcut-preferences.test.js` 持久化与修饰键检查通过 | `keyboard-shortcuts` → `150847.dbf2d97502.js` |
| 模型与账号 | `ModelsAccountsPage` 独立页面；组件测试通过；提供商真实远程认证/付费模型未触发 | 参考配置页的模型/账号功能与 MiniCode 多提供商能力不一一同构 |
| 导入 | `ImportSettingsTab` → `/api/settings/import`；检测、结果、注册文件打开链测试通过 | `import` → `58680.6b83fe65fa.js` |
| 已归档 | `ArchivedTab` → conversation directory/search、archive/delete ACK；组件测试通过，未删除用户会话 | `archived-chats` → `594715.c87f62f5ef.js` |
| 存储 | `StorageTab:40,105,119` → storage/measure/review；StorageTab.chain 与 registered target 测试通过，未清理用户数据 | `storage` → `729009.c37af37fb0.js` |
| 插件 | `PluginsTab` → inventory/catalog/mutations、skills/MCP/runtime 刷新；组件测试通过，未安装用户插件 | `plugins-settings` 路由；最终 `79731` 页面 chunk 不在本地参考中 |
| 插件市场 | 同一 `PluginsTab` 的 marketplaces view → `MarketplaceSettings` 删除/添加对话框；MarketplaceSettings.chain 通过 | 同上；不能因 RPC 层缺 marketplace 方法推断本地 UI 无来源管理 |
| 技能 | `SkillsTab` / `useSkillSettings` → inventory 与启停；SkillsTab 测试通过 | `skills-settings` 路由；最终 `66134` 页面 chunk 不在本地参考中 |
| MCP | `ConnectorsTab` → MCP 操作与状态；组件测试通过，未新连第三方 MCP | `mcp-settings` → chunk `827544` 的路由声明 |
| 电脑操控 | `useComputerUseSettings` → preferences/API，页面按 navigation_visible gating；组件链通过 | `computer-use` → chunk `28918` |
| 应用快照 | `AppshotsTab:25` → native setHotkey，SettingsCenter 按 supported/allowed 隐藏；appshots bridge 测试通过 | `appshots` → `795202.fa35ca592a.js` |
| 浏览器 | `BrowserIntegrationTab` 包含 general、个人资料、站点权限、扩展与下载；general/个人资料/站点三个测试文件通过；未操作真实密码或清理浏览器数据 | `browser-use` → `977377.64ef09d49f.js`；扩展另有 `566241` 路由 |
| 已安排 | `SchedulerTab` 与独立 `ScheduledTasksPage`、`ThreadAutomationPanel`；本次修复历史请求所有权，相关 59 测试通过 | `AutomationsLayoutPage` → `634555.1ad9ab6df3.js`；readable `Ro2M` query 生命周期 |
| 钩子 | `HooksTab:46-69` → GET/PUT `/api/settings/hooks`，来源分组、审批 hash、注册文件打开；组件、注册目标测试通过 | `hooks-settings` → `275550.67622efa44.js` |
| 连接 | `ConnectionsTab:90-142` list/discover 的失效检查、错误映射；`desktop.connections` → `remote-desktop`，组件与真 daemon 清理测试通过 | `connections` → `499241.47a5885a9e.js`；不把未有第一方设备配对视为 SSH/WSL 不存在 |
| 代码审查/导航 | `CodeNavigationTab` → host-scoped `/api/settings/code-navigation`；desktop settings chain 覆盖读写/host 路由，未执行每种语言服务器 | `code-review` → `169117.19b406fd16.js` |
| Git | `WorkspaceGitTab` / `GitPreferencesSettings` → `backend/api/routes_git_settings.py`；入口与服务路径核对，本轮未跑此页面独立全部测试 | `git-settings` → `889391.ec9eea9f87.js` |
| 实验功能 | `FeatureFlagsTab:93,142` → `/api/settings/feature-flags`，保存后刷新 runtime capabilities；组件测试通过；开关 runtime 消费由后端审计负责 | 参考 feature/配置开关不自动等价于产品已默认开放功能 |
| 环境 | `SourceEnvironmentsTab` → `protocol/local-environments` → `routes_local_environments.py`；组件覆盖读取/编辑/冲突，测试通过 | `local-environments` → `653089.1902cd014c.js` |
| Worktrees | `WorktreesTab:112,168-200` → settings/managed/repositories API，删除持有 owner + abort；组件测试通过，未删用户 worktree | `worktrees` → `979178.db3f9d9060.js` |

## 验证与尚未验证的边界

1. 首次 14 文件测试在导入阶段失败：宿主 Node 的原生 Web Storage 没有 `--localstorage-file`，`localStorage.getItem` 的对象为 undefined，0 tests executed。未把它登记为产品功能缺陷，也未改依赖版本。用 `NODE_OPTIONS=--no-experimental-webstorage` 关闭该宿主功能后重跑。
2. `settings-test-results-webstorage-disabled.json`：14 文件，331 tests passed。`settings-pages-results.json`：20 文件，337 tests passed。`scheduler-history-after.json`：4 文件，59 tests passed，含与首批重复运行的自动化文件，不应把 727 当作独立用例数。
3. native 设置批次 `settings-desktop-tests.log`：86 tests，84 passed、2 因 `spawn python ENOENT` 失败。使用现有 `.venv/bin/python` 的显式 `MINICODE_TEST_PYTHON` 重跑 remote-desktop 文件后 16/16 passed，包括两个真实 daemon/native reverse-binding 在断开前等待收尾的场景；见 `settings-remote-desktop-python.log`。未修改 PATH、用户 Python 或运行时依赖。
4. 配置文件名修复后定向重跑 ConfigTab、RegisteredSettingsTarget.chain、SettingsScope.chain，47/47 passed，见 `config-filename-results.json`；`git diff --check` 通过。
5. 本轮未重新生成各页面 Electron 截图，未与 Codex 按每个控件的像素、hover/focus、动画时序逐项对图；这些不能标已验收。现有参考 `readable` 是路由与部分共用数据层，并非所有页面组件；缺失 chunk 需注明，不能因搜不到字符串就认定功能不存在。
6. 外部设备、系统麦克风、云端账号、真实 SSH/WSL、真实插件市场网络与每种 LSP 的交互未全跑；本轮 tests 的 mock/runtime 替身边界应保留。

结论：已完成 27 个设置入口的注册/调用链覆盖清单与相关组件/native 回归复核，确认并修复 1 个自动化竞态和 1 个配置文件名说明错误；校正旧清单中 1 个过宽“缺失”结论。整体每页面每细节的 1:1 验收仍未证实，尤其是本轮未做的视觉与外部原生交互。

## 后续整合验收补充

本报告前述“本轮未重新截图”指设置子任务初次源码复核阶段。主审随后完成最终前端654文件、9550项全量测试；另由隔离真实Electron逐页采集53张截图，27个设置注册入口逐项记录，具体范围见 [page-smoke/REPORT.md](page-smoke/REPORT.md) 与 [主报告](ISSUES.md)。它们补充加载和采样状态检查，仍不等于Codex同状态逐像素验收。两处设置修复已由主审于 `ba8654fa` 提交。

Wave 28 (`067c2348`) 进一步接回此前被隐藏/孤立的设置模块并修补细节：
- `ConfigTab.tsx` 新增「实验功能」管理入口跳转到 `FeatureFlagsTab`；
- `ImportSettingsTab.tsx` 底部新增默认折叠、按需懒加载的 `MigrationSettings`（偏好 JSON 与会话备份）；
- `SourceEnvironmentsTab.tsx` 底部新增默认折叠、按需懒加载的 `AdvancedTab`（环境检测、Windows 沙箱、诊断导出、环境变量及 GitHub 连接）；
- `CodeNavigationTab.tsx` 顶部新增「审查指令」分组（支持在工作区打开 `AGENTS.md` / `SECURITY.md`）；
- `GeneralTab.tsx` / `settingsSearch.ts` 修复「打开源许可证」→「开源许可证」翻译；
- `desktop/open-targets.js` 补齐 Linux 平台外部编辑器/文件管理器探测（`linuxTargets`）。`desktop/open-targets.test.js`（17/17）、`tsc`/`build`/`check:ui-debt` 与 7 个 Vitest 套件（208/208 passed）全通过。

Wave 29（`3677f74c` + `7aaff8b0`）补齐桌面交互细节、偏好项与内置浏览器书签链路：
- `desktop/task-presence.js` 新增 Dock/任务栏未读数字角标同步 `syncBadge()`（`app.setBadgeCount` + `app.dock.setBadge`）与 `updateThreadTitle(remoteHostId, conversationId, title)`；`frontend/index.html` 在 `#root` 内增加随主题切换的轻量启动骨架屏（`node --test desktop/task-presence.test.js` 4/4 passed）；
- `backend/services/git_settings_service.py`、`git-preferences.ts`、`GitPreferencesSettings.tsx` 新增 `git_based_review`（基于 Git 的审阅）开关（`pytest backend/tests/test_git_settings_chain.py -q` 18 passed）；
- `NotificationsTab.tsx` 新增 `Notification.permission === "denied"` 权限受限提示横幅；
- `workbench-preferences.ts`、`ui-polish.css`、`AppearanceTab.tsx` 新增 `fullWidthPages`（全宽页面）与 `smartPunctuation`（智能标点）偏好（4 个 Vitest 套件 142/142 passed）；
- `BrowserPanel.tsx` / `browserBookmarks.ts` / `desktop/browser-profile-import.js` 新增内置浏览器书签星标、可切换显示模式书签栏、地址栏键盘实时联想与 Chromium `Bookmarks` 读取导出（`node --test desktop/browser-profile-import.test.js` 4/4 passed；`BrowserPanel.test.tsx` + `language.chain.test.tsx` 117/117 passed）。

Wave 30（`2579b71c` + `ba8f5cf0` + `a3eafd91`）补充 AppServer 非-OAI 协议、桌面原生文件交互与浏览器 Design Mode 调优链路：
- `backend/app_server/service.py` 补齐 `mcpServer/oauth/{login,logout}`、`review/{options,start}`、`thread/queue/{list,enqueue,cancel,clear}` 与 `thread/elicitation/{increment,decrement,status}` 共 11 个 RPC（`BATCH91_APPSERVER_RPCS_PASSED`，3 个 AppServer pytest 40 passed）；
- `desktop/main.js` 新增 `app.on("open-file", ...)`、`minicode://file?path=...` 及启动参数本地文件解析并转发至编辑器打开；`desktop/security.js` / `ipc-handlers.js` / `preload.js` / `FileTreeNode.tsx` 补齐 `Alt` 拖拽触发原生 `webContents.startDrag` 导出（`desktop/security.test.js` 18 pass / 3 Windows skipped，`BATCH92_DESKTOP_FILE_DRAG_PASSED`，`useDesktopEvents` + `runtime` 46/46 passed，`FileTreeNode` + `FileTree` 15/15 passed；既有 `file-surface-audit.test.js` 第 42 行因 macOS `/var/folders` 符号链接失败，`deep-link-cold-start.test.js` 深链已达 `warm-complete` 后于后台 `embeddedBrowser.create`/`requestAnimationFrame` 超时）；
- `desktop/embedded-browser-manager.js`、`BrowserDesignPanel.tsx`、`BrowserPanel.tsx` 与 `BrowserPanel.css` 落地 Design Mode CSS 实时检视、白名单调优应用（过滤 `url()` / `;` 等不安全值）、样式还原与导出 CSS Diff 到标注（`embedded-browser-manager.test.js` 18/18、`BATCH93_BROWSER_DESIGN_MODE_PASSED`、`BrowserPanel` + `BrowserPageActions` + `language.chain` 136/136 passed）。

Wave 31（`1113aa76` + `3b02b315` + `6a4bdb7d`）补齐剩余 AppServer 非-OAI 协议、独立 Pull Requests 视图、协议/文件关联打包与 Tectonic/LaTeX `.tex` 编译预览：
- `backend/app_server/service.py` 新增 `skills/config/write`、`git/{status,branches,diff}` 与 `thread/realtime/{listVoices,start,appendText,stop,status}` 共 9 个 RPC，累计 103 handler（`BATCH95_APPSERVER_RPCS_PASSED`，3 个 AppServer pytest 40 passed）；
- `backend/services/github_service.py`、`backend/workspace/api.py` 与 `PullRequestsModal.tsx` 落地独立 Pull Requests 筛选列表、详情 checks/files 检视、本地 `gh pr checkout` 与填入对话审阅入口（`BATCH96_GITHUB_PRS_BACKEND_PASSED`，`CommandPalette` + `App` + `language.chain` 52/52 passed）；
- `desktop/package.json` 声明 `minicode` scheme `protocols` 与常见文本/源码 `.tex` 的 `fileAssociations`；`backend/workspace/latex_compiler.py` 与 `EditorPanel.tsx` 落地 Tectonic/XeLaTeX/pdfLaTeX 编译及 PDF 自动打开（`BATCH97_LATEX_COMPILER_PASSED`，`dock-icon` + `dictation-hotkeys` 9/9，`EditorPanel` + `language.chain` 210/210 passed）。

Wave 32（`8b12b5a3` + `7504001c` + `7773297a`）补齐标签拖拽拆出独立窗口、`interactive/liveSessions/*` 本地实时会话 RPC 族及安全非交互 Git Rebase 状态与操作链路：
- `desktop/{security,main,ipc-handlers,preload}.js`、`useDesktopEvents.ts`、`WorkspaceFileTabs.tsx` 与 `BrowserPanel.tsx` 落地工作区文件/编辑器与嵌入式浏览器标签拖出工作区（`min-width >= 150px` / `screenX/Y` 越界）或右键菜单「在新窗口打开」拆出独立 Electron 窗口（`desktop/security.test.js` + `multiwindow-ownership.test.js` 35 passed / 3 Windows skipped，`BATCH99_DETACH_WINDOW_PASSED`，`tsc --noEmit` 与 3 个 Vitest 套件 152/152 passed）；
- `backend/app_server/service.py` 复用共享托管进程运行时新增 `interactive/liveSessions/{list,create,write,resize,terminate}` 共 5 个 RPC（累计 108 handler，`BATCH100_INTERACTIVE_LIVE_SESSIONS_PASSED`，`check-protocol-sync.py`、`check-agent-kernel-boundaries.py` 与 3 个 AppServer pytest 40 passed；远端云端沙盒交互会话仍保留边界）；
- `backend/workspace/delivery.py`、`GitDelivery.tsx` 与 `i18n/{zh-CN,en}.json` 新增 `_is_rebase_in_progress` 检测、`validate_git_rebase_target` 校验、`rebase_start`/`rebase_continue`/`rebase_abort`/`rebase_skip`（`GIT_EDITOR=true` + `core.editor=true` 非交互执行）与「变基」状态操作区（`BATCH101_GIT_REBASE_PASSED`，`tsc`、`vite build`、`check:ui-debt` 与 4 个前端套件 45/45 passed；交互式 `rebase -i` 编辑器仍保留边界）。

Wave 33（`93027f48` + `0b224d92` + `ba8c0ea3`）新增 `backend/app_server/extended_handlers.py`（`AppServerExtendedHandlersMixin`）并将 AppServer 与 Codex `common.rs` `ClientRequest` 的精确对齐从 90/186 提升至 134/186（含 18 个扩展/别名共 152 handler）：
- `93027f48`（Batch 103）补齐 15 个线程/队列/检索/`gitDiffToRemote`/`collaborationMode/list` RPC（`BATCH103_THREAD_QUEUE_RPCS_PASSED`）；
- `0b224d92`（Batch 104）补齐 13 个 `modelProvider/*`、`externalAgentConfig/*`、`plugin/{search,reconcile}`、`environment/*` 与 `windowsSandbox/readiness` RPC（`BATCH104_PROVIDER_IMPORT_PLUGIN_ENV_PASSED`）；
- `ba8c0ea3`（Batch 105）补齐 16 个 `project/*`、`threadSection/*`/`thread/section/move` 与 `thread/attachment*` RPC（`BATCH105_PROJECT_SECTION_ATTACHMENT_PASSED`，`check-protocol-sync.py`、`check-agent-kernel-boundaries.py` 与 3 个 AppServer pytest 40 passed 全通过；剩余 52 项均为第一方 OAI 云端/账号/远程控制/实验与 Windows UAC 提权边界）。

Wave 34（`2705b18a` + `60f79c13` + `efad2fba`）收口 AppServer 剩余全部本地 `common.rs` 方法、编辑器 Git 装订线 Hunk 交互预览/跳转/单块还原及 macOS 桌面测试符号链接路径一致性：
- `2705b18a`（Batch 107）在 `extended_handlers.py` 与 `service.py` 补齐最后 9 个本地 `common.rs` 方法（`rollout/compress`、`thread/inject_items`、`thread/guardianReview`、`thread/approveGuardianDeniedAction`、`mcpServer/event/stream/{start,stop}`、`thread/prediction/request`、`thread/sample`、`thread/sample/cancel`），将精确对齐提升至 `143/186`（共 161 handler；`BATCH107_FINAL_LOCAL_RPCS_PASSED` 与 3 个 AppServer pytest 40 passed；剩余 43 项全部为纯 OAI 云端/账号/远程/语音/UAC/`mock` 边界）；
- `60f79c13`（Batch 108）在 `useGitGutterDecorations.ts`、`EditorActions.tsx`、`EditorPanel.tsx` 与 `i18n/{zh-CN,en}.json` 补齐 Git 装订线 Hunk 点击预览、上下跳转与单块安全还原（优先 `executeEdits` 保留 Undo/Redo；`BATCH108_GIT_GUTTER_HUNK_PASSED`、`tsc`、`vite build`、`check:ui-debt` 与 3 个 Vitest 套件 218/218 passed）；
- `efad2fba`（Batch 109）修复 `desktop/file-surface-audit.test.js` 在 macOS 下 `os.tmpdir()` 规范路径差异，8 个桌面单元测试 72 passed / 0 failed / 3 Windows junction skipped。

Wave 35（`74f58f75` + `c23b8c6a` + `ea3e1b46` + `42ba32f8` + `c208dcee`）收口新封版 `efad2fba`（10 项）与 `b8fe033a`（4 项）共计 14 项对齐缺口：
- `74f58f75`（Batch 111）补齐 `thread/queue/*` 磁盘持久化（`thread_queues.json`）、`data`/`nextCursor` 分页、`thread/queue/changed` 通知及空 `{}` 元数据保留（`BATCH111_QUEUE_PARITY_PASSED`，3 个 AppServer pytest 40 passed）；
- `c23b8c6a`（Batch 112）修复 `view_image` Live/Replay `imageView` 投影、`externalAgentConfig/import` 真实导入、`skills/list` 含已禁用项 `enabled`/`pluginId`、`skills/config/write` 互斥 `name`/`path` 与 `effectiveEnabled`，及根会话 `build_restored_context_builder` 透传 `personality=none`（`BATCH112_APPSERVER_PROMPT_SKILLS_PASSED`，4 个 pytest 文件 44 passed）；
- `ea3e1b46`（Batch 113）修复 `ExternalAgentImportService` 显式同步类别在后续手动导入后被扩写的问题，并在 `TaskTool.resume_background_subtask` 冷恢复前注册 `configure_subagent_limit` 与启用/零槽位校验（`BATCH113_IMPORT_SYNC_AND_SUBAGENT_LIMIT_PASSED`，`check-agent-kernel-boundaries.py` 与 4 个 pytest 文件 191 passed）；
- `42ba32f8`（Batch 114）将 `useGitGutterDecorations.ts` 改为 Myers 最短编辑脚本以精确拆分远距多 Hunk 并单块还原（`MAX_MYERS_D = 1500` 超限回退禁用还原），并为 `ShortcutsTab.tsx` 两项偏好行补齐 `role="alert"` 持久化失败行内报错（`BATCH114_MYERS_GUTTER_PASSED`、`tsc --noEmit`、`vite build`、`check:ui-debt` 与 6 个 Vitest 套件 241/241 passed）；
- `c208dcee`（Batch 115）新增 `conversation.delete` `require_archived` 后端/客户端双向守卫防止误删已恢复会话，并通过 `monacoModelRename.ts` 与 `EditorPanel.tsx` 为已释放非活动 Tab 在单次/连续重命名期间迁移并重绑 `_undoRedoService._editStacks` 撤销栈（`BATCH115_ARCHIVE_DELETE_GUARD_PASSED`、`BATCH115_DISPOSED_UNDO_RENAME_PASSED`、`check-protocol-sync.py`、3 个 pytest 文件 33 passed、`tsc --noEmit`、`vite build`、`check:ui-debt` 与 6 个 Vitest 套件 87/87 passed）。

Wave 36（`78071c46` + `5edaea65` + `abf94a9c` + `2e98d826`）集中收口 20 项高优缺口（4 个 Wave 35 复测残留、3 个历史 P1 及 `a25313c0` 全部 13 项）：
- `78071c46`（Batch 117）打通 `thread/start.baseInstructions` 原样透传、修正 `view_image` 失败保留真实路径、`externalAgentConfig/import` 支持 `source="settings"`/冲突 `skippedCount`/进度完成通知，及 `ShortcutsTab.tsx` 行内偏好保存失败本地化提示；
- `5edaea65`（Batch 118）修复 `H-APPSERVER-CRASH-HISTORY-01`（`ExecutionJournal` 与工具边界实时落盘及非终结轮次判 `interrupted`）、`E14`（延迟保存不覆写重命名后的 `workspaceOwner.path_uri`）与 `E13`（可编辑对比视图随重载实时同步不回写旧文本）；
- `abf94a9c`（Batch 119）修复 `thread/timeline/list` item 封装与 `position`、`thread/attachment/add` 幂等、多 WebSocket 客户端共享 `AppServerService` 广播、自定义分组追加顺序与缺失 `sectionId` 校验、内建 `Pinned` UUID 列表/移动、`thread/list` 三态 `sectionId` 过滤及 `thread/search` 默认 `archived=False` 与 `{thread, snippet}` 投影；
- `2e98d826`（Batch 120）补齐桌面系统通知权限查询与「打开系统设置」门控、`subagent_support.py` 恢复时阻止 `role.toml` 模型漂移、`editorLanguageClient.ts` `resolveCodeAction` 按需加载防止兄弟 404 屏蔽本地 Quick Fix，及 `SkillDetailsDialog.tsx` 无指令空态提示。

Wave 37（`parity-audit-2026-12-02-9d3329a1` 20 项问题）：
- `6d27ff16`（Batch 122）补齐线程已读状态校验与变更通知、`thread/items/read` 数量限制与远程托管 `plugin/skill/read`。
- `a3058741`（Batch 123）补齐 `emit_event` 异步提问投影、`fileChange` patch diff、自动压缩 `context_compaction` 生命周期、自定义压缩提示词与 `compaction_v2` 重试预算。
- `658b7525`（Batch 124）补齐模型目录上下文工具覆盖、`hatch-pet` 原生透明通道提取（兼容旧夹具）、F2 跨文件重命名闭文件哈希校验重算，以及 `PluginsTab`/`SkillDetailsDialog` 未安装插件技能预览与 `included_files` 列表。
- `f3bb369d`（Batch 125）补齐活动侧栏置顶优先互斥/全量优先归档/优先已读范围、`DiffPanel` `git_based_review=false` 禁用与回退、`GitPreferencesSettings` 已选分段按钮去重及 `NotificationsTab` 保存失败中止试听预览。
