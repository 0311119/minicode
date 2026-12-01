# 并行提交只读集成复核

目录 `/Volumes/D/MiniCode`，分支 `codex/continue-page-chain-audit-20261201`。本次按主审分工只读复核外部并行提交，不修改产品/测试文件，不联系旧聊天或并行任务，不提交、不推送。

本次检查开始 HEAD 为 `427f318993bcb69b997d7d8cdfc9caa8cb5642b9`，结束观测 HEAD 为 `8fa967bfc6ea5ff7da6caadc4f9562726816edbb`。工作树同时存在其他人的聊天终态修复、store 和旧审计清单修改，均未触碰。以下两个提交不是本批主审实现的成果，不能归入本批修复 claim：

- `c28c682e42372af3a56d1ca43a95b9290ce5c684`：Monaco Code Action contribution、Python/YAML/C/C++ provider 和后端 `textDocument/codeAction` 请求。
- `8fa967bfc6ea5ff7da6caadc4f9562726816edbb`：apply_patch 流式前缀预览、每文件 +/- 统计和工具事件中的 `diff.files`。

## 集成结果与边界

未发现本次所运行的既有测试有集成阻塞。Code Actions 已有实际前后端入口，旧审计“缺少 Code Actions 入口”的结论只适用于这两个并行提交之前的基线。当前不能继续将入口判为完全缺失，也不能将新入口等同于完整、已验收的 Code Actions。

最初前端 654 文件/9550 项全绿发生在这些提交之前。这里的专项结果不能替代提交之后的全量测试或整合构建。

| 验证 | 结果 | 保存证据 |
| --- | --- | --- |
| `editorLanguageClient.test.ts` + `monacoEditorFeatures.integration.test.ts` | 2 文件，35 passed | `output/concurrent-codeaction-frontend-tests.log` |
| `test_editor_language_ownership.py`、`test_executor_editor_language.py`、`test_lsp_lifecycle_review_regressions.py`、`test_lsp_protocol_audit.py` | 24 passed，4 skipped，exit 0 | `output/concurrent-codeaction-backend-tests.log` |
| `test_streamed_input_preview_consumer.py`、`test_streamed_diff_preview.py`、`test_apply_patch.py`、`test_apply_patch_hooks_chain.py` | 55 passed，exit 0 | `output/concurrent-apply-patch-tests.log` |

前端仍使用 `NODE_OPTIONS=--no-experimental-webstorage` 兼容当前 Node 26。后端使用项目 `.venv/bin/python`。pytest 当前 quiet 配置只输出通过点/跳过符号，以上后端计数按日志直接计数；本次日志未保留四项 skip reason，不能宣称这些环境能力已通过。

## P2 待验：Code Action 跨文件编辑没有保留版本约束

源码风险，尚未在真实编辑器交互中复现，不登记为已复现产品缺陷。

- `frontend/src.v2/panels/editorLanguageClient.ts:282` 的 `extractEditEntries` 只保留 URI 和 edits，丢弃 `documentChanges[].textDocument.version`。
- 同文件 `:379` 异步补齐目标 model 后，`:390` 给所有 `IWorkspaceTextEdit` 写 `versionId: undefined`。
- `requestEditorLanguage` 会在 HTTP 返回时检查原 snapshot 的模型版本和 owner，这一保护存在；但 action 返回后到用户实际选择之间，其他目标 buffer 可以变化。
- Monaco `frontend/node_modules/monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js:559` 仅在 `versionId` 为 number 时拒绝版本已变化的编辑。当前新 provider 没有提供这个检查所需的值。

具体待验触发：A 文件的动作返回对 A/B 两个文件的 range edit；保持 A 的动作菜单不失效，从另一个表面或异步操作修改 B，再选择动作。若此时菜单仍有效，旧 B range 会被用于修改新内容。这里只确认保护链存在缺口，未验证菜单生命周期是否在该路径自动撤销。

建议单独验证该场景，再用产生动作时的目标 model 版本保护实际应用；不能简单将服务器自己的 LSP 版本号当作 Monaco model 版本。如果无法完整支持某种 action，应避免呈现会只执行一部分的可用动作。

另外，当前 provider 只展示带 `edit` 的 action，忽略 command-only/resolve action；`extractEditEntries` 过滤掉 CreateFile/RenameFile/DeleteFile 等资源操作，输出 action 不携带 `command`。因此同时包含文本编辑与资源操作/command 的 action 可能仅执行文本部分。这是明确的实现范围限制，尚未通过真实服务器返回此类 action 做动态验证，不应宣传为任意 LSP Code Action 已完整支持。

## apply_patch 预览复核

实际链已存在：`ApplyPatchTool.stream_partial_string_preview=True` → `BaseTool.create_streamed_input_preview_consumer` → `StreamedInputPreviewConsumer.consume` 的 `trailing-strings` 解析 → `parse_patch_preview` → `provider_event_projection._tool_input_preview_event` → `AgentEvent.tool_call(diff.files)`。私有 `_delete_baselines` 不进入 public args。

除 55 项既有测试外，做了一次不写工作区文件的内存探针：将含 add/update+move/delete 的 patch 按 11 字符累计 JSON 前缀送入真实 consumer，探针将 throttle 设为 0 以隔离解析行为。收到 7 次变化后的预览；最终包含 new.py added +2、moved.py renamed +1/-1 且 old_path=old.py、gone.py deleted。没有执行 patch、创建或删除这些文件。最终 `AgentEvent.tool_call` 保留了三项文件信息。这证明该混合前缀路径可产生结构化预览。

未发现上述范围内的明显解析/事件序列阻塞，但不据此关闭全部 preview issue。250ms 节流时序、真实 provider 的任意 chunk 切分/替换前缀、删除文件 baseline、远程 executor 文件视图、超大 patch 性能和最终前端流式展示未在本次探针中完整验证。已有测试主要覆盖通用 consumer、write/edit 预览和 apply_patch 执行，并没有为新 preview 增加完整针对回归。

此次没有重跑已不相关的全套测试，未修改现有测试，未将语法/单元通过外推为实际 Code Action 或流式 UI 全闭环。
