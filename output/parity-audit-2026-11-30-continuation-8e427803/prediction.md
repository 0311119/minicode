# 当前预测、保存与恢复链路续审

固定基线为 `/Volumes/D/MiniCode`，`codex/local-issues-20261129`，HEAD `8e427803e6d45451e82cba0a01a826f83c85717f`；日期为 2026-11-30（Asia/Shanghai）。开工及补充测试前，工作树与暂存区均干净。

结论：本域完成 142 个仓库前端测试、6 个新增离线审计测试及 4 个后端测试；没有新增已证实业务缺陷。142 个前端通过项之外的 110 个用例是命名过滤后未执行，不是通过或失败。以下均为有明确替身边界的分层证据，不将它们拼接成一次完整应用的多行预测→保存实机验收。

本域只新增本报告及 `prediction/` 下的离线审计配置、测试与运行记录，未改业务代码、已有测试、配置、README、Issue 清单或 Git/index；未启动原生 Codex/Cursor，未使用云模型。主任务负责构建和共享 Issue 文档，本文不重复其验收或修改其文件。

## 真实调用链与检查位置

- [editorInlineCompletion.ts](/Volumes/D/MiniCode/frontend/src.v2/panels/editorInlineCompletion.ts:102)：`generateEditorCode` 使用当前 workspace owner 和 AI 配置构造请求，检查响应的 `error`、`text` 与 usage，保持预测正文字符串；`:140` 显式重试先停止 Monaco 原生缓存再触发；`:168` Tab action 通过原生 `inlineSuggest.commit` 接受，不直接改模型正文。
- 同文件 `:184` 为实际 provider；`:211` 订阅工作区和 AI 开关变化；`:221` 检查 abort、token、model dispose、版本和非空选区后丢弃晚结果；`:225` 在特定行首且带尾换行的预测前保留已有 EOL，以匹配原生 reshape/ghost 规则。测试验证的是既有源码，不在审计脚本重新实现该算法。
- [EditorPanel.tsx](/Volumes/D/MiniCode/frontend/src.v2/panels/EditorPanel.tsx:1518)：模型释放、编辑器释放、非空选区和切模型时取消旧预测；`:1926` Monaco wrapper 的 key 为归一化工作区；`:1950` 是原生编辑器 Escape 的 pending 取消入口。`:2062` 预测状态按钮先结束状态弹层，再回焦并触发实际 action。
- [EditorPanel.tsx](/Volumes/D/MiniCode/frontend/src.v2/panels/EditorPanel.tsx:1074)：`saveTab` 捕获正文、baseline/hash 和 epoch；`:1100` 调用 compare-write；成功回填前校验 buffer ID、original、hash、epoch 和 session/conversation/environment owner，避免将晚回包错误确认为当前正文。格式化保存与 guarded save 为同一真实入口，不用裸写替代。
- [LiveMarkdownEditor.tsx](/Volumes/D/MiniCode/frontend/src.v2/panels/LiveMarkdownEditor.tsx:446)：实际 Markdown 编辑面是 CodeMirror，保留文档、选区、读取位置和原生 history；`:491` 的 undo/redo 映射到 CodeMirror 命令。预测按钮不针对这个实时 Markdown 编辑面开放，不将其当作第二个 Monaco 预测入口。
- [editor_ai.py](/Volumes/D/MiniCode/backend/workspace/editor_ai.py:42)：accepted executor 的 application config 和文件 identity 进入 side-query；`:85` 保留 whitespace，`:86` 设置单次 30 秒超时且不重试；`:104` 返回可读错误；`:110` 关闭 adapter；`:115` 返回 StreamingResponse。最后两项的源码存在不等于本批已完成真实超时/断线验收。

## 已执行验证与替身边界

