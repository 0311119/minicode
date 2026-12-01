# Terminal provider failure metadata audit — 2026-12-01

## Result and scope

Fixed a real frontend data loss: a zero-token provider failure displayed internal `api_error` instead of its original `HTTP 429: Controlled provider remained rate-limited` text. The strict original terminal notice assertion now passes in a production Electron renderer with the real backend and controlled loopback provider. The same one-notice text survives a renderer reload into durable backend history.

This is a focused terminal/reconnect verification, not a passing result for the entire UI audit. The original full script next fails its independent global `getByText("处理失败", exact: true).count() === 0` assertion. The visible occurrence is the process-summary `role=status`, not a second provider alert. The main audit script was not changed for this diagnosis or fix.

Build baseline: `8fa967bfc6ea5ff7da6caadc4f9562726816edbb` plus this batch's `stores/chat-slice.ts` change; it includes other agents' Monaco code-action, empty filtered diff and incremental apply_patch preview commits. Later parallel editor modifications were not rebuilt or touched by this agent.

## Proven event chain

1. Provider fails after six HTTP 429 attempts. Wire `error` carries the original HTTP 429 text and `recoverable=true` for the exact conversation/message/turn.
2. `chatStreamEvents.ts` remembers that text for the later authoritative `done`.
3. `agent.run.completed` arrives before `done`. `runtimeEvents.ts` seals the assistant with internal `error=api_error`.
4. `done` has all-zero usage, so `usageFromDoneEvent` returns undefined. It correctly passes the remembered original failure into `finishStreaming`.
5. `chat-slice.ts` previously allowed a sealed exact message's metadata update only with `messageId && usage`. No usage meant the ordinary sealed-message guard skipped the update. Failure text, recoverability and duration stayed at the earlier placeholder values.
6. The fix changes that metadata gate to exact `messageId`, preserving existing usage through `usage ?? message.usage`. Existing message/turn validation precedes this call. No terminal blocks or completion timestamp are rebuilt by this metadata path.

Backend agent independently confirmed durable history already stores the original failure (`agent_runner.py` record_error/terminal write; `turn_state.py` and `transcriptHydration.ts` preserve it). No backend change was needed.

The previous full run also sent an explicit C→A switch several seconds later. A new instrumented run reproduced the failure without that switch: therefore it was not the cause of lost error text. The trace recorded unrelated trusted header clicks during its wait. No automatic switch defect is claimed from that earlier run.

## Changes and verification

Only product/test files in this batch:
- `frontend/src.v2/stores/chat-slice.ts`: exact sealed terminal metadata update accepts absent usage and retains prior usage.
- `frontend/src.v2/chat/providerReconnect.chain.test.tsx`: production event order across active, cached background, side-chat and newer-turn owners; wrong-turn rejection; old completion does not stop a newer turn; exact text/duration/recoverability; existing usage/blocks/completedAt retained; empty metadata replay; hydration and one alert; zero-token authoritative success clears sealed failed/partial failures.

Negative run: `terminal-metadata-before.json` — 5 passed, 3 newly added regressions failed on the missing original error/duration.

After fix: `terminal-metadata-after.json` — 191/191 passed across providerReconnect, chatStreamEvents, runtimeEvents, CacheUsage, idleOwnershipRecovery and historyProjection. Further side-chat and zero-token-success cases: `terminal-metadata-owner-success.json` — 11/11 in providerReconnect. These overlap; do not add their totals. `git diff --check` passed. Build: `terminal-metadata-build.log`, successful.

Actual app evidence: `terminal-metadata-final/receipt.json` has `success=true`, 3 reconnect attempts, 6 terminal attempts and no page errors. `terminal-live-trace.json` preserves live store/message and notice observations. `wire.json` records actual events. Screenshots `06-actual-terminal-model-failure.png` and `07-terminal-reload-restores-real-failure.png` were visually inspected: one original HTTP 429 notice before/after reload, no internal api_error text. The terminal-only output harness separately records the unresolved summary assertion in `separate-process-summary-boundary.json` and keeps the original raw-error match strict.

All launched processes exited. Final run `cleanup.json` identifies its exact removed mkdtemp profile/workspace. An earlier successful reload verification hit a Playwright close-time `No dialog is showing` race; its own exact profile/workspace were identified from desktop.log/wire and manually cleaned, with a cleanup receipt. The final run waits for committed drafts before reload/close and exits 0.

