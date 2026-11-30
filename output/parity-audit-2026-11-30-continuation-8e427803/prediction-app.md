# 当前完整 App 预测链审计：准备/启动失败，完整功能场景未执行

日期：2026-11-30（Asia/Shanghai）。本轮仅记录逐次复读并明确批准的 `run-01`、`run-02`、最后一次 `run-03`；已停止，不执行 `run-04` 或继续扩大权限/宿主修订。

## 结论与覆盖边界

三次有限运行都未进入完整 App UI/功能场景；run-03 仅执行了部分 backend lifespan 初始化与其失败清理。不能宣称“多行预测 → Tab → Undo/Redo → compare-write → 磁盘”通过，也不能据此确认同 workspace 的 owner 晚结果是否越界。这是审计宿主准备/隔离边界阻点，不是新确认的产品 Bug。

| 场景 | 本轮结果 |
| --- | --- |
| 完整生产 App + Monaco 启动 | 未就绪；run-02 导入失败，run-03 部分 backend lifespan 初始化失败，Chromium 始终未启动 |
| 多行样本的缩进、行尾空格、空行保留 | 未执行 |
| 实际键盘 Tab、Undo、Redo | 未执行 |
| 唯一真实 compare-write 与最终磁盘字节 | 未执行；compare-write 请求数为 0 |
| 主/侧未发草稿、其它 dirty buffer 保护 | 未建立这些浏览器 fixture，未执行功能验收 |
| 同 root 从 owner A pending 切到 B 后的迟发结果 | 未创建真实会话 owner，未执行 |
| 原生 Codex/Cursor/Electron、OS 原生键盘、原生像素对照 | 不在本轮边界内，未执行 |
| 真实云模型/凭据/外网 | 禁止且未执行；自有 loopback provider 也没有模型请求 |

既有分层测试与历史完整 App 单行样本仍是各自独立证据，不拼接为本轮完整多行链通过。此前的分层结果见 [prediction.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction.md)。

## 已核基线与运行方式

- 目录 `/Volumes/D/MiniCode`，分支 `codex/local-issues-20261129`，三次 HEAD 均为 `2052225cd03d913b4a363ffac1448283a6ff68bb`。
- 固定生产源 `8e427803e6d45451e82cba0a01a826f83c85717f`；preflight 独立核对 backend/frontend/desktop/pyproject 的 HEAD、index、worktree 对此基线零差异。主 agent 的 `ISSUES.md`、`verify-audit.mjs` 未暂存修改保持原样，子 agent 未碰 Git/index。
- 导出范围为固定 Git tree 中的 4,120 个 regular files，导出前拒绝 symlink/gitlink/不安全路径。每次使用新的独占 run、workspace、state、profile；旧 run 不复用。
- 约束保持总预算 120 秒（操作最多 90 秒、清理预留 30 秒），provider POST≤8、inline API≤8、compare-write≤1；不调用 store/model/save setter，不伪造会话或恢复回包。
- 运行前冻结清单见 [PLAN.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/PLAN.md)。其执行后状态以本报告及各 run 的 `RUN-END.json` 为准。

## run-01：归档 stdout 预算不足

时间：2026-11-30 20:35:40.183–20:35:40.932，RUN-END 用时 749ms，外层命令退出码 1。

`execFileSync(git archive)` 的 128 MiB stdout 上限触发 `spawnSync git ENOBUFS`，位于旧版宿主 `run.mjs:460`。独立只读 Git tree 元数据合计正文 225,342,687 字节（约 214.9 MiB），已超过该上限。未缩减源码来绕过预算。

失败发生在创建 provider/front/后端/Chromium 之前；没有分配三个端口，也没有生成 `source.tar`。`states`、`provider`、`http`、`outboundWire` 均为空。`backendExited:true` 在这里仅代表“没有后端 handle”，`portCleanup:[]` 仅代表“没有分配端口”，不能表述为启动后正常退出/三端口测量通过。

外层归档子进程因 ENOBUFS 被同步调用以 SIGTERM 结束；launcher 9163、archive 9273、checker 9274 的定向只读 `pid_exists` 复核均为 false。捕获的 1 个身份是审计 checker，独立 verify 无同身份运行中进程。原样保留 [RESULTS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-01/runtime/RESULTS.json)、[RUN-END.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-01/runtime/RUN-END.json) 和 [process-identities.jsonl](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-01/runtime/process-identities.jsonl)。