| 运行 | 结果 | 能证明的范围与不能外推的边界 |
| --- | --- | --- |
| 仓库前端相关测试，5 个文件 | 142 通过；110 命名过滤未执行；exit 0 | 原生 Monaco 算法/模型测试，EditorPanel 组件与保存合同，store 的 draft/baseline/工作区/读取位置恢复。EditorPanel 使用声明的 fake Monaco wrapper，HTTP 相关叶子有替身；不是 142 次真实应用用户操作。 |
| 新增离线预测审计，1 个文件 | 6/6 通过；exit 0 | 生产 provider + 安装的 Monaco 0.56.0，真实 ghost、keybinding resolver 和 model Undo/Redo；fetch 为明确 HTTP 叶子，键盘事件合成，fixture 初始化写 store。不是真实浏览器受信键盘输入、完整 App、真实 API 或磁盘保存。 |
| 后端相关测试 | 4/4 通过；exit 0 | 真实 loopback HTTP/WS 会话、本地 Chat/Responses SSE、公开设置刷新，以及 accepted executor 的真实读/hash conflict/compare-write/raw bytes。whitespace/timeout 合同和 API 预测适配器叶子有明确替身；不是云模型或同一次原生预测接受到保存链。 |

### 仓库前端运行

工作目录 `/Volumes/D/MiniCode/frontend`：

```sh
env NODE_OPTIONS=--no-experimental-webstorage ./node_modules/.bin/vitest run \
  src.v2/panels/editorInlineCompletion.test.ts \
  src.v2/panels/EditorPanel.test.tsx \
  src.v2/stores/editor-recovery.test.ts \
  src.v2/stores/editor-model-adoption.test.ts \
  src.v2/stores/editor-workspace.test.ts \
  --reporter=dot -t 'prediction|inline|save|restore|recovery|dirty|undo|selection|workspace|conversation'
```

实际收集 252 个用例：142 passed，110 filtered/skipped，5 个文件通过。Node v26.13.1 下，jsdom 使用命令局部 `NODE_OPTIONS=--no-experimental-webstorage`，未修改用户环境或项目配置。

[editorInlineCompletion.test.ts](/Volumes/D/MiniCode/frontend/src.v2/panels/editorInlineCompletion.test.ts:108) 覆盖九种插入形态：第三行行首、空首行后、空中间行、空 EOF、CRLF 原生归一化、第一行、普通行尾、无尾 LF、带首 LF；使用已安装 Monaco 的 InlineCompletionItem/reshape/visibility/ghost 类，断言插入位置、原生结果与原文保持。`:152` 使用实际原生编辑器，ghost 出现后通过合成 Tab 的原生 keybinding 接受，随后通过模型 Undo/Redo 校验多行尾空白与两个 LF 保持。

EditorPanel 和 store 的通过项补充 pending 取消、选区/模型/工作区边界、错误与重试、状态弹层焦点合同、保存冲突/晚确认/较新 draft，以及保存后和缺失/已变更磁盘下的草稿与读取状态恢复。仅把已执行的命名过滤通过项计入；fixture 的 store setter、合成 `editor:save` 事件或 fake wrapper 均不描述为真实用户操作。

### 新增六个原生消费者用例

可复核脚本为 [native-continuation.test.ts](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction/native-continuation.test.ts)，独立 [vitest.config.mjs](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction/vitest.config.mjs) 只属于审计输出。

1. 在 URI、版本、正文、光标位置完全相同的条件下，首次 HTTP 400 可读失败，显式原生重试再次发出相同请求；ghost 出现后合成 Tab 接受，保留 4 个缩进空格、行尾 2 个空格与 2 个 LF，原生模型 Undo/Redo 来回一致，usage 与 pending/error 正确。
2. Deferred response 返回前，实际 Monaco Shift+ArrowLeft keybinding 创建非空选区；晚结果为空，原文与选区保持，pending 结束。
3. Deferred response 返回前，通过 Monaco 原生 `type` 命令输入 `X` 改变版本；旧结果为空，新输入保持，pending 结束。
4. `{error: ""}` 响应返回可读兜底错误，无 buffer 改动。
5. `{text: 42, usage: null}` 响应返回可读无效响应错误，无 buffer 改动。
6. `null` 响应返回可读无效响应错误，无 buffer 改动。

工作目录 `/Volumes/D/MiniCode/frontend`：

```sh
env NODE_OPTIONS=--no-experimental-webstorage ./node_modules/.bin/vitest run \
  --config /Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction/vitest.config.mjs \
  --reporter=dot
```

修正后 2026-11-30 16:58:37 启动，6/6 passed，exit 0，记录见 [native-continuation.log](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/prediction/native-continuation.log)。首次调用 exit 1、0 用例执行，是审计专用 broad alias 将 `monaco-editor/editor/...` 错误映射到不存在的物理目录，绕过包的 `./esm/vs/...` exports。检查安装包后将该 alias 改成 root 下 dedupe，未修改生产配置。该准备失败保留为 harness 失败，不作为产品缺陷或通过用例。

