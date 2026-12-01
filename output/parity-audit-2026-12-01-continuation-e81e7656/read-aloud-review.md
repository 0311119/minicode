# Read Aloud 调用链独立复核

复核目录 `/Volumes/D/MiniCode`，任务分支 `codex/continue-page-chain-audit-20261201`。本次仅读取产品源码与参考包，写入本地审计材料；没有修改产品文件、请求远端语音服务或读取账号凭证。

## 结论

`FE-ASSISTANT-READ-ALOUD` 是成立但受条件限制的功能差距。参考客户端的普通原生 Codex assistant-message 最终回复确实消费 Read Aloud，不限于独立 ChatGPT transcript。共享按钮的 `chatgptConversations.readAloud.*` 本地化 ID 和 “completed ChatGPT assistant response” 描述不能用来排除 Codex work/code 回复。

MiniCode 当前普通回复操作栏没有朗读，且未发现与该按钮对应的独立合成服务链。已经存在的 dictation、realtime 音频输出和 `appendSpeech` 应予保留，但不能将它们直接视为已完成这项朗读。

## 源码证据与实际入口

先读提供的 `readable/739301.37a39f26d6.js:18277-18284`，确认 `audio.read-aloud` capability。再读 `readable/724568.be7e4b5260.js:277`，这里确实是 ChatGptTranscriptScope，但它只是一个消费者。随后追踪打包模块得到如下独立 native 链：

1. `webview/assets/async/720744.158c9ed7b0.js` 的 `kaM7` 模块，普通 `assistant-message` 分支调用 `o7K3.F`。本地提取 `read-aloud-reference/720744.158c9ed7b0.js-kaM7.js:580` 是 item renderer `st`，`:680`、`:683` 是传入 item、hostId、conversationId、turnId、showActionRow、assistantCopyText 的实际消费位置。`showAssistantMessageActionRow` 缺省为 true。
2. 同 bundle 的 `o7K3` 导出 `F: t7`；`read-aloud-reference/720744.158c9ed7b0.js-o7K3.js:109` 是 assistant renderer，`:177` 将 `eN` 追加到 `persistentAdditionalActions`。此处不是 ChatGptTranscriptScope。
3. 同模块 `eN`（提取文件 `:50`）生成 `JSON.stringify(["native-read-aloud", hostId, conversationId, turnId])`，调用共享 `EhUl.V`。其 read-aloud context 明确选择 `CHATGPT_USER_FACING_ERROR_SURFACE_WORK` 或 `CHATGPT_USER_FACING_ERROR_SURFACE_CODEX`。
4. `EhUl.V` 检查 `audio.read-aloud` 后，调用 `DM5G.pP` 进行音频加载/播放。提取文件为 `read-aloud-reference/720744.158c9ed7b0.js-EhUl.js`；共享播放器另见 `952756.13c316df69.js-DM5G.js`。

上述本地提取来自原始 bundle 的 TypeScript AST printer，仅格式化指定 webpack module，不改运行逻辑。`readable` 中没有 `720744.158c9ed7b0.js`，因此该消费者必须回到实际打包模块查证。提取文本的行号仅指本次 `read-aloud-reference/` 内文件，不能冒充原 bundle 行号。

## 允许显示的条件

`o7K3.t7` 同时要求：

- `showActionRow` 为 true（缺省 true）。
- `item.completed` 为 true。
- 处理后的回复复制文本 `nA.trim().length > 0`。因此空回复不显示；`allowCopyWhileStreaming` 不能绕过朗读对 completed 的独立限制。
- `MJjm.Yr(item)` 为 true。`readable/739301.37a39f26d6.js:39074` 和提取 `739301.37a39f26d6.js-MJjm.js` 给出精确谓词：`phase === "final_answer" && delivery !== "async" && requestUserInputAsync == null && cU(item)`。`cU` 要求内容非空、completed 或 structuredOutput 至少一个成立。外层已要求 completed 及非空复制文本。

`eN` 进一步要求：

- auth context 的 `authMethod` 是 `chatgpt` 或 `chatgptAuthTokens`。
- `hasChatGptToken === true`。
- `EhUl.V` 读取到 `audio.read-aloud.isCapable`。其注册使用 `read-aloud` access policy；该策略的当前源码谓词为 `!(0, UgZO.I)() || !get(SPnB.zz)`，不能仅因找到了 capability 名称就忽略策略。

因此应描述为“具备 ChatGPT 认证与朗读 capability 的已完成非 async 最终回复”，不能描述为“所有消息无条件都有朗读”。commentary、未完成流式回复、async 投递、异步提问、隐藏 action row 的 transcript/handoff 消费者都不满足上述链路。

## 文本、端点与播放行为

`o7K3.t7` 的 `getText`（提取 `:173-176`）优先取回复 DOM 的 plainText，缺少 DOM 时使用清洗后的复制文本。`eN` 将空白折叠后 trim，按最多 4096 字符切片，优先在句末标点或空格处分块。

每块实际调用：