## Separate process-summary parity finding

Local `AgentProcessSummary.tsx:44` explicitly introduces `failed`/`partial` labels, including exact `处理失败` for sub-second duration. The real terminal screenshot contains that status above the sole notice. Source renderer chain: packaged `720744.158c9ed7b0.js` module `bFcv` calls `XSEO.c` for its worked-for item; `932725.ed2c28c38c.js` and `152406.63b45fc547.js` implement `XSEO`. Its switch supports `loading`, `unknown`, `paused`, `working`, `worked`, `stopped`, with `Worked for {time}` / `You stopped` / `You stopped after {time}`; there is no failed/partial label in that renderer. Those chunks have no matching formatted readable counterpart in the supplied readable directory. The initial narrow fix left the status mapping unresolved. The read-only follow-up below closes that evidence gap and confirms the local failure-summary wording is a source-parity deviation. No main-script assertion was weakened and no process-summary product code was changed.


### Read-only follow-up: FE-PROCESS-FAILURE-SUMMARY-PARITY confirmed

The upstream failure-to-summary mapping is now traced, beyond merely observing that XSEO has no failed label:

1. `readable/739301.37a39f26d6.js:39611`, module `C4Sc.WW`, maps both source turn `completed` **and `failed`** to presentation status `complete`. `interrupted` maps to `cancelled`; `inProgress` maps to `in_progress`.
2. `AqC0.fW` in the same readable file, lines 39996–40008, calls that mapper as `eQ = $.WW(eI.status)`, then constructs the worked-for item via `G9sS.f`. If a completed/failed turn has an assistant answer and prior work, it receives the existing `workStartedAtMs` and `finalAssistantStartedAtMs`. With no assistant answer, the insertion search returns `-1` and no worked-for item is inserted. Missing work/timing also yields no fabricated failure status.
3. `G9sS.f` at readable line 41216 has exact outcomes: cancelled → `unknown`; valid completed timestamp → `worked`; still in_progress with no end timestamp → `working`; otherwise null. There is no failed state. Thus a failed turn with an eligible final assistant/work interval uses `worked`, not `stopped`.
4. In packaged `413566.34706e9cd0.js` (no readable counterpart), the ordinary local turn parent derives `eN = sleepTurn ? null : C.durationMs ?? null` and passes it as `workedDurationMs`. Its explicit stopped override `sH` requires all of: not a special terminal/activity-summary override, not Aeon, `mcpTurn.status === "interrupted"`, and `interruptedByThisClient`. This branch cannot match a provider-failed turn. It selects `lH = activitySummaryWithoutAssistant ?? sH ?? find(worked-for) ?? null`, and passes `workedForItem: lH` plus `workedDurationMs` to `tZ → BpQb`.
5. `tZ` preserves the worked-for item for a single transcript segment. Closed multiple segments produce `worked` (open segments produce `working`); it also does not invent a failed label. `BpQb` forwards the summary data to `bFcv` in packaged `720744.158c9ed7b0.js`.
6. `bFcv` chooses XSEO when a worked-for item exists; otherwise a valid duration renders `localConversation.workedFor` / `Worked for {time}`. Without either it uses previous-message count. Whether that disclosure is shown depends on actual activity units/collapse rules, so the failure-only case may have no summary. None of these routes substitutes a failure-status label.
7. `XSEO.c` in packaged `932725.ed2c28c38c.js` (duplicated in `152406.63b45fc547.js`) renders `worked` as `localConversation.workedFor.v2` / `Worked for {time}`. Only `stopped` renders `You stopped` / `You stopped after {time}`.
8. Failure content is separate: `AqC0` at readable line 39835 emits a `system-error` item with the actual error and guided diagnostics when the source turn failed. The summary does not replace or duplicate that notice.

Conclusion: MiniCode's unconditional `failed → 处理失败` / `partial → 处理未完成` branches in `AgentProcessSummary.tsx` are not the source worked-for behavior. For the confirmed provider-failed case, the expected summary is ordinary worked-duration/activity disclosure when source eligibility allows one, or no summary; `stopped` requires the source interruption conditions above. This confirms the parity issue but does not prescribe deleting every status summary or blindly converting all local `partial` states, which require mapping their distinct causes. The main audit's next exact-text failure remains a real open issue. This follow-up made no product or audit-script changes and started no processes.