### 后端运行

工作目录 `/Volumes/D/MiniCode`：

```sh
.venv/bin/python -m pytest -q \
  backend/tests/test_editor_prediction_provider_refresh.py \
  backend/tests/test_editor_workflow_batch3.py::test_editor_completion_preserves_code_whitespace_and_returns_readable_timeout_errors \
  backend/tests/test_executor_editor_api.py::test_http_editor_bytes_hash_rename_preview_and_dirty_search_use_accepted_target \
  -k 'not source'
```

4 passed，exit 0。两个 provider-refresh 用例使用实际公开 HTTP 设置更新、已连接 WS session 和自有本地 Chat/Responses SSE，验证连接窗口的配置刷新、删除 provider 拒绝和工作区专属配置边界；自有文件保持。`source` executor 路径刻意排除，不声称覆盖。

whitespace/timeout 用例用声明的 stream 叶子与真实适配器合同验证正文/代码围栏处理、保留空白、空 `TimeoutError` 的可读消息。它不等待真实 30 秒无响应。accepted-target API 用例实际验证本地 executor 的读、hash 冲突、compare-write 与 CRLF raw bytes，预测部分使用声明的 adapter 叶子，不能冒充云模型完整链。

## 历史已完成证据必须保留

[2026-11-29 预测接受/保存报告](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-editor-prediction-accept-cfde4b8c/REPORT.md) 在固定旧 HEAD `cfde4b8c0ed8e6ef5a44f0eab19a8b9fc7f9c0ad` 已实际跑通完整生产 MiniCode：Monaco provider → 真实 session/conversation owner API → local executor → 本地 HTTP SSE → ghost `42;` → Tab → 直接 Undo/Redo → CmdS compare-write → 磁盘读回；主侧未发草稿与非目标行/文件保持。

旧样本明确不带预测首尾空白；不得把它当成本次 HEAD 的多行尾 LF 验收，也不得将“预测接受/保存从未跑过”列为剩余事项。旧报告的状态弹层 Escape/Undo 路由 P2 是历史缺陷，当前源码和组件回归已有修复相关合同；本域不重新发布已修复 Issue，不将当前合同通过外推为完整实机焦点验收。

## 已收窄事项与仍缺失证据

本域不再把以下内容笼统列为“完全未验证”：当前多行/末尾空白的原生 reshape 与接受结果；原生 Undo/Redo；同位置失败重试；选择或输入变更后的晚结果；畸形 payload 的可读错误；公开设置刷新下 accepted executor provider/config；组件/store 层的 guarded save 与 draft/读取状态恢复。

仍需单独完成的验收为：

- 当前 HEAD 的一次完整生产 App 多行预测（包括首尾空白/LF）→实际键盘接受→Undo/Redo→真实 owner compare-write→磁盘读回，串联验证非目标 buffer 和主侧未发 draft 保持。不要拿本批互相独立的 seam 通过拼接该链。
- 同工作区切换 conversation/session owner 时的 pending 及已显示预测归属。provider 当前订阅只显式观察 workspace/AI 开关，EditorPanel 另有 owner 重绑定及模型生命周期；本域未完成整个 App 复现，不从 provider 局部源码推出确定 Bug，也不声称该 owner 边界通过。
- 真实 30 秒无响应和真实客户端断线下 side-query/adapter 取消、关闭、pending/error/retry 恢复；本批的空 TimeoutError 和前端 abort 合同不是这些端到端结果。
- 真正受信的浏览器/OS 键盘与焦点路由，包括 compact status、idle Escape 与主侧 draft Undo 保护；本批合成 DOM 输入和组件合同有其明确边界。
- 远程/source executor、其它 provider/模型组合及平台、自动输入触发所有路径、selection edit 不存在的 UI 入口、云延迟/性能、原生 Codex/Cursor 同尺寸像素/动画对照。这些仍是验证缺口，不按缺陷发布。

本域结束时复核目录、分支、HEAD、工作树和暂存区；审计产物在被忽略的本地 `output/` 中，未提交、推送或创建 PR，留给主任务按其文件范围交付。
