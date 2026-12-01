# 零用量终态元数据独立复审

2026-12-01；目录 `/Volumes/D/MiniCode`；共享分支 `codex/continue-page-chain-audit-20261201`。本复审只读检查 `frontend/src.v2/stores/chat-slice.ts` 和 `frontend/src.v2/chat/providerReconnect.chain.test.tsx` 及其真实调用链，未修改产品或测试文件。

## 结论

未发现阻止本次最小补丁合入的问题。`finishStreaming` 原先仅在 `messageId && usage` 时允许补充已封存消息元数据，导致 runtime completion 已封存失败、随后零用量 DONE 带来真实错误文字／时长时被丢弃。改成精确 messageId 更新，并用 `usage ?? message.usage` 保留已知用量，与现有带用量补充链一致。

## 逐项复核

| 检查 | 证据与结果 |
|---|---|
| 迟到／不匹配 DONE | `chatStreamEvents.ts:1315` 先走 `consumeKnownStaleTurnEvent` 和 `resolveTerminalEventTarget`；有精确封存消息时仍检查 turnId，不匹配则在消费 pending error／更新用量／更新store前返回。新测试在正确 DONE 前发 unrelated-turn，断言原消息对象未变。 |
| 已封存旧轮次与新轮次 | `metadataOnly` 令 handler 跳过 finishAgentProgress 及后续审批清理／通知；store 精确消息 map 后早返，不执行 completeRunWorkState。helper 未接收新的 streaming 参数，因此保留现有运行状态。新测试断言 newer assistant 对象、isStreaming 与草稿不变；既有新消息/审批相关测试也覆盖普通终态链。 |
| 后台 owner 与侧边聊天 | sourceMessages 按 conversationId 选择主列表、sideChats 或 conversationMessages；`updateMessagesForConversation` 只写对应 owner。后台A到当前B、side-chat A到当前B均已有补充参数化用例。没有回退使用当前B去更新A。 |
| 零用量与重复投递 | `usageFromDoneEvent` 把未报告／全部0用量归为 undefined；新的 nullish fallback 保留原usage对象。handler只在有真实usage且previousMessage无usage时增加当前会话计数；此次零用量分支不会重复计费或清零。新测试覆盖后补8/1，再投递空用量、空reason/duration，原值保留。 |
| 成功覆盖旧错误 | retainFailure只对failed/partial成立；completed精确元数据更新会清掉failureMessage/failureRecoverable，保留正文block、completedAt、usage与已有时长。独立复核指出原新增测试只测失败，负责人已补failed/partial→零用量completed的2例，并检查hydrate后无terminal error cell。 |
| 非终态历史快照 | `isInFlightProjection` 识别 `terminationReason=run_in_progress`，这类运行中partial快照仍走原live completion链，不误当作已封存元数据补充。 |
| 错误事实与可见notice | provider progress与真实错误文字保留在原block；新测试按实际顺序progress failed→recoverable error→agent.run.completed(api_error)→DONE，再经过hydrate/project/render，断言单个notice显示真实HTTP429而非内部类别。此次不改provider error projection或原始block。 |

此前已有usage非空的精确封存消息更新同样允许权威completed替换failed/partial；此次只消除usage是否存在对元数据完整性的偶然门槛。对同一turn互相矛盾的权威最终状态，本补丁仍沿用现有DONE语义，没有引入新的事件优先级或顺序协议。

## 验证

独立另跑3个既有文件，补查直接调用finishStreaming的发送／中断、后台缓存与桌面活动镜像，避免只执行新增测试：

```sh
NODE_OPTIONS=--no-experimental-webstorage npm exec vitest run \
  src.v2/chat/sendChatMessage.test.ts \
  src.v2/stores/conversation-message-cache.test.ts \
  src.v2/desktop/updateActivityMirror.test.ts -- --maxWorkers=2 \
  --reporter=json --outputFile=../output/parity-audit-2026-12-01-continuation-e81e7656/terminal-review-regressions.json
```

**107/107 passed，3 files，0 skipped**；细分92+6+9，进程退出0。日志 `terminal-review-regressions.log`，机器结果 `terminal-review-regressions.json`。

负责人原6文件结果 `terminal-metadata-after.json` 已独立读取核对，初版 **191/191 passed**。最终扩展的 `providerReconnect.chain.test.tsx` **11/11 passed**，结果 `terminal-metadata-owner-success.json` 已再次独立读取：包含新增side-chat及failed/partial→零用量completed清错共3例。11项中8项与191项重叠，不相加误报为全部新检查；这轮合计覆盖194个不同用例。

负责人新构建的真实Electron/HTTP429与reload验收已完成，`terminal-metadata-final/receipt.json` 的success=true已读取确认。该运行的原始截图、wire事件与清理记录由负责人报告，本独立审查不把测试结果等同于截图或网络证据。
