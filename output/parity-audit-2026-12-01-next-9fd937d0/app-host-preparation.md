# 完整 App 宿主配置准备：配置预检未齐套，停在阶段交接

2026-12-01，Asia/Shanghai。目录 /Volumes/D/MiniCode；分支 codex/local-issues-20261129；初始开工及本次交接前只读核对 HEAD 9fd937d091a3964339e205c9874a9d91819e55a7，业务仍固定 8e427803e6d45451e82cba0a01a826f83c85717f。已读根 AGENTS.md，工作树／暂存区干净。11 个源码文件的初始逐字基线核对、指纹和行号见 [SOURCE-EVIDENCE.json](./app-host-preparation/SOURCE-EVIDENCE.json)。该 JSON 保留为初始叶层准备快照，其中“未创建 runner”和本报告旧 SHA 不代表下述阶段交接现状；本批不改该 JSON。后续 output-only 提交若推进 HEAD，下一批必须重新核 HEAD／工作树／暂存区，不能直接沿用 runner 中的旧 HEAD 常量。

结论：当前未修改的 macOS 完整 App **没有找到足以隔离平台策略输入的受支持 owned 入口**。文件目录覆盖不阻止先行的系统 Managed Preferences 读取。真实 helper 有 remote/result 参数，但生产 App 不转发它们。本轮仅提供准备证据和未安装的叶层候选；不是新产品缺陷，也不是 App／预测／保存通过。

两次暂停前的调查继续使用，没有重新启动任何运行。此前 exec 都已完成，无待续 session handle；恢复时限定旧 App 审计路径和本新 scope 的进程匹配为空。没有创建 attempt、端口、服务、模型或浏览器。旧三个 run 不重开、不运行 run-04；旧报告和脚本只读保留，当前指纹按本次 9fd937d0 开工读取记录。

## 当前阶段交接：只有未齐候选，没有执行包

主 agent 本批只批准更新此报告，完整配置预检继续停在准备阶段，**没有执行授权**。已静态确认下文真实生产调用链和空字典平台策略 fixture；没有调用产品配置验证其结果。

已落盘的六份准备稿均在 /Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/，本次只读核对文件清单、全文／关键行、行数与字节指纹，未修改其字节：

| 候选文件 | 行数 | 当前状态 |
| --- | ---: | --- |
| [SOURCE-MANIFEST.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/SOURCE-MANIFEST.json) | 393 | 固定业务源码／数据的复制清单准备稿，不代表已归档或导入 |
| [RUNTIME-MANIFEST.json](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/RUNTIME-MANIFEST.json) | 350 | 精确运行时／依赖指纹准备稿，不是 OS 沙箱证明 |
| [entry.sh](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/entry.sh) | 30 | 环境入口草稿，未执行；授权措辞待统一 |
| [copier.mjs](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/copier.mjs) | 300 | 源码／运行时复制草稿，未导入或执行，Git archive 安全参数仍待统一 |
| [runner.mjs](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/runner.mjs) | 195 | 不可执行准备稿，主审要求的收尾修订尚未完成 |
| [io_fence.py](/Volumes/D/MiniCode/output/parity-audit-2026-12-01-next-9fd937d0/app-host-preparation/config-preflight/io_fence.py) | 377 | Python 层 gate 草稿，未导入、安装或执行，完整静态验收未完成 |

bootstrap.py、probe.py、PLAN.md、STATIC-CHECKS.json、FREEZE.json **均未创建**。未进行这六份新候选的成套 AST／shell／node 静态验收，没有冻结摘要，也没有可执行或已通过的配置预检包；不得调用默认／review-only 分支试跑。已有 manifest 或 CLI flag 本身不产生执行授权。

