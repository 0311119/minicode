# 编辑器与文件树接续审计（2026-11-30）

基线：`/Volumes/D/MiniCode`，分支 `codex/local-issues-20261129`，HEAD `8e427803e6d45451e82cba0a01a826f83c85717f`。完整读取项目 `AGENTS.md` 后开始；开始及结束的业务工作树和暂存区均为空。末次 `git diff --exit-code 8e427803 -- <10 个目标文件>` 返回 0。本域仅新增本报告与 `frontend/` 下的取证脚本、结果，未编辑业务、旧清单或旧失败域，未操作原生 App、真实文件写入接口、模型或 Git 状态。

## 新问题：FE-FILE-TREE-CREATE-NOT-OPENED（建议 P2）

新建文本文件成功后，仅刷新文件树，没有打开对应的固定编辑器标签；工具栏和文件夹右键两入口都有这个断点。

- 位置：当前 `frontend/src.v2/shell/FileTree.tsx:543–557`（成功分支 553–554；入口 670–671），`frontend/src.v2/shell/FileTreeContextMenu.tsx:77–90`（成功分支 86–87；入口 194），`frontend/src.v2/protocol/workspace.ts:138–149`。
- 触发：打开文件树「更多文件操作 → 新建文件」，填写合法且不存在的 `new.md`；或右键现有文件夹 `folder`，选择「新建文件…」并填写 `new.md`。后端创建成功后，仍停留在旧编辑器，未生成新标签；用户必须再找到文件并显式打开。已折叠文件夹内的子文件也没有对应编辑器打开请求。
- 真实调用链：工具栏 `createFile`／右键 `createChildFile` → `showPrompt` → 当前 workspace 校验 → `writeWorkspaceFile(path, "", root)` → `PUT /api/workspace/file` → `backend/workspace/api.py:560–570` 调 `service.write_file` → `WorkspaceService.write_file:263–301` 或 `ExecutorEditorService.write_file:344–350` → 返回成功 → 前端仅 `refresh()`／`onRefresh()`。`writeWorkspaceFile` 返回 `Promise<void>`，没有 store 副作用；两个 success 分支均没有调用已有 `openEditorFile`。
- 缺口的消费者证据：现有 `stores/workspace-slice.ts:588–640` 的 `openEditorFile` 会建立带 path、owner、preview 状态的请求；`panels/EditorPanel.tsx:887–912` 才消费请求、开标签并激活。即使后端随后产生 `file.changed`，`chat/peripheralEvents.ts:123–139` 只追加变更；EditorPanel 的 `1282–1314` 遍历已有标签，`:1298` 对没有标签的路径直接 `continue`，所以文件事件不能补上自动打开。
- 参考：本地封存 VS Code `6d819674258f6de6e5c918cc58e8ebc1664e91df` 的 [fileActions.ts](/Volumes/D/MiniCode/output/parity-audit-2026-11-29-explorer-create-static-10dd7ed6/reference/fileActions.ts:946)，`openExplorerAndCreate` 在真实创建完成后，`:959–963` 对文件调用 `editorService.openEditor({resource, options:{pinned:true}})`，文件夹则走 select。这里的 VS Code pinned 表示固定普通标签，不是 sticky；MiniCode 应复用现有 `preview:false` 请求语义，不能因此给新文件设置 sticky `pinned`。
- 本轮取证：实际 FileTree／FileContextMenu 与真实 App store 在 JSDOM 中接收成功 I/O 响应。两条独立场景均记录 write 的正确 root/path/空内容以及刷新发生，`editorOpenRequests` 仍为空、原 `existing.md` 的 `UNSAVED` buffer 与主草稿不变。另两条控制证明 workspace 切换期间取消写入，以及创建失败保留 buffer 并展示错误。结果在 [create-results-run03.json](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/frontend/create-results-run03.json)；4 场通过中，前两场是对缺陷实际行为的断言，不代表产品对齐通过。
- 验收：两个现有入口创建 `new.md`／`folder/new.md` 成功后，使用已有 open action 立即激活同 workspace/owner/path 的非临时标签，并聚焦文本编辑区；再打开别的预览文件不能替换新建标签。已有未保存标签、其他 owner 的侧聊与主输入草稿保持。取消、创建错误、同名拒绝以及 await 期间 workspace/owner 切换不得误开当前项目的同名路径；文件夹创建继续使用文件夹语义。普通文件类型的打开规则保持现有合同，不顺带改变图片、PDF 或默认应用路由。
- 验证限制：对话值与 workspace 读写为明确 I/O 替身；按键/点击为 JSDOM 合成事件。没有证明真实 HTTP 创建、完整 App 焦点、原生 CUA、像素、动画或性能；backend 成功路径和文件事件消费者由现行源码闭合。两份旧正式清单中没有此新建文件→编辑器打开根因的已有 ID。

