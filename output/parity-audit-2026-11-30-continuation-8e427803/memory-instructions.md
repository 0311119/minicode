# 记忆撤权／后继请求／冷 snapshot：第二批取证

状态：**两次授权取证均已结束，本域最终关闭，不再改脚本、放宽 gate 或重跑。第一次 V1 在 fixture／collector 隔离处失败；第二次 V1 的两个 Phase 1 job 与两次真实 loopback HTTP 完成，但首次 Phase 2 在宿主配置准备边界失败，未成功发布。两次均 `-x` 停止、V2 未执行；本次 warm／fresh／cold 消费 HTTP 均为 0。后继请求／cold 仍是未验缺口，不是产品行为反例。**

执行时文档 HEAD 为 `2052225cd03d913b4a363ffac1448283a6ff68bb`，业务源码仍与 `8e427803e6d45451e82cba0a01a826f83c85717f` 相同；分支 `codex/local-issues-20261129`。本子域只新增此报告和 `memory-instructions/`，不改业务、原测试、旧报告、暂存区或 Git 历史。主审的 `ISSUES.md`／`verify-audit.mjs` 修改保持。

## 第一次执行：fixture／collector 失败，原件封存

主审全文复读 584 行脚本、报告、`freeze-01.json` 并核三个 SHA 后，授权一次 V1/V2 取证；仅新增 `-x` 使首个失败立即停止，不扩大矩阵。执行前目录／分支／HEAD／空暂存区、39 个源码依赖及三个冻结 SHA 一致，`tests-01`／XML 不存在。实际命令与冻结校验在 [preflight-01.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/preflight-01.json)。

2026-11-30 21:26（UTC+8）结果：exit 1，XML 为 `tests=1 / failures=1 / errors=0 / skipped=0`，suite 用时 1.479s。首个 V1 失败后 V2 **未执行**，不是一个跳过成功项。原 [pytest-01.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/pytest-01.xml) 和完整工具返回日志 [pytest-01.log](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/pytest-01.log) 保持。

第一异常链是 `MemoryGenerationCoordinator.__init__ → FileMemory._ensure_initialized → atomic_write_text → file_mutation_locks → FileLock/os.open → OwnedIO PermissionError`。真实 [atomic_io.py:42](/Volumes/D/MiniCode/backend/atomic_io.py:42) 把 `_MUTATION_LOCK_ROOT` 在 import 时绑定到默认系统临时目录的 `minicode-mutation-locks`；[atomic_io.py:81](/Volumes/D/MiniCode/backend/atomic_io.py:81) 的真实锁按 canonical 自有目标 SHA 生成 lock 文件。root fixture 未隔离该根，本脚本禁止系统 temp 写入，所以拒绝锁路径。**不是 FileLock 本身的产品失败。**

随后 finally 的 `repository.get_conversation` 再触发同一未隔离锁根，导致 `source-transcripts.json` 采集失败并掩盖顶层异常。故 `OBSERVATION.json`／`io-observation.json` 没有生成，不把它们伪造成通过回执。源脚本未改、39 个原依赖指纹一致；执行前版本已逐字另存 [executed-01.py](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/executed-01.py)，SHA256 `eaed42cc369a84cfaf78ef8e254134f794914f5690bc44a4057d6a8398a8c1ac`。原 [freeze-01.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/freeze-01.json) 是第一次执行前审批记录，报告后来补结果不改该历史冻结记录。

收尾证据来自本域原 [receiver-lifecycle.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-01/test_published_source_revoke_r0/wire/receiver-lifecycle.json) 和新 [postflight-01.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/postflight-01.json)：provider request body **0**；receiver/server/writers/tasks 均已关闭／settled、无 receiver error；执行进程结束后以 `mode=ro&immutable=1` 只读 owned swarm SQLite，`runtime_leases` 为空，真实 lease 已释放；无 `.consolidation-*`／`.previous` 树。后收集器没有导入产品，直接读取 owned 原始 JSON/transcript 和不可变 SQL；没有读取或清理系统临时锁根。

