# 后端与 Harness 清单逐项复核

2026-12-01；目录 `/Volumes/D/MiniCode`；基线 `e81e7656dd31b7b6743d4e1726c33ece2b733c9a`；任务分支 `codex/continue-page-chain-audit-20261201`。

范围：原 `output/parity-audit-2026-12-01-codex-gap-10f137c0/ISSUES.md` 中全部 18 个 BE 条目与 15 个 HARNESS 条目。以下是源码与调用链复核，不等于 33 项行为或所有页面的运行验收。路径均相对项目目录；引用行号为本次检查时的位置。Codex 桌面 RPC 引用简称 `readable` 指 `.tmp/codex-desktop-reference/readable/739301.37a39f26d6.js`；Rust 参考简称 `core` 指 `.tmp/codex-src/codex-rs/core/src`，`features` 指 `.tmp/codex-src/codex-rs/features/src/lib.rs`。

原清单的“78 条已核实的真实差距／全量盘点完成”不成立。把 AppServer 路由缺失、内部协议差异、默认关闭的开发中特性和可见产品缺陷混为一谈，会导致错误的优先级与重复开发。本表保留原 ID 便于追溯。

## 一、18 个后端条目

| 原 ID | 复核结论 | 实际调用链、修正范围 |
| --- | --- | --- |
| BE-NETWORK-PROXY-CREDENTIAL-MASKING | 部分成立 | `backend/environments/process.py`、`backend/network/` 无 Codex `credential_broker` 式 dummy 凭据出站注入；但 `features:1612` 是 **UnderDevelopment、默认 false**。只能登记可选实验能力差距，不能仅据缺少此能力定为已确认 P1 凭据泄漏。需具体输入、出站域名与实际泄露复现才能成立安全缺陷。 |
| BE-APPLY-PATCH-STREAMING-PROGRESS | 成立 → 本批已修复（`8fa967bf`） | `backend/agent/provider_event_projection.py:501` 在工具开始时创建 preview consumer，`:518` 消费参数 delta；`backend/tools/base.py:832` 仅对覆写 `streamed_input_preview` 的工具启用。已复用该既有 preview hook 在 `apply_patch_parser.py` 增加 `parse_patch_preview`、在 `streamed_input_preview.py` 增加 opt-in 节流未闭合字符串解析、在 `ApplyPatchTool.streamed_input_preview` 产出 `diff: {plus, minus, files}`，并在 `backend/agent/message.py` 清洗透传 `diff.files`。后端 5 个测试文件 77 passed + 投影脚本通过；未做真实远端 LLM 流式回放。 |
| BE-MCP-CONNECTION-SHARING-AND-LAZY-STDIO | 部分成立 | “完全没有缓存延迟启动”是误报。`backend/mcp/environment_runtime.py:335-345` 为子 agent 创建 `LazyWhenCached` manager，`manager.py:1737-1746` 投影缓存，`:2363` 真正调用时唤醒；`connections.py:395-424` 按 identity 共享 producer，生命周期 owner 为 thread。仍未证明任意独立会话间共享 stdio 连接；父会话默认 Eager。Codex `features:1742` 的 connection sharing 默认 false，不能把现有 thread 内池误说不存在。 |
| BE-THREAD-INPLACE-ROLLBACK | 成立 | `readable:10549,11088,11117` 有真实回滚调用；`backend/app_server/service.py:1266-1315` 未注册 `thread/rollback`，WS 现有 `handle_context_fork`（`backend/ws/handlers/conversation.py:5127`）新建分支，不能代替原地回滚。清单需保留。 |
| BE-THREAD-BACKGROUND-TERMINALS-CLEAN | 部分成立 | `readable:11280` 有清理调用，AppServer/WS 未有对应会话批量清理命令；但现有 `backend/terminal/manager.py:1031` 已有按 owner 的单命令 cancel，`:1363` 有 shutdown，关闭会话链有进程回收。差距是“独立批量清理入口及 RPC”，不能写成没有后台进程回收。 |
| BE-APP-SERVER-FS-WATCH | 部分成立 | JSON-RPC `fs/watch`/`fs/unwatch` 缺失属实（`readable:7965,7971`；`service.py:1307-1312`）。MiniCode 生产 WS 已经由 `backend/ws/session_lifecycle.py:554-585` 启动 `WorkspaceFileWatcher`，捕获工作区后推送变更。必须限定为外部 AppServer 协议差距，不能再实现一个平行 watcher 来修桌面文件刷新。 |
| BE-APP-SERVER-CONFIG-WRITE | 部分成立 | `service.py:1274` 仅注册 JSON-RPC `config/read`，缺少 Codex 的 keyPath/expectedVersion/batchWrite 合约（`readable:4878,10088`）。MiniCode 设置页通过各 settings service 与现有分层配置写入；例如 `backend/services/feature_flag_settings_service.py:101-147` 已经校验、跑 ConfigChange hook 并原子更新。不得扩大为设置页不能保存。 |
| BE-APP-SERVER-FUZZY-FILE-SEARCH-SESSION | 部分成立 | `fuzzyFileSearch/session*` RPC 缺失（`readable:37694`），但“每次按键重新全量扫描”不实：`backend/services/workspace_api_service.py:201-216` 调 `get_global_fuzzy_search`；`backend/workspace/fuzzy_search.py:129,157-161,214-227` 使用 generation 缓存和预建字符索引；文件变化在 `file_watcher.py:262` 失效缓存。保留增量 RPC 会话与多根适配差距，删除未经证明的性能结论。 |
| BE-LLM-REQUEST-COMPRESSION | 部分成立 | MiniCode LLM HTTP adapters 未设置请求体压缩；但 `core/client.rs:1937-1947` 明确只在 **enable_request_compression && uses_codex_backend && is_openai** 时启用 zstd。原标准把所有兼容端点和 Anthropic 都包括进来超出了对照行为。只有命中相同上游能力边界才应计入差距，不能盲目压缩第三方端点。 |
| BE-APP-SERVER-CORE-RPC-PARITY | 成立（限协议） | `service.py:1266-1315` 的 43 个 handler 确实未覆盖所列 v2 RPC；`readable:18444` 是方法映射。原条目已经承认内部 goal/queue/sections 等具备，后续验收应在协议适配层复用这些服务。它不是 20 多项产品能力缺失，也不是全部页面交互失效。 |
| BE-APP-SERVER-PROCESS-AND-INTERACTIVE-RPC | 成立（限协议） | `readable:18444,18535,21026` 声明进程与持久附件方法，MiniCode AppServer 未绑定。现有 `backend/ws/handlers/terminal.py:617`、`backend/environments/process.py` 有终端和执行环境进程链。仍需按 Codex 合约补外部 RPC，不能把生产终端当成不存在。 |
| BE-THREAD-SEARCH-OCCURRENCES | 成立（限协议） | JSON-RPC 表无 `thread/searchOccurrences`；参考 `readable:18444` 及 `core` 对应 thread processor 有搜索实现。需要独立验证整个存档/分页覆盖和定位语义；当前仅能证明路由缺失，不能由此断言所有会话搜索 UI 不工作。 |
| BE-GUARDIAN-DENIAL-RECONSIDERATION | 部分成立 | `backend/agent/guardian/service.py:139-158` 当前单次评估产出 receipt，未见 DenialResample 复审；`core/guardian/review_session.rs:608-614` 的注入由 feature 控制，`features:2174-2177` **UnderDevelopment、默认 false**。可保留可选实验差距，不能假定 Codex 每次拒绝都复审。 |
| BE-MARKETPLACE-UPGRADE | 部分成立 | AppServer 没有 `marketplace/add/remove/upgrade`，`readable:54275` 有升级调用。MiniCode 并非无市场源管理/刷新：`backend/plugins/manager.py:789,925,957` 已有 add/remove/refresh，安装路径 `:237` 会 refresh。尚不能把“升级市场索引”直接等同于“升级全部已安装插件”；应按实际升级请求与现有 registry 语义再拆验收。 |
| BE-REMOTE-CONTROL-PAIRING | 未证实为当前产品缺陷 | MiniCode 未暴露同名 pairing/client RPC；`readable:32309,55421-55430` 有远程配对及设备列表调用。但原表未追出所需账号、云端 environment/client 服务与许可门控，也无 MiniCode 可见入口失败复现。Codex `features:2318` 的旧 RemoteControl flag 已是 Removed。按用户要求不能自创本地配对服务来“补齐”未知远程协议；保留为待确认适用性的差距。 |
| BE-REALTIME-LIST-VOICES | 误报（后端接口已存在） | `backend/realtime/protocol.py:106` 返回 V1/V2 音色列表和默认音色；`backend/ws/handlers/realtime.py:14-30` 支持无 thread 和指定 thread 的 listVoices，并在 `:65` 的 HANDLERS 注册 `thread/realtime/listVoices`；`backend/ws/command_dispatcher.py:117` 和前端 `protocol/realtime-types.ts:50` 也接线。若缺前端动态下拉，应另验前端，不能保留“后端没有枚举接口”。 |
| BE-OTEL-TRACING-AND-METRICS-EXPORT | 成立（限 OTLP 导出） | 当前 backend 未引入 Python OTel exporter，`backend/runtime_env.py:202-205` 只是敏感 OTLP header 环境键处理。Codex `codex-rs/otel` 是独立能力。MiniCode 已有 `backend/agent/turn_trace.py:1-56` 延迟标记和 runtime metrics 文件；不得扩大为运行过程完全没有 trace/metrics。 |
| BE-BROWSER-REMOTE-SECURE-CDP | 未证实为复刻缺陷 | `backend/tools/browser_support.py:378-401` 同时限制 HTTP discovery、loopback 和 ws，是一致的本机端点策略，非仅漏支持 wss。旧表未提供 Codex 对应浏览器用户入口/允许远程端点的真实调用链，新增任意远程 CDP 需要产品与权限模型依据。限制存在，但不能仅据 raise 把它记成应立刻去除的 bug。 |

