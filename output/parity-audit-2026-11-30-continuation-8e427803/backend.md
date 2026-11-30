# 后端续审（2026-11-30）

基线：`8e427803e6d45451e82cba0a01a826f83c85717f`，分支 `codex/local-issues-20261129`。第一轮只读业务源码，证据和验证写本目录的 `backend/`；第二轮完整自动恢复补证另存 `harness/` 和 [harness.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness.md)，不覆写第一轮原证据。

本批确认四项旧问题已经修复并完成独立链路复验，另确认一项原生图片的媒体大小恢复遗漏。业务源码、既有 Issue 勾选、配置和原生 UI 均未修改。

## 旧问题复验

`STATUS.md`、`OPEN-ISSUES.md` 是 2026-11-29 22:32 的旧快照；正式清单已经包含后续修复，不能从旧快照重开这些问题。

| 原 ID／边界 | 当前修复与现行 consumer | 本批独立验证 |
| --- | --- | --- |
| `BE-APPLY-PATCH-HOOK-COMMAND-CONTRACT` | `8c5cbea4`；[tool_execution.py:1624](/Volumes/D/MiniCode/backend/agent/tool_execution.py:1624) 向 Pre/Post 暴露 command，[tool_execution.py:1561](/Volumes/D/MiniCode/backend/agent/tool_execution.py:1561) 映射回 patch 后仍走真实重新授权 | `test_apply_patch_hooks_chain.py` 14 案，包括 Responses custom、真实 HookManager、最终权限／预览、实际文件、原 custom wire 和冷恢复 |
| `BE-LOCAL-COMPACTION-DROPS-HOOK-CONTEXT` | `510cbefc`；[compaction.py:69](/Volumes/D/MiniCode/backend/agent/compaction.py:69) 将 Hook developer 正文、来源 metadata 纳入本地摘要输入 | `test_local_compaction_hooks_chain.py` 7 案，含手动／自动前缀、recent tail、无 Hook／空反馈、实际摘要 HTTP 和冷 Chat／Responses |
| `B-READ-FILE-DUPLICATE-PREVIEW-CONTEXT` 的 monitor 补充边界 | `9f6201fe`；[monitor_tool.py:447](/Volumes/D/MiniCode/backend/tools/monitor_tool.py:447) 标记 UI 投影，[base.py:216](/Volumes/D/MiniCode/backend/tools/base.py:216) 不重复追加；[tool_execution.py:614](/Volumes/D/MiniCode/backend/agent/tool_execution.py:614) 外存后预算化 stdout preview | `test_monitor_output_projection_chain.py` 12 案，真实 managed run/status/write_stdin、并行／streamed、长短输出、artifact／游标、实际 HTTP 和冷恢复 |
| `BE-TYPED-TOOL-IMAGES-BYPASS-TEXT-ONLY` | `f66ae18a`；[base.py:764](/Volumes/D/MiniCode/backend/llm/base.py:764) 统一识别四种 typed body；[context.py:1836](/Volumes/D/MiniCode/backend/agent/context.py:1836) 请求侧去图；[base.py:1257](/Volumes/D/MiniCode/backend/llm/base.py:1257) direct adapter guard | `test_typed_tool_image_projection_chain.py` 36 案，真实 CodeRuntime／ToolExec／QueryEngine、text/image/unknown 能力往返、SDK 四字段、实际 HTTP、canonical／artifact／snapshot／冷恢复 |

四组一次正式合跑 **69/69，通过，0 skip／0 error**。证据：[pytest-validated.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/backend/pytest-validated.xml)，实际 wire／snapshot／Hook／文件证据在本域 `backend/current-tests-02/`。

首次准备运行因审计者没有先创建 `--basetemp` 的父目录而产生 69 个 setup error；未执行产品测试，保留 [pytest-current.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/backend/pytest-current.xml)。修正目录准备后在新的 `current-tests-02/` 正式运行，未改产品或原测试以取得通过。

## 新 Issue