未到达 `run_startup`、任何 Phase 1/2 发布、撤权、正常 cooldown 对照、时间夹具、真实 memory tool、fresh/cold 或其 HTTP，所以本次不能外推这些链的成功／产品失败。guard 在 source fixtures 创建后才生效，前段真实 repository fixture 也会用默认 mutation-lock 根；本次不能声称命令全程仅写 basetemp。现有 source 原始文件、18 个本域产物清单、缺失回执列表均保存在 postflight，不覆盖或删除 `tests-01`。


## 最后一轮最小修订与执行前冻结

主审独立复读 atomic_io 后只批准三行最小修订：在每组开始、任何 repository/source/Git fixture 产品写之前，将测试内 `_MUTATION_LOCK_ROOT` 设为 `tmp_path/owned-mutation-locks`，补对应 import 与 SOURCE_FILES 指纹。真实 `file_mutation_locks`／FileLock／canonical key／registry 不变，不清锁、不放行系统 temp。原 [minimal-diff-02.patch](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/minimal-diff-02.patch) 保持；atomic_io SHA256 为 `006f4c47423367e8509d050041e71291db7fd72787b7f796cc5fa5d6e20e6da0`。

主审随后复读 586 行脚本、报告、40 个依赖与第一次原件，核三个 SHA 后批准最后一次 V1/V2、`-x`、新 tests-02。执行前校验见 [preflight-02.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/preflight-02.json)。[freeze-02.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/freeze-02.json) 保留执行前 `NOT_EXECUTED` 历史状态与报告 SHA，不事后改写审批记录；结果仅补在本报告／postflight。两份原 freeze、第一次脚本快照与实际第二次主脚本均未改。

## 第二次执行：Phase 1 完成，首次 Phase 2 宿主准备失败

2026-11-30 22:30（UTC+8）最后一次命令已结束，session `95331`、exit 1。原 [pytest-02.xml](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/pytest-02.xml) 的 suite 起点为 `2026-11-30T22:30:25.934426+08:00`：计划 2 项，实际执行 1 项、通过 0、失败 1、error 0、skipped 0、V2 未执行 1 项；suite 2.013s、V1 testcase 1.161s。完整实际工具输出封存为 [pytest-02.log](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/pytest-02.log)。不是两项已通过或 V2 已跳过验收。

| 阶段 | 第二次 V1 的实际观察 | 第二次 V2 |
| --- | --- | --- |
| 两个 owned source 的 Phase 1 | 两个 job `succeeded`；真实 Responses HTTP 2 次、受控 SSE `response.completed` 2 次 | 未执行 |
| 首次 Phase 2 与合并发布 | 真实 claim／Git staging／内部 QueryEngine 已开始；job `error`，`last_error=MemoryConsolidationAgentError`、`last_success_revision=null`；`MEMORY.md` 空、`max_consolidated_threads=0` | 未执行 |
| warm 消费首次摘要 | 未到达；真实消费 HTTP 0 | 未执行 |
| 撤销 E／保留 T、正常 cooldown、owned job aging、第二次发布 | 全部未到达；E/T metadata 都仍 `enabled`、revision/content_revision 1 | 未执行 |
| fresh search/read、旧 E 路径 not-found、cold snapshot 新 builder/session | 全部未到达；fresh HTTP 0、cold HTTP 0，消费者目录／snapshot 不存在 | 未执行 |

两个原请求 [request-0.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/wire/request-0.body)／[request-1.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/wire/request-1.body) 分别含 E／T 的真实 source rollout，`stream=true`、tools 0，大小 32952／32954 bytes；原 headers 记录 `POST /v1/responses HTTP/1.1`、`Host: 127.0.0.1:51871`，显式 fake key。原 [response-0.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/wire/response-0.body)／[response-1.body](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/wire/response-1.body) 是受控 SSE，返回对应 extraction JSON；不是 MockTransport 或云模型自主遗忘证据。**Phase 2 provider HTTP 为 0**，不得把这 2 次 Phase 1 抽取误算为消费或 consolidation 请求。