主审已指出但当前 runner **仍未修订**的事项：:53–56 的 watchdog 仍使用 SIGKILL 并直接 process.exit(124)，命令超时／输出超限／finally 也仍有 SIGKILL，可能跳过可审计收尾；记录 pid 不等于独立身份复核。未来须删除全部 SIGKILL 和 watchdog 直接退出，在上述每个收尾入口先核直接 spawned 子进程的精确身份，再只对该进程 TERM；TERM 后短 bounded close 与残留复核，不 broad kill。首失败须保留原始日志，并落 runner failure／cleanup 证据；异步输出监测须在关闭 FD 前可等待收束；index_unchanged 不能用 :181 的 !failure 推导，须独立记录 boolean 或 unknown。统一 30 秒 active 预算，短 cleanup 预算另列；不新 attempt、不重试。身份检查的方法／次数／时限尚未形成方案，不把这些要求写成已实现。

entry／runner 的 human reviewer 措辞也尚未改：下一批应统一为**主 agent 独立全文复读及明确执行授权**，不额外要求用户人工读脚本，CLI flags 仍不产生授权。主审重派后先补齐并全文复读成套文件，再决定是否授权；本批不继续编写候选。

现场目录只有上述候选目录、初始源码证据、adapter 与 78 字节 plist，**没有 attempt**。没有归档／复制源码、导入或安装候选／产品模块、运行配置预检，App／main／server／网络／模型／浏览器均未执行。当前只是准备交接，不是完整 App／原生平台策略验收，也不登记准备阻点为产品 Bug。

## 真实生产调用链与入口缺口

[main.lifespan:195](/Volumes/D/MiniCode/backend/main.py:195) → [AppBootstrap.startup:105](/Volumes/D/MiniCode/backend/bootstrap/app.py:105) → [ApplicationNetworkController.load_config:211](/Volumes/D/MiniCode/backend/application_network.py:211) → [config.load_config:871](/Volumes/D/MiniCode/backend/config.py:871) → [load_config_layer_stack:2309](/Volumes/D/MiniCode/backend/config_helpers.py:2309) → [load_minicode_managed_settings:71](/Volumes/D/MiniCode/backend/managed_settings.py:71) → [平台读取:249](/Volumes/D/MiniCode/backend/managed_settings.py:249) → [真实 plist parser:350](/Volumes/D/MiniCode/backend/managed_settings.py:350)。

- startup 的 controller 只调用 loader()，生产 load_config 仅把 cwd 传给 layer-stack，没有转发 managed_settings_result 或 remote_managed_settings。
- layer-stack 虽明确接受这两个真实参数，但正常 App 调用二者都是 None。全仓生产引用核对未见可从 CLI、环境或主 App 路由提供该 payload 的 consumer；实参使用在叶层测试。不能创造环境名、将函数参数假称生产启动选项，或通过闭包偷偷填值。
- managed loader 的 :84 remote_settings is not None 才会在平台读取前返回；当前生产路径没有该值。:106 **先**调用 _load_admin_platform_settings，:118 **后**才使用 managed_settings_dir。目录内放 managed-settings.json，或把目录设成空目录，均不能阻止前一步。
- macOS 平台读取以 os.getlogin()／现有 USER、LOGNAME 取得用户名，先尝试 /Library/Managed Preferences/<username>/com.minicode.plist，再尝试系统公用 plist。用户名回退也不能消除公用路径；本轮不调用该读取、不探测内容、不伪造用户名或 sys.platform。
- parser 若遇 PermissionError 等 OSError，返回 present=True 且带 validation_errors；不能当“不存在”吞掉。上层选中该来源，再由 [ConfigLayerStack:182](/Volumes/D/MiniCode/backend/config_layers.py:182) 抛 Failed to load managed policy。这解释已有阻点，不等于产品配置缺陷。

## 已有受支持 owned 覆盖的精确范围

| 真实入口 | 可控制的输入 | 不能证明的范围 |
| --- | --- | --- |
| [MINICODE_STATE_ROOT:50](/Volumes/D/MiniCode/backend/config_helpers.py:50) | settings.json、data 与持久 active_workspace 所在根 | 不控制系统／平台策略 |
| [MINICODE_SYSTEM_CONFIG_FILE:355](/Volumes/D/MiniCode/backend/config_layers.py:355) | 系统 config.toml 的实际读取路径 | 不控制 Managed Preferences |
| [MINICODE_REQUIREMENTS_FILE:321](/Volumes/D/MiniCode/backend/config_requirements.py:321) | requirements TOML 的实际读取路径 | 不控制先行平台策略 |
| [MINICODE_MANAGED_SETTINGS_DIR:2332](/Volumes/D/MiniCode/backend/config_helpers.py:2332) | 选中“文件策略来源”之后的目录 | 平台来源先行，不能当完整隔离开关 |
| layer-stack 的真实 remote/result 参数 | 直接调用 helper 时的指定来源 | 不在当前完整 App load_config 接口上 |