## 二、15 个 Harness 条目

| 原 ID | 复核结论 | 实际调用链、修正范围 |
| --- | --- | --- |
| HARNESS-INSTANT-INTERRUPT-AND-UNBOUNDED-RETRY | 部分成立 | “没有持续连接重试”误报：`backend/agent/provider_stream_transport.py:105-120` 将未建立连接失败放入独立无界重试，`policies/stream_retry.py:54-76` 5→60 秒封顶退避，`backend/config.py:338` 默认启用。steer 也并非没有：`provider_stream_event_dispatch.py:151-165` 在安全文本边界进入 `provider_stream_control.py:42-120`，接收用户输入并关旧 stream。真实剩余差异是等待下一个 provider event 时（`provider_stream_wait.py:63`）没有单独 steer wake；静默推理或无 chunk 的情况不等同于即时抢占，前景工具等待也需独立验。应拆条。 |
| HARNESS-COMPACT-MODEL-FALLBACK | 未证实为原描述的故障 | 没有同名旧模型失败→当前模型 fallback helper，但 `backend/agent/context.py:4690-4728` 的普通摘要直接使用当前 `_llm`，async candidate 用 model identity 匹配（`async_compaction.py:43-49`），不能仅据没有 helper 推断会沿用错误旧模型。Codex `core/compact_model_fallback.rs:10-36` 还限定模型变化、错误种类及 OpenAI auth。需要复现实际模型切换→旧模型压缩失败场景，才能确认对应用户故障；本次不虚构。 |
| HARNESS-RETAIN-CLIENT-TOOL-OUTPUTS | 成立（限定 orphan 具名客户端输出） | MiniCode `LLMMessage`/compaction 未建 `client_authored` 保留策略。Codex `core/compact_retained_tool_outputs.rs:7-20` 仅保留 **client_authored && FunctionCallOutput(call_id=None,name=Some)**，不是全部客户端工具结果。原验收应加这些条件，否则误把普通工具输出无限保留、扩大上下文。 |
| HARNESS-USER-SHELL-COMMAND | 成立（限协议与无 LLM 注入链） | `service.py` 与 WS 未注册 `thread/shellCommand`，Composer 无对应命令链；`readable:18444,18535` 只证明协议存在，未证明桌面端一定用 `!cmd` 作为入口。需复刻 source 的真实入口，不宜自行发明 Composer 命令。现有集成 terminal/command tool 不能替代“用户执行后注入会话且不请求模型”。 |
| HARNESS-COMMAND-SESSIONS-WORLD-STATE | 部分成立 | 没有每个采样步的 command session delta world-state；但 `backend/agent/context.py:4090-4124` 已在压缩后恢复 owned command ID/状态/游标，`loop_bootstrap.py:608` 绑定后台命令 manager。Codex `features:1802-1805` 对该功能默认 false。剩余是可选每步 delta，不能说压缩后命令会全部被遗忘。 |
| HARNESS-SHELL-SNAPSHOT | 成立（但原因需缩窄） | `backend/workspace/executor_local.py:363-364` 拒绝传入 shell_snapshot，peer info 标注不支持；Codex shell_snapshot 默认 true（`features:1232-1235`），v2 另为默认 false（`:1254`）。保留快照捕获/复用差距；未实现快照并不能证明普通 login shell 的环境、函数、别名完全失效，后者需实际命令启动配置验证。 |
| HARNESS-DEFERRED-EXECUTOR-WAIT-FOR-ENV | 部分成立 | 无 `wait_for_environment` 工具。但 MiniCode 已有 `backend/agent/environment_runtime.py:87-179` 的环境准备与 thread owner，不能说没有远端环境生命周期。Codex `features:1260-1263` 为 UnderDevelopment 默认 false；`core/tools/spec_plan_tests.rs:784-839` 明确 feature 与 host config 双门控。保留可选延迟激活差距。 |
| HARNESS-NON-PREFIXED-MCP-TOOL-NAMES | 成立（可选实验差距） | `backend/mcp/registry.py:62,145-147` 固定 `mcp__` namespace，已有冲突 hash/128 字节处理（`:55-97`），缺无前缀配置模式。Codex `features:1838-1841` 默认 false。不能把已存在的 collision 消歧也当缺失。 |
| HARNESS-SUBAGENT-DEFAULT-CONTEXT-AND-ENV | 部分成立 | 子模型预算已存在：`backend/tools/subagent_support.py:679` 调 `config_with_model_budget`，`agent_tools.py:2209-2218` 使用 child config，`:3491` 绑定 child model info。registry `:2959` fork，不能说工具一概不继承；但 `:3587-3588` 继承的是 parent turn 环境 clone，和新的 thread 语义并不等价。Codex `core/agent/child_config.rs:149` 的特性特指清除 inherited model_context_window/auto_compact 显式覆盖，另外两项亦默认 false（features:1658-1673）。应拆成明确的“显式上限覆盖清除”“thread 环境”“client dynamic specs”三项，后者仍需实测，不可一并判无。 |
| HARNESS-CURSORRULES-COMPATIBILITY | 成立（兼容功能差距） | `backend/agent/instruction_discovery.py:23-32` 原生规则为 `.minicode/INSTRUCTIONS*` 与 `AGENTS*`，未解析 `.cursor/rules/*.mdc` frontmatter。原表没有 Cursor 可复用实现依据，也不是 Codex 桌面行为；应保持为编辑器生态兼容提案，不能不经 precedence 设计就自动加载所有 Cursor 规则。 |
| HARNESS-SKILL-CATALOG-DELTAS | 部分成立 | 预算内目录 **delta** 未实现；但“同一会话技能修改必须重启”不实：`backend/agent/context.py:862-880` 每个新 turn 获取 snapshot，`query_engine.py:1086`/`loop_bootstrap.py:361` refresh；`ws/session_lifecycle.py:548` 同步技能 watch roots。Codex `features:2060-2063` 的 delta 默认关闭。限定为同一采样窗口的增量公告能力，勿重复开发技能刷新。 |
| HARNESS-RETAIN-CLIENT-DEVELOPER-MESSAGES | 部分成立 | 通用历史里 client-authored developer 保留策略缺失，Codex该 flag 默认 false（features:2396-2399）；但“压缩后宿主约束丢失”不能泛化：`backend/agent/context.py:1716-1717` 每次重建固定 developer instructions，`:1723-1767` 重建技能/协作/工具 runtime 指令；`compaction.py:69` 对 hook additional_context 也进入摘要输入。需要针对原始客户端注入历史消息测试，不能把固定宿主指令算丢失。 |
| HARNESS-IMAGE-RESIZE-NOTICE-AND-UNIFIED-BUDGET | 部分成立 | 没有统一 resize notice；但 Codex `core/image_preparation.rs:47-53` 限制 unified budget 为 responses_lite 或支持 original detail 的模型，resize notice 则默认 false（features:2006）。MiniCode `backend/mcp/result_projection.py` 有 Source 图像 patch-grid 计量，`context.py:1047-1057` 计入图片 token，`llm/compaction_v2.py:22-61,93-131` 在 64k 保留预算中计算/裁剪图片组（对应默认 true 的 compaction_image_budget）。不能写“没有图片预算”，也不能把预算计量与像素重新采样混为一谈；要分别测模型能力、resize notices 与各输入渠道。 |
| HARNESS-UNWIRED-FEATURE-FLAGS | 部分成立；可见缺陷已修 | 三个 flag 无运行时消费者的判断成立；但两个 guardian flags 原本就在 `backend/services/feature_flag_settings_service.py:59-61` 隐藏集合中。仅 `agent_trace_export_v1` 仍生成桌面开关，本批已加入同一隐藏集合，保留配置有效值与 override 兼容。AppServer 原始 inventory 仍可以返回配置键（它没有实现运行能力的新承诺）。不得称三个设置开关都可见。 |
| HARNESS-CRITICAL-PATH-TIMING-AND-METRICS | 部分成立 | 无 Codex direct-tool-timing 式并行 DAG 关键路径归因；features:1428-1437 两项都是 UnderDevelopment、默认 false。MiniCode 已有 `backend/agent/turn_trace.py` 延迟标记、`runtime.py:4276` 批量 metrics、`:4405` list_runs snapshot 及 UI 消费 `ws/agent_runner.py:1417`。仅可保留关键路径算法和 Codex 特定快照协议差距，删除“没有任何运行时快照”结论。 |

