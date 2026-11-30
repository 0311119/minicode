# 桌面生命周期与终端续审

日期：2026-11-30（Asia/Shanghai）。源码基线 `/Volumes/D/MiniCode`，`codex/local-issues-20261129`，`8e427803e6d45451e82cba0a01a826f83c85717f`。仅运行既有自有测试，不修改业务、用户窗口、旧审计或个人配置。

本轮 27/27 通过，exit 0，0 failed/cancelled/skipped/todo；原始输出在 [TEST-RESULT.txt](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/desktop/TEST-RESULT.txt)。这是限定回归证据，没有新增已确认桌面缺陷。

工作目录 `/Volumes/D/MiniCode/desktop`，实际命令：

```sh
node --test --test-reporter=spec --test-concurrency=2 \
  pty-cleanup-regressions.test.js window-lifecycle.test.js \
  embedded-browser-bridge.test.js
```

## 能证明的范围

- [PTY 进程组回归](/Volumes/D/MiniCode/desktop/pty-cleanup-regressions.test.js:182)在本机 macOS 使用真实 node-pty 与自有普通／抗 SIGTERM/SIGHUP 的后代进程，验证 leader 退出后仍能清理进程组；各自有 PID、临时目录由测试 finally 清理。其他 Linux/信号失败/closing 状态用例通过 VM 执行现行 pty-manager，平台与 I/O 叶子为明确替身，不冒称 Linux 或 Windows 原生实测。
- [窗口生命周期](/Volumes/D/MiniCode/desktop/window-lifecycle.test.js)验证现行关闭事件、草稿屏障之后的清理顺序，以及失败清理保留／重试后才停 backend；main 片段在 VM 执行，窗口事件和兼容 CLI 是替身，不是实际关闭用户 Electron 窗口。
- [Browser bridge](/Volumes/D/MiniCode/desktop/embedded-browser-bridge.test.js)使用自有真实 loopback HTTP 验证 token/window/owner/origin/operation 绑定、cancel/uncertain receipt、关闭未完成 body 及动态权限暂停后的同操作续行。native browser manager 为声明叶层替身，不能据此声称真实 guest capture PNG 或焦点对照通过。

## 不外推的范围

原始输出中的单例毫秒和总 953.194458 ms 是测试运行耗时，不是终端 UI 关闭延迟、冷启动、TTFT、长期负载分位数或 Codex 性能比较。没有启动原生 Codex/Cursor、做像素／动画配对、IME／剪贴板／多屏操作，也没有 ConPTY 或远端实测。

本轮 CUA 原生参考读取明确拒绝 `com.openai.codex`；主任务停止该读取，没有换标识或换通道绕过。允许的 MiniCode 自测可另批继续，Codex 原生 A/B 保持待验。具体入口与剩余任务见 [ISSUES.md](/Volumes/D/MiniCode/output/parity-audit-2026-11-30-continuation-8e427803/ISSUES.md)。
