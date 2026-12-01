# Typed 工具预算：阶段静态交接（2026-12-01）

结论：仅完成静态调用链核查，**没有新确认 Bug、产品运行、backend 导入或真实 HTTP**。三份草稿未执行、未冻结；本批停止准备，仅阶段交接。

交接核对：`/Volumes/D/MiniCode`，`codex/local-issues-20261129`，HEAD `9fd937d091a3964339e205c9874a9d91819e55a7`，工作树／index 无已追踪改动。业务基线 `8e427803` 未变；本 agent 没改业务、原测试或 Git。下批须重核 output-only 提交后的新 HEAD。

## 实际调用链与预算归属

| Typed 字段 | 真实 producer 与模型预算入口 | Canonical／持久化／wire |
| --- | --- | --- |
| `code_mode_output` | [CodeRuntime result:171](/Volumes/D/MiniCode/backend/agent/code_execution.py:171) 从真实 VM 输出生成有序 ToolResult；[code_mode_model_output:77](/Volumes/D/MiniCode/backend/agent/code_execution_output.py:77) 先按调用者 `max_tokens` 裁正文，再添加状态／时间头；[_present_result:17](/Volumes/D/MiniCode/backend/tools/code_execution.py:17) 再用 issuing model 的 history policy 裁剪。原始 UI 收据／媒体 artifact 与该模型正文分开。 | [typed 深拷贝:3264](/Volumes/D/MiniCode/backend/agent/context.py:3264) 保留已裁正文，typed 媒体承载于正文，[并列 images:3339](/Volumes/D/MiniCode/backend/agent/context.py:3339) 为 `[]`；之后共用下面的 journal／snapshot／Responses 链。 |
| `mcp_output` | [MCPToolProxy result:709](/Volumes/D/MiniCode/backend/mcp/registry.py:709) 返回原生公开 `mcp_result`，不是直接生成 `mcp_output`；[ContextBuilder:3283](/Volumes/D/MiniCode/backend/agent/context.py:3283) 以 issuing model policy、工具 `mcp_output_token_limit` 与 wall time 调 [budget_mcp_output:157](/Volumes/D/MiniCode/backend/mcp/result_projection.py:157)，这里才产生 admission 模型正文。 | [structuredContent 优先:50](/Volumes/D/MiniCode/backend/mcp/result_projection.py:50) 只在无 encrypted 块时成立；有 encrypted 时保留 typed 块次序。原 MCP 结果与已预算 canonical body 不应混同；canonical 后续共用持久化／wire 链。 |
| `history_notes_output` | [HistoryNotesTool.execute:138](/Volumes/D/MiniCode/backend/tools/history_notes.py:138) 选择 issuing policy；[服务预算 header:80](/Volumes/D/MiniCode/backend/agent/history_notes.py:80) 用 `x-openai-tool-output-truncation-policy` 请求服务。本地合同把预算交给服务在加密前应用，[history_notes_model_output:43](/Volumes/D/MiniCode/backend/tools/history_notes.py:43) 分离 log、encrypted body 和图片；错误同样带该 typed 字段。 | 本地 admission 不再普通外存／包装。私有模型正文、log／hook 输出与公开投影是不同边界，不能把服务 fixture 返回值当本地裁剪证明。 |
| `native_tool_output` | [MCP resources:68](/Volumes/D/MiniCode/backend/tools/mcp_tools.py:68) 裁 JSON；[skills budget:14](/Volumes/D/MiniCode/backend/tools/skill_tools.py:14) 计算分页字节预算，[list 调用:65](/Volumes/D/MiniCode/backend/tools/skill_tools.py:65) 传给 catalog。另有 collaboration、消息板、跨环境复制、passive context 等，不能外推全部 producer 有统一限额。 | admission 保留 native body；[post-hook:1694](/Volumes/D/MiniCode/backend/agent/tool_execution.py:1694) 内容改变时同步 native body，尚无本批动态／Source 差异结论。 |