- [ ] [BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY] [P2] 媒体大小恢复遗漏 Code Mode 原生图片，去图策略返回无操作且后继请求仍带同一图片
  - 位置：当前固定 `8e427803` 的 [context.py:3808](/Volumes/D/MiniCode/backend/agent/context.py:3808) 只识别并列 `images/documents`；[context.py:1800](/Volumes/D/MiniCode/backend/agent/context.py:1800) 即使标记 withheld，也只清这两个字段；[context.py:3339](/Volumes/D/MiniCode/backend/agent/context.py:3339) 对 typed 工具结果有意令并列 `images=[]`；[loop_recovery.py:34](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:34) 依据零计数返回 False；[responses_input.py:149](/Volumes/D/MiniCode/backend/llm/responses_input.py:149) 后继发送完整 `code_mode_output`。
  - 触发与真实调用链：支持图片的模型执行真实 `tool_exec` cell `text("before"); image(pngDataUrl); text("after")`；[code_execution_output.py:68](/Volumes/D/MiniCode/backend/agent/code_execution_output.py:68) 生成 `input_image` → [code_execution.py:171](/Volumes/D/MiniCode/backend/agent/code_execution.py:171) 返回 images 与 typed body → ContextBuilder 入历史时保留 typed body 并清并列 images。稍后用户发不带新附件的下一轮。若 provider 将历史媒体判为过大，[provider_stream_error_event.py:372](/Volumes/D/MiniCode/backend/agent/provider_stream_error_event.py:372) → [turn_recovery_runtime.py:36](/Volumes/D/MiniCode/backend/agent/turn_recovery_runtime.py:36) → [loop_recovery.py:95](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:95) 的先行历史去图策略调用实际 `ContextBuilder.strip_historical_media(keep_recent_user_turns=1)`，但旧 tool 的并列字段为空，被跳过。
  - 第一轮实际／预期：真实 CodeRuntime→ToolExec→QueryEngine 生成 1px 图载荷，随后调用同一真实恢复策略，再经 ContextBuilder／adapter 向自有 loopback HTTP 发后继请求：策略返回 **False**，withheld 消息数 **0**，旧 `recovery-cell` 的最终 `function_call_output.output` 仍有 **1 份 input_image**；canonical 原图保持。该轮沿用旧测试 PNG 常量，后来经 Pillow verify 确认有坏 IDAT CRC，不能称为“合法 PNG”；typed 表示与策略观察仍成立，但有效图片及完整自动链以第二轮为主证据。预期先行恢复应识别历史 typed 图片，仅对当前请求替换为媒体大小提示，保留 call_id、前后正文和 canonical 原图，普通附件保护逻辑保持。
  - 可复用的现有能力：[LLMMessage.has_image_inputs / without_image_inputs](/Volumes/D/MiniCode/backend/llm/base.py:764) 已统一处理 `code_mode_output/mcp_output/history_notes_output/native_tool_output`；媒体大小恢复没有复用这一识别／不可变请求投影。修复时应为“大小拒绝”提供准确占位，避免误用“模型不支持图片”的提示。
  - 参考合同：本项依据 MiniCode 自身 `strip_historical_media` 的已实现恢复合同及现有普通附件回归，不宣称已证明 Codex 有同名媒体大小恢复实现。已修 text-only Issue 针对能力拒绝；本项明确是 **image-capable 模型的 size recovery**，根因和分支独立。
  - 验收标准：普通图及四种 typed 图片均纳入去图计数和当前请求投影；最新 user 附件按现有 `keep_recent_user_turns` 合同保护；保留每个 typed result 的 call_id、结果类型、文本顺序、错误状态和其他字段，不能删除整条 tool result或永久清 canonical 图片。恢复请求不得继续带被 withheld 的 typed 图片；下一新回合／模型切换／snapshot 冷恢复仍能恢复原图。图片大小恢复提示和统计应反映实际剔除内容。
  - 验证方式：在新域使用真实 CodeRuntime／ToolExec／QueryEngine 生成 typed 图，新增无附件下一轮，注入确定的 provider 媒体大小错误并追真实恢复／后继 HTTP；核对原图未再发送、artifact 可读、call_id／before-after 保持。补四字段受控 SDK admission、普通用户图片／PDF、无媒体、最新用户附件保护、重复恢复、模型切换与冷恢复正控；检查恢复 notice 来源。不能仅 spy 去图函数返回值。
  - 本批证据：[test_typed_media_recovery_observation.py](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/backend/test_typed_media_recovery_observation.py)、[OBSERVATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/backend/media-recovery-tests/test_observe_real_code_image_s0/OBSERVATION.json)、[pytest-media-recovery.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/backend/pytest-media-recovery.xml)；实际 wire 在同一观察目录的 `wire/request-2.body`。**2/2** 是一项缺陷事实观察加一项现有普通附件／PDF去图及冷恢复正控，不能解释为该新问题通过验收。
  - 第一轮验证限制：没有向真实 provider 发送图片、没有注入实际 HTTP 413、没有执行自动恢复的 emergency compaction fallback。动态证明的是先行去图策略遗漏与未经 fallback 的实际后继 wire，且继承 PNG 常量存在 CRC 限制。第二轮已用有效 PNG 补完整自动策略链，见下节；仍不能声称所有云 provider 必然失败、无限重试或所有 fallback 均失效。四种 typed 字段在该恢复分支的遗漏为源码确认，动态 typed producer 只使用 Code Mode。
  - 修复状态：待修复；未修改业务代码，未重开旧 text-only／read_file 问题。

## 第二轮补证：完整自动恢复

第二轮另用 Pillow 新生成有效 PNG，使用真实 CodeRuntime／ToolExec 与真实 `read_file` 正控，经实际 QueryEngine 接收 loopback HTTP 400 媒体大小拒绝，跟踪真实 strip → fallback／retry → terminal。最终 [pytest-auto-recovery-verified.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/pytest-auto-recovery-verified.xml) **2/2 通过**，不是修复验收：typed 去图零计数 → `emergency_compact` 抛 `CompactionNoopError: Nothing to compact` → 真实 `failed/api_error`；普通 `read_file` 去图 1 条／1 图 → 实际零图请求 HTTP 200 → `completed`。typed 在该小历史没有恢复后继 HTTP，不将第一轮“去图后仍发图”与第二轮“最终失败”混为同一运行。

主证据：[harness.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness.md)、[typed OBSERVATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me0/OBSERVATION.json)、[普通 OBSERVATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/OBSERVATION.json)。图片 verify 与 canonical／wire 解码逐字节对照见 [png-wire-verification.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/png-wire-verification.json)：有效 1×1 RGB、69 bytes，两组 canonical 保持，typed 拒绝 wire 与 canonical body 完全一致，普通恢复 wire 零图且 call_id 与提示保留。第二轮准备失败单独保留在 harness 报告，不记为产品缺陷。

## 两轮边界

第一轮共 **71 项成功检查**：69 个旧问题真实链路复验、1 个新缺陷事实观察、1 个普通附件恢复正控；第二轮另补 **2 项**完整自动链观察／正控，未重跑旧 69 项。只使用自有 loopback HTTP、临时 owner／workspace 和现行测试，未联系云 provider、改配置或操作原生 UI。目录／分支／HEAD／工作树／暂存区保持，`git diff --check` 通过。本报告不代表全后端组合、原生 UI、云首字性能或全部审计完成。
