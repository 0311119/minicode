# Harness 续验（2026-11-30）

当前固定 `8e427803e6d45451e82cba0a01a826f83c85717f`，分支 `codex/local-issues-20261129`。只读业务源码；本域单独补验媒体大小拒绝后的真实自动策略链，不重跑第一轮 69 项。仅使用自有 loopback HTTP、临时会话和临时工具文件，没有云 provider／用户配置／原生 UI 操作。

## 最终结论

`BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY` 的影响已由完整链路补证：在当前小历史中，真实 Code Mode 历史图片遭 HTTP 400 媒体大小拒绝后，去图计数为零，正常 emergency compaction 又因 recent tail 覆盖全部历史而无内容可压缩，最终真实终态为 **failed／api_error**。相同有效 PNG 经真实 `read_file` 产生普通图片时，去图成功、后继请求零图片、HTTP 200、真实终态 **completed**。

最终运行 [pytest-auto-recovery-verified.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/pytest-auto-recovery-verified.xml)：2026-11-30 17:08:29 +08:00，**2/2 通过，0 skip／0 error**。两项分别是缺陷事实观察和正常恢复正控，**不是该 Issue 修复验收通过**。

| 真实 producer | 下一轮实际 HTTP | 实际恢复策略 | 实际终态 |
| --- | --- | --- | --- |
| CodeRuntime → `tool_exec` typed `code_mode_output`，并列 `images=[]` | `request-2`：1 图 → 400；没有恢复后继请求 | strip：`messages=0/images=0/documents=0`；随后 `emergency_compact` 抛 `CompactionNoopError: Nothing to compact` | `failed`，`api_error`，`reactiveCompactionAttempted=true` |
| `ReadFileTool(ArtifactStore)` → 普通 `images` | `request-2`：1 图 → 400；`request-3`：0 图 → 200 | strip：`messages=1/images=1/documents=0`；成功后重建并重试，不进入 compaction | `completed`，`reactiveCompactionAttempted=false` |

## 真实路径与夹具界定

测试源码：[test_media_size_auto_recovery.py](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/test_media_size_auto_recovery.py)。使用既有 `run_model` helper 驱动实际 `QueryEngine`、`AgentSession`、`ContextBuilder`、Responses adapter 和工具执行。`RecoveryObservation` 仅记录 `super().strip_historical_media()`／`super().full_compact()` 的返回或异常，并原样返回／重抛，不替换恢复行为。

两组先完成真实工具生成的第一轮，receiver 的 `request-0/1` 返回 HTTP 200。随后新增不带附件的用户回合，并将同一 receiver 置为媒体拒绝模式：只要 wire 存在 `input_image`，返回 HTTP 400 和 `image exceeds 5 MB maximum (controlled media-size rejection fixture)`；没有图片则返回 HTTP 200。这是一张刻意由夹具拒绝的有效小图，不是对真实 provider 5 MB 限制的验证。

真实调用：HTTP 400 → adapter 错误分类 `media_size` → [provider_stream_error_event.py:372](/Volumes/D/MiniCode/backend/agent/provider_stream_error_event.py:372) → [turn_recovery_runtime.py:36](/Volumes/D/MiniCode/backend/agent/turn_recovery_runtime.py:36) → [loop_recovery.py:95](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:95) 历史去图 → 失败时 [loop_recovery.py:103](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:103) emergency compaction。去图成功的普通图片由 [provider_stream_error_event.py:396](/Volumes/D/MiniCode/backend/agent/provider_stream_error_event.py:396) 重建请求并实际重试。

typed 图片入历史时 [context.py:3339](/Volumes/D/MiniCode/backend/agent/context.py:3339) 保留 typed body、清并列图片；[context.py:3808](/Volumes/D/MiniCode/backend/agent/context.py:3808) 仅检查 `images/documents`，因此返回零计数，[loop_recovery.py:34](/Volumes/D/MiniCode/backend/agent/loop_recovery.py:34) 据此返回 False。后备 `full_compact` 走现有正常压缩；[context.py:4405](/Volumes/D/MiniCode/backend/agent/context.py:4405) 依据现行 [config.py:316](/Volumes/D/MiniCode/backend/config.py:316) 的 20,000-token recent tail 保留策略，在本例小历史无可移除前缀，[context.py:4409](/Volumes/D/MiniCode/backend/agent/context.py:4409) 抛 `CompactionNoopError`。这次没有发生摘要 HTTP 或恢复后继 HTTP；最终 failed 是实际 QueryEngine 输出，不是只根据 strip 返回值推断。

## 图片、canonical 与 wire 原始证据

本次用 Pillow 新生成 1×1 RGB PNG，未继续使用旧测试常量。普通正控的 [owned.png](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/owned.png) 经真实 [read_file.py:183](/Volumes/D/MiniCode/backend/tools/read_file.py:183) → [view_image.py:110](/Volumes/D/MiniCode/backend/tools/view_image.py:110) 的 Pillow verify 后才进入普通媒体历史。