[published-first.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/published-first.json) 是真实 reset lock 下 `run_startup` 后的树／SQL 一致观察；文件名来自执行前脚本，**不表示首次发布已经成功**。原 Stage 1 输出、raw/rollout 文件已生成，但合并摘要为空、两个 `selected_for_phase2=0`，首次 Phase 2 完成断言在脚本 :344/:489 失败。job 的 worker/ownership/lease 已清空，错误与 retry 仍保留（`retry_remaining=2`、`retry_at=1796052627`），不是成功发布后的全清空状态。

决定性的原始失败链为：

1. 内部 consolidation QueryEngine 的 [loop_bootstrap.py:330](/Volumes/D/MiniCode/backend/agent/loop_bootstrap.py:330) 走真实 `load_config_layer_stack`。
2. [config_layers.py:394](/Volumes/D/MiniCode/backend/config_layers.py:394)／[config_layers.py:501](/Volumes/D/MiniCode/backend/config_layers.py:501) 尝试打开 `/private/etc/minicode/config.toml`，OwnedIO 在操作前拒绝；PermissionError 被 :507 包成 `ConfigLayerError`。
3. 原 pytest 日志记录 [query_engine.py:624](/Volumes/D/MiniCode/backend/agent/query_engine.py:624) 的 `Agent runtime failed outside provider recovery`；owned metrics／只读 swarm 中内部 run 18ms 后 `failed`、`terminal_reason=runtime_error`、`cleanup_pending=false`。
4. [consolidation_agent.py:146](/Volumes/D/MiniCode/backend/memory/consolidation_agent.py:146) 抛 `Memory consolidation agent did not complete (status=failed, reason=unknown)`；[generation.py:796](/Volumes/D/MiniCode/backend/memory/generation.py:796) 记录同一警告并用异常类名调用 [job_store.py:719](/Volumes/D/MiniCode/backend/memory/job_store.py:719) 的真实 `fail_phase2`，对应 SQL `last_error=MemoryConsolidationAgentError`。

[io-observation.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/io-observation.json) 有 764 个 Python audit events、8 个拒绝：5 个系统 timezone 路径（`/etc/timezone`、`/var/db/zoneinfo`、`/etc/sysconfig/clock`、`/etc/conf.d/clock`、`/usr/share/zoneinfo/Asia/Shanghai`），1 个默认系统 temp `mkdir`，managed plist 与 system TOML 各 1 个。managed plist 拒绝在原日志 :357 也被记录；只有 system TOML 有决定性完整异常栈，不替其他探测补猜调用栈。拒绝不是对这些文件内容的成功读取，也没有新增路径放行；它证明受控宿主准备隔离尚未闭合。**分类为审计 fixture 的宿主准备边界，不将模拟 PermissionError 或未执行后续链伪造成真实产品发布／遗忘缺陷。**

原 [OBSERVATION.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/OBSERVATION.json) 的 `steps=[]`，不补造成功字段。`ownedForgettingSettled=true` 在这里是 task 根本未创建的空成立，不是撤权／遗忘成功。两个 source 原始 transcript 与 [source-transcripts.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/source-transcripts.json) 均逐条等于冻结 fixture 输入；原聊天未清空。

最终收尾见 [postflight-02.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/postflight-02.json)：tests-02 的 63 个文件及 SHA、8 拒绝、SQL／wire／缺失后继产物清单完整保留。原 [receiver-lifecycle.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02/test_published_source_revoke_r0/wire/receiver-lifecycle.json) 为 server/writers closed、tasks settled、errors 空；目标 `lsof -nP -iTCP:51871 -sTCP:LISTEN` 无监听输出。进程结束后仅以 `mode=ro&immutable=1` 读 owned swarm／memory SQLite：runtime leases 0、内部 run terminal failed、runtime task 表空、memory job 与锁内观察一致；无 `.consolidation-*`／`.previous` 目录。真实 default runtime 已关闭、singleton 已还原。未读取／清理被拒绝的全局 temp/config 路径，不删除失败 fixture 原件。