## 三、本批确认并修复的实际缺陷

- `BE-APP-SERVER-FEATURE-BOOLEAN`：`backend/app_server/service.py:1406` 原来对 `feature_flags_payload` 返回的非空 `{enabled: false}` 字典执行 `bool(...)`，使关闭的功能在 `experimentalFeature/list` 中全部显示为 true。现已取内部 `feature["enabled"]`。新增 `backend/tests/test_app_server_feature_projection.py` 经真实 JsonRpcSession 初始化、initialized、请求响应路由验证配置 false、配置 true、环境覆盖 true/false，避免只测试同名辅助函数。
- `HARNESS-UNWIRED-FEATURE-FLAGS` 的可见部分：隐藏 `agent_trace_export_v1` 桌面实验设置行，保留内部解析与既有设置内容。`backend/tests/test_feature_flags.py` 补充 effective/overrides 与原文件内容保持的验证。

验证命令：`.venv/bin/python -m pytest backend/tests/test_feature_flags.py backend/tests/test_app_server_feature_projection.py -q`；结果 **17 passed**，日志 `backend-feature-tests.log`。本批不访问真实模型、不调用付费服务、不发送任何消息、不修改用户设置。所有源码变更仅限上述两个生产文件、对应两个测试文件；主审已于 `cd204030` 集成提交。

尚需工作：成立条目的实现与逐项运行验收；“部分成立”需要按限定范围重写；“未证实”需要真实入口/平台/模型场景复现。当前证据不能支持“前后端所有页面全部检查完成”。