独立后验 Pillow `Image.verify()` → 重开 `load()`、snapshot／wire 解码逐字节对照结果：[png-wire-verification.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/png-wire-verification.json)。图像为 69 bytes，SHA-256 `21e77a420f6e90a61adfe81a9d403086d6c7eb7107de9c776143cf6f9fbd775a`。typed／普通 canonical 与两组拒绝 wire 的图片均等同该文件；typed canonical body 与拒绝 wire 的 `function_call_output.output` 完全一致，`media-cell`、前后正文和图像顺序保持。普通恢复请求保留 `media-read`、原正文和 `media-size recovery` 提示，图像数为零。两组测试都比较了恢复前 deepcopy 与恢复后 canonical，`canonicalPreserved=true`。

| 证据 | 原始位置 |
| --- | --- |
| typed 策略序列／实际 failed | [OBSERVATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me0/OBSERVATION.json)；[events.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me0/events.json:32) 的 media_size 与 failed／api_error 事件 |
| typed 保留的 canonical | [snapshot.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me0/snapshot.json:163) |
| typed 实际拒绝请求 | [request-2.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me0/wire/request-2.body) |
| 普通正控策略／实际 completed | [OBSERVATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/OBSERVATION.json)；[events.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/events.json) |
| 普通正控 canonical | [snapshot.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/snapshot.json:186) |
| 普通正控实际拒绝／恢复请求 | [request-2.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/wire/request-2.body)；[request-3.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/wire/request-3.body) |

两组 [typed receiver-lifecycle.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me0/wire/receiver-lifecycle.json)／[普通 receiver-lifecycle.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/auto-recovery-tests-04/test_observe_full_automatic_me1/wire/receiver-lifecycle.json) 均为 `serverClosed=true/writersClosed=true/errors=[]`。临时 ArtifactStore 已由测试 finally 关闭，没有遗留 receiver 或执行 session。

## 准备失败与第一轮证据不混算

以下均保留以供检查，不记为产品故障；最终主证据为 `auto-recovery-tests-04/`。

| 保留运行 | 准备问题与处理 |
| --- | --- |
| [pytest-auto-recovery.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/pytest-auto-recovery.xml) | typed 观察完成；普通正控手工注入的未 admission 用户媒体未发到 provider，正控夹具不成立。改为真实 `read_file` producer。 |
| [pytest-auto-recovery-validated.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/pytest-auto-recovery-validated.xml) | 两组在产品运行前因审计者漏传 `ReadFileTool(artifact_store)` 构造参数而失败；补正确依赖。 |
| [pytest-auto-recovery-final.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/harness/pytest-auto-recovery-final.xml) | typed 观察完成；普通真实 `read_file` 正常拒绝旧常量 PNG 的坏 IDAT CRC，未产生有效正控。只改夹具为 Pillow 新生成 PNG。 |

第一轮 `backend/media-recovery-tests/` 使用的图片常量可以 load，但 `Image.verify()` 抛 `SyntaxError: broken PNG file (bad header checksum in b'IDAT')`；不能称为“合法 PNG”。它仍可观察 typed 表示与先行策略遗漏，但不能作为有效图片／完整自动恢复的主证据。第一轮报告已明确此限制，并以本轮有效 PNG、真实 `read_file` 正控和完整自动链替代该论据。

## 验证边界与指纹

本轮动态 producer 是 Code Mode 与真实 `read_file`；未证明其他三种 typed producer 的全部组合、真实 provider 接受或限额、真实 HTTP 413、原生压缩、所有 fallback、长历史、模型切换／下一新回合／冷恢复或性能。新 Issue 修复仍需覆盖这些相关验收边界。本例失败只适用于已验证的小历史与当前配置；不能声称所有长历史／云 provider 必然失败或无限重试。

| 文件（本域相对路径） | SHA-256 |
| --- | --- |
| `harness/test_media_size_auto_recovery.py` | `5dd38d9879cef24a987489bed0c0f4a2c41c26f25b3f096184beeaa108e47278` |
| `harness/auto-recovery-tests-04/test_observe_full_automatic_me0/OBSERVATION.json` | `4729517c3aa7ae79e9f9c1ff630afd576a61ef64e3bd96449077f4eecfed660b` |
| `harness/auto-recovery-tests-04/test_observe_full_automatic_me1/OBSERVATION.json` | `7ba0bcc8934134fff21ff9acb446515ff5796a9822990a0fc79cf0d981e9f53b` |
| `harness/auto-recovery-tests-04/test_observe_full_automatic_me0/wire/request-2.body` | `c5a09c3d58b55aefd798fc955977f0740b92b75c33c773852d739f6d5bc9cf75` |
| `harness/auto-recovery-tests-04/test_observe_full_automatic_me1/wire/request-3.body` | `6332a2face902615c9491c8419ffd0ebf3474e57d41c0afc59e23012a62401b8` |

没有改业务源码、Git 分支／HEAD、用户配置或既有验收勾选，也没有提交、推送或新建远程 Issue。第一轮证据不覆写；仅按整合要求修订 `backend.md` 的第一轮／第二轮界定与 PNG 有效性表述。