[config:170](/Volumes/D/MiniCode/backend/config.py:170) 还会自动检查源码根及 backend 的 .env。未来必须使用新域内固定源码副本并显式确认这两文件不存在，不读取共享仓库的 .env。项目发现采用非 project 配置的 project_root_markers；首轮 owned settings.json 使用 {"project_root_markers": []}，依据 [:535](/Volumes/D/MiniCode/backend/config_layers.py:535)／[:581](/Volumes/D/MiniCode/backend/config_layers.py:581) 将第二次显式 owned cwd 的发现边界停在自身，不向共享仓库祖先找 .minicode。配置阶段用 resolve_credentials=False，不借个人凭据。

以上不等于“所有 App 宿主依赖已隔离”。[startup:113](/Volumes/D/MiniCode/backend/bootstrap/app.py:113) 在配置前已安排真实 sandbox capability probe 和 TLS warmup；[TLS:390](/Volumes/D/MiniCode/backend/application_network.py:390) 使用 certifi 的只读依赖 CA。后继 memory／skills／MCP／官方账号 warmup 等尚未在此新域执行。完整 App 启动需要另行逐项复读和预算，不能仅加叶层夹具就声称会到 ready。

## 单独的最小叶层候选（未安装／未执行）

完整源码：[owned_platform_policy.py](./app-host-preparation/owned_platform_policy.py)。唯一 policy 输入：[platform-policy.plist](./app-host-preparation/platform-policy.plist)，明确为合法 XML 的空 dict，不含外部 DTD、不读取用户策略。

候选只在未来新 attempt 的 **owned 未修改源码副本**内替换一个运行时 binding：backend.managed_settings._load_admin_platform_settings。它不改生产文件，也不改变 load_config、layer-stack、网络 controller、plists 的 parser／validator。实际调用转向现有 _load_plist_settings(owned_policy_file)，返回的 source_location 如实指向 owned 文件，不冒称系统路径。模块导入不导入 MiniCode、不自动安装；安装须在已独立全文复读且不扩读根的 I/O fence 建立后获得单独授权，本候选首轮根本不导入 main。

安装检查独占 attempt 路径、无 symlink 的 owned 文件、业务 managed_settings.py 固定 SHA、独立锁定的 adapter 副本 SHA，以及 fixture 原始字节 SHA。保留并可恢复的原 binding 只能在当前 binding 仍是本夹具时恢复，不覆盖其他运行时改动。每次实际 parser 调用记 path／SHA／source_kind／source_location／present／configured／错误；超过两次来源调用、字节漂移、parser 错误或语义不符即停止，不能生成空成功回执。指纹校验另有真实 owned 文件读取，不混入“parser 两次”的计数。

这仍是**显式平台策略来源叶层 fixture，不是受支持的完整 App owned 启动参数**；不验证真实 os.getlogin、系统 MDM 路径、个人策略内容、平台 precedence 的真实 I/O，也不认证原生 macOS/Electron。现有文件／网络／进程 fence 必须保持，代码本身不是通用隔离沙箱；元数据检查与真实 parser 之间的竞争仍由每次 I/O gate 拒绝外部路径，不能据此放宽系统／个人读根。

本候选不包含或安装 I/O fence、源码复制器或 probe runner。旧 fence／既有 MIME 例外只可作只读溯源文本，不自动继承为新域的系统读取授权；未来完整复制／加载点及 gate 源码仍须另交主 agent 复读，未具备这些材料前不能启动配置预检。

### present-empty 的产品语义