主 agent 另行复读后，仅批准归档改为 `git archive --output=<新run/source.tar>` 直接写自有文件，stat 上限 300 MiB，流式 SHA256；没有巨大 tar Buffer，也没有改变固定导出范围或其它 gate/断言。

## run-02：Python 隔离边界阻断真实导入

时间：2026-11-30 20:53:45.567–20:53:47.509，RUN-END 用时 1,943ms，外层命令退出码 1。

归档准备成功：228,638,720 字节（约 218.0 MiB），低于 300 MiB；SHA256 `8b159dcf3fa2c010222e1277aa094290b248ea0798dc55e8cd074beabd28c14c`。生产 UI build index SHA256 `fa9a01504ce7be8aa9f4c2bca3c0bc03995dab5ec65aabf4f7be8e4e618bdbfd`，入口 `./assets/main-JW9HMVYh.js` SHA256 `70730ff715abe2a2893b26a18bb8bd3923c12e14a56ff1ba3976bf9f8e7977a7`；这些仅是准备证据，不是 UI 已启动证据。详见 [PREPARED.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-02/runtime/PREPARED.json)。

真实 Python 进程 14511 已 spawn，但未完成 `backend.main:app` 导入、未绑定 backend listener、未进入 App lifespan/WS。审计 gate 共记录 9 条 `read-outside-owned-runtime`：

- 2 条：`PYTHONPATH` 中共享的 `prediction-app/isolation` 不在 gate 的 `BASE=run-02` 内，目录扫描被拒绝。
- 1 条：实际调用链 `backend.main → backend.api.static_files → backend.media_types → MimeTypes → Python mimetypes.init/read` 读取 `/private/etc/apache2/mime.types`，该系统 MIME 表未在精确只读例外内，触发致命 PermissionError。
- 6 条：异常回溯尝试读取同一共享 `isolation/sitecustomize.py` 的源码，也被当前 fence 拒绝。

100ms 完整日志行监测捕获首条 denied 后停止后续动作。没有放宽 fence、没有改产品 MIME 逻辑或伪造 ready 回复；拒绝的操作未读取这些目标正文。事实调用链保留在 [backend.log](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-02/runtime/backend.log)，完整 gate 事件见 [python-audit.jsonl](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-02/runtime/python-audit.jsonl)。

### 实际请求与磁盘

- provider 模型请求 0；inline-completion 0；compare-write 0；WS 帧 0；浏览器状态/截图/trace 0。
- 仅记录 1 条 runner 发起的 `/api/runtime/shutdown`，`fetch failed`，没有响应/accepted。readyz 的直接连接探测未逐条记录，不能以 HTTP 行数声称全部网络尝试只有一次。
- fixture `accept.txt` 仍是初始 52 字节，SHA256 `5056a291823e07dda54fa3d9b2c72bce04d3d088d01e3b2814f4100e482ee97e`；`other.txt` 仍是初始 16 字节，SHA256 `0c513fca17df56cef47cd79721b34d62e77fd8ba4d1493fc8beca1408528b026`。没有接受预测或产品正文写入；这不替代真实保存验收。
- 未启动 Chromium 或原生应用、未打开用户 browser profile、未写入用户项目文件、未操作原生应用中的未发草稿。测试中的主/侧未发草稿及其它 dirty buffer 尚未通过 UI 建立，不能宣称其保护逻辑已验收。

### 资源清理

后台确切 spawn handle 已退出：`backendExited:true`、`backendExitCode:1`、`backendSignalCode:null`。这是导入失败退出，不是正常 runtime shutdown/lifespan 完成；`RUN-END` 如实保留 shutdown request 与 backend final-status 的 cleanup error。未执行本轮 backend TERM/KILL 兜底。

captured identities 为 3（后台 14511 + 两个 checker 14512/14513），`sameIdentityStillRunning:[]`；独立运行 verify 仍为空。launcher 14373 与上述三个 PID 的定向只读复核均不存在。

| 自有端口 | 用途与实际阶段 | 结束及独立复核 |
| --- | --- | --- |
| 50026 | loopback provider，已监听但没有模型请求 | closed=true，ECONNREFUSED |
| 50027 | 为 backend 预留；导入失败，未绑定 listener | closed=true，ECONNREFUSED |
| 50028 | 同源 frontend/API proxy，已监听但没有浏览器请求 | closed=true，ECONNREFUSED |