## 已修项目的当前复核

| 原 Issue | 现行证据与本轮验证 |
| --- | --- |
| `FE-EDITOR-SELECTION-ASK-SHIFT-DELETE-HIJACK` | `EditorPanel.tsx:1691–1693` 已使用精确 `matchesShortcut(..., "Mod+K")` 并排除 composition/229。原 `EditorPanel.markdown-shortcuts.chain.test.tsx` 在 MacIntel 与 Win32 平台分支各 12 场通过，包含实际 CodeMirror 选区删除整行、Undo、裸 Mod+K／按钮提问、只读与修饰键控制、owned side context 保持。没有执行旧 `editor-shift-delete-runtime-prep` 的封存计划。 |
| `FE-MARKDOWN-EDITOR-SAVE-ALL-SHORTCUT-ROUTING` | 同一真实组件链两平台分支覆盖 Save All 两个 dirty 文件、单保存冲突、菜单保存、自定义／解绑、编辑区与查找区焦点分流。此结果复核现行修复；平台仅通过 navigator.platform 配置模拟，不是 Windows 原生运行。 |
| `FE-FILE-TREE-TOOLBAR-DISMISS-STEALS-FOCUS` | `FileTree.tsx:481–485` 的普通 close 只关菜单，只有 Escape 回焦；原 `FileTree.menu-editor.chain.test.tsx` 的点击搜索、其他控件及 Escape 场景通过。JSDOM 默认 mousedown focus 由用例显式补齐，不冒称可信原生指针事件。 |
| 新建同名覆盖疑点 | 当前 `WorkspaceService.write_file:271–276` 返回 409 并 `atomic_write_bytes(..., overwrite=False)`；executor service `344–349` 同样拒绝已有目标。此项不作为新问题。前端同名失败已保留错误。 |

## 验证记录与复现命令

现有用例共 76 场通过（Mac 分支 40 场，Win32 分支及 menu-editor 合计 36 场）；新增 create 契约取证 4 场通过。没有据此宣称所有编辑器功能、完整页面或原生视觉已验收。

本机 Node 为 `v26.13.1`。首轮 create 取证因绝对路径导入 mocks API 初始化失败，0 test；第二轮因 Node 全局 storage 初始化失败（`Cannot read properties of undefined (reading 'getItem')`），0 test。两个原 JSON 保留：[首轮](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/frontend/create-results.json)、[第二轮](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/frontend/create-results-run02.json)。第三轮用进程局部 `NODE_OPTIONS=--no-experimental-webstorage`，使 JSDOM 提供 storage；没有改用户环境、依赖或产品配置。Vite 的已有 configLoader 警告未作为产品缺陷。

```sh
cd /Volumes/D/MiniCode/frontend
NODE_OPTIONS=--no-experimental-webstorage node ./node_modules/vitest/vitest.mjs run --config /Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/frontend/vitest.config.ts
NODE_OPTIONS=--no-experimental-webstorage node ./node_modules/vitest/vitest.mjs run src.v2/panels/EditorPanel.markdown-shortcuts.chain.test.tsx src.v2/shell/FileTree.test.tsx src.v2/shell/FileTreeContextMenu.test.tsx --maxWorkers=2
NODE_OPTIONS=--no-experimental-webstorage MINICODE_EDITOR_TEST_PLATFORM=Win32 node ./node_modules/vitest/vitest.mjs run src.v2/panels/EditorPanel.markdown-shortcuts.chain.test.tsx src.v2/shell/FileTree.menu-editor.chain.test.tsx --maxWorkers=2
```

对应现有结果：[Mac/FileTree 40 场](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/frontend/existing-results.json)、[Win32/menu 36 场](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/frontend/existing-win32-results.json)。原生同状态色值、hover/pressed/focus、动画、拖动、完整预测 Tab/Undo/保存及其他未读功能仍需独立验收。