真实 _load_plist_settings 对空 dict 产生 settings={}、source_kind="plist"、present=True、configured=False，无 validation_errors。这是“明确存在但为空”，不是不存在。managed loader 的 present 分支立即选中平台来源，因此不会继续读取文件策略来源；layer-stack 的 configured 分支不加入非空 policy layer。此语义与 [真实 remote 空来源测试:11](/Volumes/D/MiniCode/backend/tests/test_policy_source_boundary_chain.py:11) 的“不回落”合同相容，但来源仍是 owned plist，不伪装 remote。

没有证据说明用户系统策略为空；夹具只是本审计声明的输入。不能将其无策略输出外推为真实系统状态，也不能将未知 PermissionError 改写为 FileNotFoundError。

## 未来首轮配置预检预算（仍需单独授权）

仅建议先检验 owned 输入能否通过**配置层**，还不是完整 App 补验；当前只有上列未齐 runner 等草稿，没有可执行包。未来主 agent 先补齐并独立全文复读 adapter、fixture、复制／加载点、runner 与不扩张读根的新 I/O fence，另行明确授权才可创建一次新 attempt。旧 MIME／CA／zoneinfo 例外不自动继承。

1. 最多 1 个全新 attempt、1 个 owned Python 进程，active 工作最多 30 秒；短 cleanup 预算须另列、当前尚未定稿。不重用旧 source/profile、失败域或 run 编号，首失败不另建 attempt 或重试。
2. 新副本固定业务 8e427803；adapter／fixture 原字节复制到本 attempt 的 isolation／config-inputs，下游源码不作任何文件 diff。设置三个已确认配置路径到 owned 输入；managed 文件路径也保持 owned，但不把它当平台隔离证明。环境去掉继承的配置／provider／凭据／proxy 材料；不重设 HOME 或 CODEX_HOME。
3. 先建立完整拒绝外部输入的 audit fence，再从 owned source 导入 managed_settings、按外部锁定 SHA 显式安装候选。最多两次真实 load_config：cwd=None 和精确 owned workspace，均 resolve_credentials=False；最多两次平台来源调用／真实 plist parser 读取。另有 fixture 指纹读取最多 5 次（安装 1 次、每场前后各 1 次），合计 policy 文件 open/read 最多 7 次；源码指纹读取最多 3 次、adapter 指纹读取 1 次。owned settings 为上述 root markers 配置；system/requirements TOML 为 owned 空表。这里只验证真实层投影／来源／错误，不能只 spy 返回值。
4. App/main/lifespan、模型、server、浏览器、WS、HTTP、外网和后继 subprocess 预算均为 **0**；没有端口分配。若普通配置 import 也触发未声明依赖，保留准备失败即停，不能临时补白名单。
5. 收集 config 层来源、实际 fixture 事件、错误和子进程退出状态；无效／缺失 fixture 的 gate 不能伪造通过。首个新阻点、异常或预算超限后不重试、不改断言、不扩大读根。配置预检通过也只能写“配置层有限通过”，完整多行预测、owner/draft 保护与真实保存仍未执行。

如主 agent 不接受显式平台来源 fixture，则在当前 macOS／现有业务基线与权限约束下保留该验收缺口；不能循环运行去寻找可绕开的配置路径。后续若要真实 owned 平台来源支持或另一个独立宿主，属于新的实施／环境选择，须明确授权，不在本批修改。

## 本轮交付与禁止范围

初始叶层交付为此报告、源码指纹 JSON、adapter 模块和唯一空策略文本；随后仅落盘上列六份未齐准备稿。本批按主审指令**只更新此报告**，保留六份候选及其他旧材料原字节；没有补写 bootstrap／probe／PLAN 或冻结包，没有安装候选、调用产品配置、启动 App／服务／模型／浏览器，也没有创建新 run／attempt；未改业务、旧报告/raw、ISSUES、验证器、README、Git 或暂存区。初始 adapter 的 AST 语法和 stdlib plist 解析结果仅由保留的 SOURCE-EVIDENCE.json 记录，不外推为六份新草稿通过，也不算产品测试。无效准备不登记产品 Bug。

下一批由主 agent 重新分派准备；齐套、静态验收及主 agent 独立全文复读后，再决定是否明确授权上述一次配置预检。本报告本身不授予执行权限。
