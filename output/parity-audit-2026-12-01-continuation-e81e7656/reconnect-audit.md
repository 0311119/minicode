# 真实 App 重连审计与 2px 间距修复

本批改动：`frontend/scripts/audit-ui-alignment.mjs` 重连断言及受控错误 fixture；`frontend/src.v2/chat/cells/StreamErrorCell.css` 一处图标/文本间距 `8px → 6px`。脚本中的入口 chunk/CSP 识别为主 agent 已有修改，保留未覆盖。

## 参考调用链

- 先读 `readable/739301.37a39f26d6.js:39826`：相邻 retry 项用新项替换旧项，仅沿用旧 id，旧详情不会累加显示。
- 该 renderer 位于 `webview/assets/async/720744.158c9ed7b0.js` 的 `az`：只渲染 `item.additionalDetails`，重试数字使用 `RollingNumber`（`ar.f`）加独立 `/{maxAttempts}` 分母。原脚本将全部滚动数字的 `innerText` 当成一个数字，是错误的测试假设。
- `az → BI7J → HBzQ → dqpP`，相关模块分别在 `783846.42f422c08b.js`、`354663.8f409381eb.js`；外层 `gap-1`、图标/文本层 `gap-1.5`。`9ec44337a842.css` 定义 `--spacing:.25rem`，本次环境对应 4px/6px。
- HBzQ 使用 `Hc2f` 与 `icon-2xs`；同一 CSS 的 `icon-2xs` 默认 14px。原脚本 `data-source-icon=stream-error-chevron`、12px 断言已过期。
- 本地 `StreamErrorCell.tsx:19-33` 与 `RollingNumber.tsx:21-29` 保持相同最新错误/独立计数语义。`ProcessDisclosureChevron.tsx` 使用 `Hc2f`、14px；只有 `StreamErrorCell.css:4` 的 8px 与源参考 6px 不符。

## 不通过证据与修复后验证

修前运行使用主 agent 的 `final-build/dist/index.html`，隔离 profile、本地 loopback 提供商、生产后端与 Electron renderer。输出 `full-app-retry-before/`；严格断言未改成 8px，实际测得：

```json
{"outerGap":"4px","contentGap":"8px","wifi":16,"chevron":14}
```

修前截图 `full-app-retry-before/failure-current-state.png`；参数见 `retry-geometry.json`。先后受控错误附上各自 attempt，确保“只保留最新详情”可区分，不靠两个相同错误文字蒙混通过。

CSS 一行精确修复后，执行 `npm run build -- --outDir ../output/parity-audit-2026-12-01-continuation-e81e7656/retry-gap-build/dist`，TypeScript/Vite 构建成功。使用新构建重跑真实 App，输出 `full-app-final/`。几何严格符合：

```json
{"outerGap":"4px","contentGap":"6px","wifi":16,"chevron":14}
```

实际完成并写入 receipt 的验证：429 繁忙重连 1/5 → reload 恢复 → 503 普通重连 2/5 → 只展示 attempt 2 的纯文本详情 → 切到 B 再回 A → reload → provider 完成；A、B 草稿保留。截图 `03-actual-reconnect-expanded.png` 已人工查看；`04-return-to-running-owner.png`、`05-reload-restores-live-retry.png` 已保存。

定向组件与聚合/恢复回归：`StreamErrorCell.test.tsx`、`providerReconnect.chain.test.tsx`、`ToolCallTimeline.test.ts`、`runtimeEvents.test.ts`，126/126 passed，日志 `reconnect-regression-results.json`。`node --check` 与相关 `git diff --check` 通过。

## 长审计未通过的后续边界

`full-app-final/receipt.json` 仍为 `success:false`。后续另一段“终态429”在脚本 814 行等待对应 error alert 超时，`terminalAttempts:6`、`pageErrors:[]`。失败截图的主会话显示此前重连会话及 `KEEP_A_DRAFT`，需要另行定位脚本会话切换等待条件或生产 owner 行为；本批未把它判成已修、未改其它断言继续追跑，设置页面后半流程尚未到达。

三次本地审计运行均进入脚本 finally，关闭 Electron 与 loopback provider；结束后进程检查无本批 `minicode-ui-profile-*`、`minicode-ui-work-*` 或 audit 进程残留。本报告不把严格通过的重连局部扩大为整个长脚本或全产品已通过。