## 已有范围去重

| 原证据 | 已完成与不能外推的范围 |
| --- | --- |
| [personal-instructions-clear-cold REPORT.md:3](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-personal-instructions-clear-cold-cfde4b8c/REPORT.md:3) | 固定 cfde4b8c，真实 personalization PUT 更新／清空／空白、同回合后继 Chat wire、第二后端公开 switch 冷恢复全部完成；不再笼统将个人 clear／同回合／cold 记成未验，也不重跑旧 Config 域。具体 wire 表与保存见 :13/:20，冷恢复见 :26/:28。 |
| [memory-phase2-revoke REPORT.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-memory-phase2-revoke-cfde4b8c/REPORT.md) | 首次 V2 发布前在途公开撤权已有真实 backend／HTTP 的拒绝发布与 claim 收尾；未覆盖已发布来源最终遗忘、cold、V1。此成功链不重新提缺陷。 |
| [memory-published-forget REPORT.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-memory-published-forget-c21029f6/REPORT.md) | 已发布→消费→公开 disabled→正常 cooldown→批准的自有时间夹具→第二次真实发布及最终磁盘无旧来源已完成；fresh C 因审计 state 端点不持锁的采集竞态未执行，非产品发布失败。旧域仍封存，不重开。 |
| [memory-read-isolation REPORT.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-memory-read-isolation-cfde4b8c/REPORT.md) | V2 正常生成／发布→同项目真实 search/read、独立项目隔离已有完整有限成功链；不覆盖撤权后／cold／V1。 |
| 当前 [test_memory_publication_chain_audit.py](/Volumes/D/MiniCode/backend/tests/test_memory_publication_chain_audit.py) | 10 项 V1/V2 publish／disabled／cancel／note_changed／commit_error 的现有测试；consolidator 是替身，未连后继真实 QueryEngine 请求及 cold。本批只读核对，不重复执行该已有矩阵。 |
| 当前 [test_memory_prompt_async_lock_chain.py](/Volumes/D/MiniCode/backend/tests/test_memory_prompt_async_lock_chain.py) | 有 build/start/system/prepare 等锁域、预算捕获、取消及新 builder snapshot 覆盖；wire 使用 MockTransport，非本批新 loopback 生产／撤权链。旧同步锁缺陷与修复不重开。 |


## 当前源码 producer → consumer（非本次全链通过）

实际生成入口 [generation.py:357](/Volumes/D/MiniCode/backend/memory/generation.py:357) 进行 prune／资格筛选／真实 Phase 1；[generation.py:721](/Volumes/D/MiniCode/backend/memory/generation.py:721) 取 Phase 2 claim、同步输入到临时编辑树；[consolidation_agent.py:70](/Volumes/D/MiniCode/backend/memory/consolidation_agent.py:70) 用实际 QueryEngine 和 read/write 工具运行内部 agent；[generation.py:1072](/Volumes/D/MiniCode/backend/memory/generation.py:1072) 在真实 reset lock 下检查 claim、当前来源资格、输入树，原子发布并完成 job。

撤权的现有公开 handler [conversation.py:3617](/Volumes/D/MiniCode/backend/ws/handlers/conversation.py:3617) 调 repository 更新 mode，随后 [conversation.py:3647](/Volumes/D/MiniCode/backend/ws/handlers/conversation.py:3647) 安排遗忘。[generation.py:266](/Volumes/D/MiniCode/backend/memory/generation.py:266) 的真实 forgetting task 遍历存在的版本域，[job_store.py:449](/Volumes/D/MiniCode/backend/memory/job_store.py:449) 删除 Stage 1 输出和 job、推进 catalog、排下次 Phase 2，不擅自清用户聊天或跳过六小时 cooldown。