```js
Request.postResponse("/read-aloud/synthesize", {
  requestBody: { text: chunk },
  signal,
})
```

这是 POST JSON `{text}`，输出交给共享播放器消费。该消费者没有传入用户可选 voice/model 参数，也没有调用浏览器 `speechSynthesis`。

`Ghh3.Request` 转导 `HFSu.Kd`；提取 `739301.37a39f26d6.js-HFSu.js:60-71` 可见 `postResponse → makeResponseRequest → GDNt._n.getInstance().fetch`，通过参考客户端的统一认证请求传输获取 Response。确认的调用端点是相对路由 `/read-aloud/synthesize`；不能将它未经证据改写成公共 OpenAI `/v1/audio/speech`，也不能认为任意 OpenAI-compatible base URL 支持它。

`EhUl` 显示 idle/loading/playing 三种状态及对应 Read aloud / Loading audio / Stop reading aloud 文案；loading 禁用按钮，playing 再点击停止。`DM5G` 维护 Audio、AbortController、Response/Blob/流的播放生命周期；`eN` 卸载时按 playbackId 调用清理。需要复刻的是这条合成、状态和清理链，单独增加扬声器图标不足以关单。

## MiniCode 现状与可复用边界

| 当前实现 | 已具备 | 与此项的差别 |
| --- | --- | --- |
| `frontend/src.v2/chat/cells/AssistantMarkdownCell.tsx:454` | settled 回复的 Copy/Fork；chat 模式另有 Quote/Regenerate | 没有 Read Aloud 入口、逐回复播放状态或对应合成请求。 |
| `backend/api/routes_voice.py:25`、`:157`；`frontend/src.v2/protocol/voice.ts` | 明确 provider/model 配置的听写状态、录音保存/下载、`transcribe_audio` | 音频→文本；没有文本→合成音频路由。可以复用通用认证传输、配置/网络策略、错误处理结构，但不是现成 TTS consumer。 |
| `backend/realtime/transport.py:272`；`runtime.py:388`；WS handler `realtime.py:50` | 活跃实时会话的 `appendSpeech` | 对文本加上下文标记并按约 1000 token 截断；v3 写入 speakable context，v1 写 handoff，v2 请求模型回复。绑定 live 对话而非逐回复独立合成，不能保证原文逐字朗读。 |
| `frontend/src.v2/composer/realtime-audio.ts:15` | 24k PCM 输出、停止和资源释放 | 当前 `open` 绑定麦克风采集与用户启动的实时通话；参考 Read Aloud 消费 Response/Blob/MediaSource，不能原样复用并隐式申请麦克风。可在独立设计中复用纯音频输出/停止部分。 |
| `backend/skills/curated/speech/SKILL.md` | Agent 可调用公共 Audio API 生成语音的技能说明 | 静态技能资源，不是上述 UI 的后端路由；也不能作为已具备参考认证服务的证据。 |

若后续完成此项，需要明确可用的合成服务/provider 与该服务的能力状态，再接入逐回复按钮及生命周期。可以扩展已有 provider adapter/HTTP policy，不必重做 provider 设置系统；但现有 adapter 暴露 `transcribe_audio`，未提供该独立合成接口。若采用公共 Audio API，应明确它是另一个服务实现并按配置声明能力，不能假称与参考私有认证路由同源。本次没有尝试取得或复用 ChatGPT.app 的会话凭证，也没有以系统 speechSynthesis 或 live 模型改写回复来代替目标行为。

## 主报告数字复核

下表直接核对本次已保存 JSON/log，不将重复运行相加为新测试。

| 报告项 | 实证 |
| --- | --- |
| 最终前端整套 | `frontend-final-results.json` 的 `testResults` 为 654 文件，9550 tests 全通过；JSON `numTotalTestSuites=1235` 含嵌套 suite，不能当作文件数。 |
| EditorPanel + editorLanguages integration | final JSON 为 205 + 26 = 231；新增 10 个原型文件名回归已包含在 26 内。当前 `editor-language-tests.log` 同为 231，不能另加 10。 |
| Scheduler 修前/修后 | before JSON 为 14 项中 4 失败；after JSON 为 4 文件、59 项全过。 |
| Config filename | JSON 为 3 文件、47 项全过。 |
| 桌面 unit | log 为 586 总计、565 pass、18 skipped、3 fail；3 个失败为 `python` ENOENT。 |
| daemon/remote 重测 | `desktop-daemon-retest.log` 为 41/41 pass；不能与初轮重叠项累加。 |
| Electron smoke | log 为 1/1 pass。 |
| 后端 feature + integration | 对应 log 分别 17 和 73 个通过点，共 90 个不同测试。 |
| 后端 queue/media 组合 | `chat-backend-tests-executed.log` 明确 91 passed。 |
| 首轮兼容环境整套 | `frontend-tests-compatible.log` 为 654 文件中 653 pass，9536 passed + 4 failed；与最终 9550 不冲突。 |

这些计数证明已运行的测试结果，不能外推为所有 Codex 页面、全部视觉状态、真实云语音与跨平台行为均已验收。