详见 [RESULTS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-02/runtime/RESULTS.json)、[RUN-END.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-02/runtime/RUN-END.json) 与 [process-identities.jsonl](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-02/runtime/process-identities.jsonl)。

## run-03：最后一次，Managed Preferences 读取被阻断

时间：2026-11-30 21:32:49.366–21:32:52.893，RUN-END 用时 3,527ms，外层命令退出码 1。

最后获批的最小宿主修订成功落实：shim 原始字节复制到 `run-03/isolation/sitecustomize.py`，源/副本 SHA256 均为 `e1b4e2e03cb6455a3fc3044283efbbe3b9c83874368f5e9cb415e26d0925bb38`，PYTHONPATH 使用该 owned isolation 与固定 source；未开放共享审计目录读根。SPECIAL_READS 仅补上一轮实际被拒绝的 `/private/etc/apache2/mime.types` 单个规范系统路径，没有开放目录或个人 MIME 配置。前一轮的共享 shim/MIME denied 未再出现。

归档仍为 228,638,720 字节、同一 SHA256 `8b159dcf3fa2c010222e1277aa094290b248ea0798dc55e8cd074beabd28c14c`；preflight 与生产 build 哈希与 run-02 相同。副本路径/哈希、归档及生产 build 元数据见 [PREPARED.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-03/runtime/PREPARED.json)。

实际 backend 23228 完成模块导入，日志出现 `Started server process`、`Waiting for application startup`；随后真实调用链 `main.lifespan → bootstrap.startup → application_network.load_config → config.load_config → config layer stack` 加载 managed policy 时，尝试读取 `/Library/Managed Preferences/root/com.minicode.plist`。门禁记录唯一一条 `read-outside-owned-runtime`，目标正文没有读取；配置层抛出 `ConfigRequirementsError: Failed to load managed policy`，Uvicorn 以 startup-failure 退出码 3 结束。该系统 Managed Preferences 不是本 run 的 fixture，未放行、未读取，也未改产品配置加载器以绕过它。

本轮只读实际日志与自有归档源码归因；没有重试、没有新 broad read root、没有继续 `run-04`。完整门禁记录见 [python-audit.jsonl](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-03/runtime/python-audit.jsonl)，调用链与失败清理见 [backend.log](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-03/runtime/backend.log)。

### 实际覆盖与资源清理

- backend lifespan **部分初始化/失败清理已执行**；尚未达到 ready、未绑定 backend listener，Chromium 未启动，完整 App/Monaco 功能场景仍全部未执行。
- provider 模型请求、inline-completion、compare-write、WS、浏览器状态/截图/trace 均为 0。记录 1 条 runner shutdown 发起，`fetch failed`、无 accepted；直接 readyz 探测未逐条记录，不据此声称所有网络连接尝试只有一次。
- fixture `accept.txt` 仍为初始 52 字节、SHA256 `5056a291823e07dda54fa3d9b2c72bce04d3d088d01e3b2814f4100e482ee97e`；`other.txt` 仍为初始 16 字节、SHA256 `0c513fca17df56cef47cd79721b34d62e77fd8ba4d1493fc8beca1408528b026`。Python audit 的启动期能力探测/锁写入均在自有 temp/workspace 内；workspace 已无 probe-source/probe-link 残留，不是预测接受/compare-write 正文写入。
- 确切 backend handle 已退出：`backendExitCode:3`、`backendSignalCode:null`。finally 日志记录 LSP/preview 停止及 Backend shutdown complete；这只证明失败清理被调用，不证明正常启动或成功 runtime shutdown。RUN-END 保留非正常 backend 状态与 shutdown request 的 cleanup error；没有 backend TERM/KILL 兜底。
- 捕获身份 3：后台 23228、checker 23229/23233，`sameIdentityStillRunning:[]`；独立 verify 仍为空。launcher 23089 与三个捕获 PID 的定向只读复核均不存在。

| 自有端口 | 用途与实际阶段 | 结束及独立复核 |
| --- | --- | --- |
| 53684 | loopback provider，已监听但没有模型请求 | closed=true，ECONNREFUSED |
| 53685 | 为 backend 预留；startup 失败，未绑定 listener | closed=true，ECONNREFUSED |
| 53686 | 同源 frontend/API proxy，已监听但没有浏览器请求 | closed=true，ECONNREFUSED |

最终事实见 [RESULTS.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-03/runtime/RESULTS.json)、[RUN-END.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-03/runtime/RUN-END.json) 与 [process-identities.jsonl](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction-app/run-03/runtime/process-identities.jsonl)。