后继请求使用 [context.py:1419](/Volumes/D/MiniCode/backend/agent/context.py:1419) 的异步真实 MemoryManager 读取、[file_memory.py:195](/Volumes/D/MiniCode/backend/memory/file_memory.py:195) 的同一真实 reset lock、[context.py:1711](/Volumes/D/MiniCode/backend/agent/context.py:1711) 的 `developer/memories.instructions` 投影。[memory_tools.py:24](/Volumes/D/MiniCode/backend/tools/memory_tools.py:24) 按当前 workspace 与捕获 version 再选 root，真正 search/read 经 LocalMemoryBackend，工具输出随后进入 adapter 的实际 HTTP 请求。snapshot 的持久历史和当前重新读入的记忆分开核对。


## 执行前有限矩阵与未到达边界

冻结设计仅有 V1、V2 两组“真实首次发布→warm→E 撤权、保留 T→正常 cooldown→owned 时间夹具→第二次发布→fresh 真实 search/read／旧路径 not-found→cold 落盘 snapshot 新 builder/session 真实 read／wire”。实际深度以上表为准，后半链与 V2 均未通过，未扩大矩阵补测。

实际第二次脚本 [test_published_memory_revoke_cold.py](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/test_published_memory_revoke_cold.py) 为 586 行、SHA256 `c1f46e63adb754dad62a1c74a4f3fa8de1a911626d8deb65d0d201f87e012621`，最后执行后保持。freeze-02 的 40 个直接导入／关键源码依赖全一致，不声称穷尽动态导入闭包；postflight 另列只读失败分类源码锚点，不算扩展测试矩阵。

- provider 是自有 loopback receiver，受控阶段返回确定 JSON／工具调用／摘要，实际工具本应负责写文件；不替换 producer、发布函数、MemoryTool、ContextBuilder 或 adapter，不验证云模型推理质量／任意模型自主遗忘。第二次实际只返回两份 Phase 1 extraction；WriteFileTool 与原子合并发布未到达。
- state/config／内存 keyring 复用根 pytest fixture，清已知 provider 环境入口、隔离 model store、workspace instructions 和 MemorySettings；第二次仍触发宿主路径探测且 guard 拒绝，配置隔离未闭合。个人指令域未测，旧成功证据不重跑。
- 根 conftest 不含 backend/tests 的默认 runtime 隔离；本组将真实 AgentRuntime 的 metrics/swarm/state roots 置于 owned 树、绑定真实 default singleton。公开 `runtime_process_start_identity=""` 跳过不需要的 `ps`，保留 PID、自然 lease 时钟与真实 claim/complete/release，禁用 lease heartbeat；不验进程出生身份／重启。第二次 V1 真实运行并关闭还原，V2 未执行。
- 设计用真实 repository mode mutation 与 `schedule_memory_forgetting(llm=None)`，后续生成由同 coordinator 驱动，不称公开 WS／App 自动调度；本次未到达这些动作。
- 第二次 V1 实际用 coordinator 支持的 `now` 输入为本机时间+7h，仅给 owned source 达到 idle gate，不是自然等满六小时。正常 cooldown 对照与仅在真实 reset lock 下将 owned Phase 2 `finished_at` 减 7h **均未执行**；不声称 SQL 唯一字段验证／第二次 claim/publish 通过，未改生产常量、系统时钟或 job 字段。
- 设计中的 cold 是撤权后 fresh JSON snapshot 落盘再由新 ContextBuilder／AgentSession 同进程恢复，不是 Application lifespan／新 OS backend，也不是含撤权前 E 的旧历史恢复。本次未到达 snapshot，不声称恢复历史相等断言通过；已实测的是 E/T 原聊天逐条保持。
- 这只是有限真实后端 producer/consumer 设计，不是完整 App、公开 WS、原生 GUI、端到端应用重启或 OS 冷启动验收。

## I/O、进程、预算与最终冻结

