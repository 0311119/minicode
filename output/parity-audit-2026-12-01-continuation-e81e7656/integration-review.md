# 独立集成复核

2026-12-01；目录 `/Volumes/D/MiniCode`；分支 `codex/continue-page-chain-audit-20261201`；基线 `e81e7656`，检查共享工作树中的本批改动。此次只读检查产品代码，另外运行既有后端测试；没有修改任何产品或测试文件。

## 发现并已由编辑器负责人修正的问题

**[P2] 语言映射误读对象原型链。** 初版 `editorLanguages.ts` 使用 `filenameLanguages[name]` 和 `extensionLanguages[ext]` 普通属性查找。独立执行 TypeScript transpile 后调用 `guessEditorLanguage`，发现合法文件名 `constructor`、`__proto__` 和扩展名 `notes.constructor`、`notes.__proto__` 分别返回 `function Object()` 或对象，违反 Monaco 的 string languageId 合约。此结果已经及时报告主 agent。当前代码 `editorLanguages.ts:41,45` 改为 `Object.hasOwn`；`editorLanguages.integration.test.ts:61-62` 补充了这些文件名及其他原型名称用例。二次独立执行均返回 `plaintext`，正常 `.rs/.go/Dockerfile.dev/.zshrc` 识别保持正确。执行结果见 `editor-language-review-verification.json`。

## 编辑器语言加载与草稿保护

- 已独立解析 `editorLanguages.ts` 中全部 **26 个动态 import**，通过真实 Node package export 解析确认全部路径存在，未发现错写 Monaco 路径。`cpp/register.js` 同时注册 `c` 与 `cpp`；JSON 复用已存在的 feature register；重复 import 在模块缓存层共享，不会每次编辑重新注册。
- Monaco `esm/vs/languages/definitions/_.contribution.js` 的 `registerLanguage` 只注册 loader/token provider factory，遇到语言才加载 grammar。新增声明不是同步导入全部 grammar；但首开编辑器仍等待这些注册模块完成，部署包缺 chunk 时由现有 lazy/error-boundary 链处理。当前 `editorLanguages.ts:79-81` 已在异常时清除缓存 Promise，不会让此 helper 永久缓存 rejected promise。这里没有人为制造浏览器 chunk 404，不能声称恢复路径已端到端验收。
- 扩展名基于 basename，避免目录名 `project.go/README` 或 Windows 路径中的点影响识别；Shell 的 Monaco ID 为 `shell`，Shiki `code-highlighting.ts:37` 已映射为 `shellscript`。GraphQL 与 INI 走 Monaco 原生 tokenizer；当前 Shiki 主题目录没有这两个语言，它们会保留 native provider，并非完全没有着色。
- `EditorPanel.tsx:674` 将显式标签语言优先于文件自动识别；`:1900` 改 language prop，不改 URI、value、original 或保存链；`stores/editor-slice.ts:103` 仅更新语言元数据。新增真实 Monaco 测试检查 model language、tokenizer、dirty value/version/undo；组件测试检查 Rust→Go→自动不会改草稿。这些检查与修复范围相符。
- 此次仍不包含 Vue/Svelte/TOML/Makefile/Diff 完整编辑语言模式。TOML 是保留原来的识别，不能把它误记为本批新增的完整注册支持，也不能关闭整个“所有语言高亮”旧 issue。

## Scheduler 历史请求 owner

当前 `SchedulerTab.tsx:108-116` 的递增 request generation 在切换任务、新建任务、切换 owner scope、active 变化和卸载时失效。`:175-188` 用 generation + 捕获 scope + 当前编辑任务校验 **success、command-error、reject、finally**；旧请求不能弹错误 toast，也不能把新请求的 loading 清掉。A→B→A 的返回路径由 generation 识别，避免只比较 task id 的 ABA 问题。

已有新回归用例覆盖 A/B 并发的三种结束路径和 A→B→A；当前源码检查未发现该补丁新增的 owner/草稿回归。用例没有单独执行 inactive→active 与卸载→重建的未决响应场景；这是验证边界，不是已证实缺陷。请求 owner payload（conversation/workspace/task_workspace_root）沿用原生产协议，没有切换到当前 UI 的其他会话去执行命令。

## 后端真实服务与配置层检查

为避免仅验证新函数，运行现有完整测试文件：

```sh
.venv/bin/python -m pytest \
  backend/tests/test_sdk_session_ownership_chain.py \
  backend/tests/test_config_layer_stack.py \
  backend/tests/test_managed_config_requirements.py \
  backend/tests/test_config_change_hooks.py \
  backend/tests/test_plugins_feature_chain.py -q
```

结果 **73 passed**，进程退出码 0；日志 `backend-integration-tests.log`。这些文件覆盖 AppServer/SDK 真实会话 owner、线程读取和压缩/关闭流程、配置层优先级与 provenance、未受信任项目层、managed requirements、ConfigChange veto、防止受拒绝的设置写入/secret mutation，以及插件 flag 对实际链路的影响。与本批另外已通过的 17 个 flag/JSON-RPC projection 针对性测试合计 **90 个后端检查**。

本审查未发现仍需阻止本批合入的新增问题。上面的原型链问题已修，后端配置与 owner 回归未出现。前端全量测试、构建和真实页面验收由主 agent 同份源码进行，本报告不把源码检查或 tokenizer 证明扩大为全部页面像素一致。