## 完成/失败/剩余内容

完成：三次获批运行的 preflight、失败归因与原件保留；run-02/run-03 完整归档准备，run-03 owned shim 原样副本核对；拒绝动作停止、确切进程退出与各已分配端口关闭核对。

失败：审计宿主尚不能启动当前完整 App；最后一次停在真实配置链尝试访问系统 Managed Preferences，已按约定拒绝并停止，不再扩张本功能域的访问权限或宿主修订。

未执行：完整多行保存链、草稿/非目标 dirty buffer 保护、同 root owner pending 晚结果观察；原生应用/OS 输入/像素对照与真实云模型也未执行。上述完整链缺口保留，不能以既有分层或历史样本代替；本轮已终止，不自动重试。

## 冻结脚本与关键证据 SHA256

| 文件 | SHA256 |
| --- | --- |
| run-01 使用的 run.mjs（改归档前） | `81252d9fb1abf536a3d122ccc899ffba0a1ed270847cd27bb2c2b8a153b19d0d` |
| run-02 使用的冻结 run.mjs | `108aef0f3da99a117d35f4af94545cc06e73b49d368a3c15bd0707422dd1790b` |
| run-02 使用的冻结 PLAN.md | `d001e7a576d637b39a5a2313575703c6f182bbc1add10dee18e33c806b2c2885` |
| run-01/run-02 使用的 isolation/sitecustomize.py | `4f037556b61d3946031013198b29f7af22f285149ddfd0cff0b1374f355d3379` |
| run-03 / 当前冻结 run.mjs | `9f464de6e758c7ee0911b2e79e641b3128b893ca628a3924b8b0c15cecec1262` |
| run-03 / 当前冻结 PLAN.md | `15b14b9e52c91383b1e3b63f2d81e37acd0c7bed338ad535faef3311aedc7066` |
| run-03 源/owned 副本 isolation/sitecustomize.py | `e1b4e2e03cb6455a3fc3044283efbbe3b9c83874368f5e9cb415e26d0925bb38` |
| processes.py | `d18e19dd749e30792910ebcb309588b567bcadf2e9919dab533de3ed3b512f80` |
| run-01 RESULTS.json | `99345c41e0a14ce7b77c2bfd0a2e23c4f4ac81b65b3237ec8b732df408282928` |
| run-01 RUN-END.json | `04904deaebb4c91e2ca0485be8a2afc0bcd4fe14a4e200f00f262adc7a55338a` |
| run-02 PREPARED.json | `049d8cd0bace84d47376fd3142f0ce6bb533f590e6b5bd8d1e7baefbafc7d1ed` |
| run-02 RESULTS.json | `f376eb9673635fb8520b633010c18dcd8cf511bdd401073291f720d68ec8c888` |
| run-02 RUN-END.json | `2df7e384bc049eca1e7befeeda9dfb46af3b7f429d789dc4b88e1ab619268013` |
| run-02 python-audit.jsonl | `76066d931bfd9e219661c26803ed4f9cad9f5e2633e701c05ed1655cfdb07deb` |
| run-02 backend.log | `e4c51fdd8e8e5d23ade1e05bd69a30d22a530c651275a6e7d7562a6e650a5d8f` |
| run-03 PREPARED.json | `bdd03af171b6cbe9e576bedfcee37a1740342740ea24e394d6516a7817260c73` |
| run-03 RESULTS.json | `8b210fbc33906d083a9a441c7ece83d4ddebf809acd7cb37a37f9b90e5d92bbd` |
| run-03 RUN-END.json | `8f608afd9ff79b669f0169456d2926eb582042842a5ce02e48d719374ad3425c` |
| run-03 python-audit.jsonl | `32e12e99f286cfb65ed12d764707783019504b40487d42afaceebb84e5028a24` |
| run-03 backend.log | `5bac117470d5fe350a7e0e05c92a23db0a104ceb68584c9f129f83a3119e0515` |

## 最后一轮宿主修订与最终停止

主 agent 完整复读后明确批准一次 run-03；该版只加 owned shim 原样副本及单个规范系统 MIME 表只读例外。实际遇到新的 managed-policy 阻点后立即停止，不放行系统 Managed Preferences、不执行 run-04、不继续扩大读根或修订。本轮脚本、所有旧 run 与证据保持冻结；功能缺口如上保留。