第二次用全新 tests-02／XML，不覆盖 tests-01。实际 63 个 fixture 文件、Phase 1 HTTP、锁内树／SQL、source transcript 与 finally 回执保留；warm/fresh/cold prompt/events/snapshot、撤权/cooldown/第二次发布文件不存在。8 拒绝说明完整隔离验收不达标，存在 finally 回执不等于所有 scope 断言通过。

真实 Phase 2 调用的 Git 只针对本组 owned staging 树：原 I/O 记录 12 个 Git subprocess，cwd 都在 `.78693e6792ba8fabd039.consolidation-_jyt4z7y`，global/system Git config 都是 owned 空文件。冻结脚本 `GIT_CONFIG_NOSYSTEM=1`／`GIT_TERMINAL_PROMPT=0`、单个 `_git` 20s timeout；未更改主仓库 Git、HOME/CODEX_HOME，未启动 App/backend 服务、Shell tool、node、ps、云 endpoint 或原生 GUI。只读收尾另用 node 标准库、sqlite3 和目标 lsof，不导入产品。

冻结每组 async 总预算 60s（finally 可超出运行预算），HTTP 上限 20／请求体 512KB／SSE 16KB、摘要 4KB／live tree 2MB。实际第二次仅 V1，suite 2.013s、2 个请求、树 39571 bytes 后失败停止；不是两组运行成功。先前 69／媒体／个人指令域未重跑。

Python guard 在 source fixtures 建立后生效，只允许 owned basetemp 写与明确源码／Python 依赖／系统库读。Python 3.12.14 `shutil._rmtree_safe_fd` 的真实 dirfd 用 macOS F_GETPATH（1024-byte buffer）解析；subprocess 匿名整数 FIFO FD 经 fstat 辨认后放行，普通文件 FD 仍验路径。不是 kernel/C-extension 或 Git 内部文件追踪证明；没有为本次拒绝新增放行，也不声称 guard 前所有 import／root fixture 都在此逐事件保证内。

首次树／SQL 在真实 reset lock 下观察，进程退出后再做不可变只读 SQLite 核对，未复用旧 state 端点采集。失败 Phase 2 的 retry/error 仍保留、success revision null；default runtime／adapter／receiver 已收尾，无临时发布树。warm/fresh/cold session 和 forgetting task 未创建，不补写它们的清理通过。保留两次 fixture 原件，不做仓库级／全局 temp 清理。

实际第二次命令（已退出；禁止再次执行）：

```sh
/Volumes/D/MiniCode/.venv/bin/python -B -m pytest -p no:cacheprovider -q -x \
  /Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/test_published_memory_revoke_cold.py \
  --basetemp=/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/tests-02 \
  --junitxml=/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/pytest-02.xml
```

执行前确认 tests-02／XML 不存在，`-B` 和禁用 cacheprovider 保持。最后阻点已作为最终缺口交付，不再扩大 fixture／路径允许、请求重试或业务改动。只读收尾第一次将 SSE `.body` 当 JSON 时得到 SyntaxError，随后按真实 SSE data 行读取；没有修改测试／raw body 或重跑进程，该收集说明保留在 postflight。

最后核对目录 `/Volumes/D/MiniCode`、分支 `codex/local-issues-20261129`、HEAD `2052225cd03d913b4a363ffac1448283a6ff68bb`、空暂存区；主审 ISSUES／verify 的两个修改保持。40 个依赖、两份 freeze、执行主脚本、第一次原件与18个文件指纹一致。最终报告／postflight／XML/log SHA 见新 [final-freeze-02.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/memory-instructions/final-freeze-02.json)，不覆盖执行前审批冻结。本子 agent 未暂存、提交、推送、建 PR 或 GitHub Issue，交主审统一聚合本地 Issue。

仍未验：当前源码下已发布 E 撤权后的 fresh 真实消费、cold snapshot 消费及 V1/V2 本次矩阵剩余部分。第二次 Phase 1 的有限成功不填补这些缺口；旧成功个人指令／memory 域按去重表保留，不因本次宿主准备失败重开。