共同链：[store_result:2348](/Volumes/D/MiniCode/backend/agent/tool_execution.py:2348) → [ContextBuilder:3333](/Volumes/D/MiniCode/backend/agent/context.py:3333) → [QueryJournalRecorder:220](/Volumes/D/MiniCode/backend/agent/query_journal.py:220) 从实际 canonical 取 typed body → [journal payload:282](/Volumes/D/MiniCode/backend/agent/execution_journal.py:282)／[reconstruct_history:1150](/Volumes/D/MiniCode/backend/agent/execution_journal.py:1150) → [export_snapshot:4961](/Volumes/D/MiniCode/backend/agent/context.py:4961)／[load_snapshot:5403](/Volumes/D/MiniCode/backend/agent/context.py:5403) → [Responses output:143](/Volumes/D/MiniCode/backend/llm/responses_input.py:143)。四字段均优先投影为真实 `function_call_output.output`，保持 call_id，不能被普通 display receipt 代替。

[累计 per-message 预算:3471](/Volumes/D/MiniCode/backend/agent/context.py:3471) **显式排除四种 typed 输出**；[普通外存条件:3293](/Volumes/D/MiniCode/backend/agent/context.py:3293) 也排除它们。这是已存在的表示／预算分工，排除本身不是新 Bug，也不是本批“累计预算通过”。[truncate_history_output:175](/Volumes/D/MiniCode/backend/mcp/result_projection.py:175) 有 `ceil(limit × 1.2)` allowance；[UTF-8 截断:87](/Volumes/D/MiniCode/backend/mcp/result_projection.py:87) 的 marker 在预算外，图片／encrypted 等项的保留规则也不能凭总长度猜成超额缺陷。

## 既有证据与仍缺组合

- 现有测试源码覆盖 CodeRuntime 收据／history、中文预算与 MockTransport media；MCP stdio→Code VM、helper per-tool 预算／cold snapshot；History/Notes loopback SDK／journal／cold replay；collaboration native 收据→Responses builder。**这里只静态阅读，未产生本批成功数**。
- [上批后端报告](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/backend.md) 有 typed text-only 成功复验；[媒体报告](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness.md) 的 Code Mode／普通正控证据不能外推本批预算矩阵。memory tests01/02、媒体拒绝、runner/profile 继续封存。
- 仍缺合法 PNG／WAV＋UTF-8 紧预算、issuing／next policy、per-tool tighter limit 经真实 producer→warm／cold-snapshot／cold-journal HTTP 的组合，以及 call_id／顺序／原始 UI／artifact 不变。服务 header fixture 不证明服务真正裁剪；native resources 不代表全部 native 工具。
- 已按候选精确去重旧工具搜索预算／错误、argument bridge、typed text-only／media-size 问题；不重开、不重复登记，没有新 Bug ID。

## 候选状态与下批主审要求

三个**未完成、未执行、未冻结**草稿：[run.py](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/tool-budget/run.py)、[exercise.py](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/tool-budget/exercise.py)、[mcp_fixture.py](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/tool-budget/mcp_fixture.py)。PLAN、manifest、runtime/package/binary pins、独立 fence／bootstrap 未齐；没有 run、mirror、receiver 或待续 session。

隔离前提：[config.py:170](/Volumes/D/MiniCode/backend/config.py:170) import 固定读取项目两处 `.env`，STATE_ROOT 不覆盖。主审只同意准备 tracked backend＋必需 root 文件的 owned mirror（原字节／模式／SHA、owned dotenv absence），不读／复制原 dotenv、output、用户状态；本批未复制，准备同意不是执行授权。

未决主审要求：仅以完整 PID／create_time／command 记录匹配的自有进程 TERM；已撤 killpg／SIGKILL，但 identity 异常、残留与 cleanup deadline 未验。PLAN／manifest 先行失败仍不入回执，启动后 identity 失败可能早于有界 drain；首失败收尾不能称可靠。须补 preparation／active／cleanup 及全部资源次数／字节上限，首失败停、不得放宽 I/O。
fence／runtime pins 未复读：Python audit hook 不是 OS sandbox；NativeNetworkRuntime 只可用 owned data URL。MCP 配置字段直接赋值、未用 kernel、constructor／cleanup 失败路径未审，不得称完整配置链或 QueryEngine／App 验收。
下批须重核 HEAD、完整包全文复读并获新授权后才可执行；此次不意味着审计完成或验证通过。
