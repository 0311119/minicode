import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Evidence-only: no product imports, browser, server, test rerun or file writes.
const auditRoot = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(auditRoot, "../..");
const productBaseline = "8e427803e6d45451e82cba0a01a826f83c85717f";
const preparationHead = "9fd937d091a3964339e205c9874a9d91819e55a7";
const git = args => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: 10000 }).trim();
const read = name => fs.readFileSync(path.resolve(auditRoot, name), "utf8");
const json = name => JSON.parse(read(name));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = name => sha(fs.readFileSync(path.resolve(auditRoot, name)));
const nonOutput = value => value.split("\n").filter(file => file && !file.startsWith("output/"));
assert.equal(process.cwd(), repo, "Run from the project directory");
assert.equal(git(["rev-parse", "--show-toplevel"]), repo);
assert.equal(git(["branch", "--show-current"]), "codex/local-issues-20261129");
git(["merge-base", "--is-ancestor", preparationHead, "HEAD"]);
assert.deepEqual(nonOutput(git(["diff", "--name-only", productBaseline, "--"])), []);
assert.deepEqual(nonOutput(git(["diff", "--cached", "--name-only", productBaseline, "--"])), []);
assert.deepEqual(nonOutput(git(["diff", "--name-only", preparationHead, "HEAD", "--"])), []);
assert.deepEqual(nonOutput(git(["ls-files", "--others", "--exclude-standard"])), []);

const entries = text => [...text.matchAll(/^- \[([ x])\] \[([A-Z0-9_-]+)\]/gm)]
  .map(match => ({ checked: match[1] === "x", id: match[2] }));
const historicalIds = new Set();
const ledgers = [
  ["../parity-audit-2026-11-25-33477ad/ISSUES.md", 405, "d731bf249fdfc6ebc58ee916d700b91db66802524d1b44b59b6d858e926488ca"],
  ["../parity-audit-2026-11-27-c40cbfc/ISSUES.md", 258, "971c10338cc46ced0ce802dbfc92d47be24a3e2c94860a40fe757b35b760e8d6"],
].map(([file, count, expected]) => {
  assert.equal(digest(file), expected, "Historical checklist changed");
  const items = entries(read(file));
  assert.equal(items.length, count);
  assert(items.every(item => item.checked));
  for (const item of items) { assert(!historicalIds.has(item.id)); historicalIds.add(item.id); }
  return { file, count, checked: count, sha256: expected };
});
const previousFile = "output/parity-audit-2026-11-30-continuation-8e427803/ISSUES.md";
assert.equal(sha(fs.readFileSync(path.join(repo, previousFile))),
  sha(execFileSync("git", ["show", `${preparationHead}:${previousFile}`], { cwd: repo })));
assert.equal(digest("../parity-audit-2026-11-30-continuation-8e427803/queue-browser.md"),
  "5a783d40449ba3ce9d3b08e6c1af801dfa8b8a035ed6d14a8fcccc4f3c2d9215");
const issueIds = [
  "FE-FILE-TREE-CREATE-NOT-OPENED", "BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY",
  "FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT", "AUDIT-VISUAL-STATE-PARITY",
  "AUDIT-USER-EDIT-ADMISSION", "AUDIT-QUEUED-EDIT-CANCEL", "AUDIT-PREDICTION-REPAIR-END-TO-END",
  "AUDIT-INSTRUCTIONS-MEMORY-TOOLS", "AUDIT-NATIVE-BROWSER-DESKTOP", "AUDIT-REAL-PERFORMANCE",
];
const issues = read("ISSUES.md"), items = entries(issues);
assert.deepEqual(items.map(item => item.id), issueIds);
assert(items.every(item => !item.checked));
assert.equal(new Set(issueIds).size, issueIds.length);
assert.deepEqual(issueIds.filter(id => historicalIds.has(id)), ["FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT"]);
assert(issueIds.every(id => entries(read("../parity-audit-2026-11-30-continuation-8e427803/ISSUES.md")).some(item => item.id === id)));
const followup = issues.split("## 旧问题补验（沿用原 ID）\n")[1]?.split("## 验收任务进度")[0];
for (const field of ["原问题与去重：", "位置与调用链：", "触发与实际行为：", "根因", "验收标准：", "验证方式与证据：", "证据限制：", "修复状态："]) {
  assert(followup?.includes(field), `Missing follow-up field: ${field}`);
}

function verifyRecords(records) {
  assert.equal(new Set(records.map(record => record.path)).size, records.length);
  for (const record of records) {
    const bytes = fs.readFileSync(record.path);
    assert.equal(bytes.length, record.bytes);
    assert.equal(sha(bytes), record.sha256, `Hash drift: ${record.path}`);
  }
  return records.length;
}
const evidenceManifest = json("EVIDENCE-MANIFEST.json");
const queueEvidenceFiles = [
  "queue-remaining.md", "queue-remaining/DEPENDENCIES.json", "queue-remaining/PLAN.md",
  ...["BUILD-PROCESS.json", "BUILD-RESULT.json", "BUILD.stderr.log", "BUILD.stdout.log",
    "DEPENDENCY-MODULES.json", "EXEC-SESSION.json", "POST-RUN-VERIFY.json", "PREFLIGHT.json",
    "PREPARED-SCRIPTS.json", "Q4/CLOSED.json", "Q4/FAILURE-STATE.json", "Q4/FAILURE.html",
    "Q4/FAILURE.txt", "Q4/PROCESSES-FINALLY.json", "Q4/PROCESSES.json", "Q4/REQUESTS.json",
    "Q4/RESULT.json", "Q4/STATES.json", "RUNNER-OUTPUT.txt", "SOURCE-MODULES.json", "SUMMARY.json"]
    .map(file => "queue-remaining/attempt-Z5nZba/" + file),
  "queue-remaining/build.mjs", "queue-remaining/entry.tsx", "queue-remaining/index.html", "queue-remaining/run.mjs",
];
const staticStageFiles = ["app-host-preparation.md", "tool-budget.md", "app-host-preparation/SOURCE-EVIDENCE.json",
  "app-host-preparation/owned_platform_policy.py", "app-host-preparation/platform-policy.plist"];
assert.equal(evidenceManifest.schema, 1);
assert.equal(evidenceManifest.date, "2026-12-01");
assert.equal(evidenceManifest.productBaseline, productBaseline);
assert.equal(evidenceManifest.executionHead, preparationHead);
assert.deepEqual(evidenceManifest.newDefectIds, []);
assert.equal(evidenceManifest.historicalFollowup, issueIds[2]);
assert.deepEqual(evidenceManifest.q4FrozenEvidenceFiles, queueEvidenceFiles);
assert.deepEqual(evidenceManifest.staticStageFiles, staticStageFiles);
assert.deepEqual(evidenceManifest.staticStageStatus, { executed: false, runnableDelivery: false, candidatesComplete: false });
assert.deepEqual(evidenceManifest.records.map(record => record.path).sort(),
  [...queueEvidenceFiles, ...staticStageFiles].map(file => path.resolve(auditRoot, file)).sort());
for (const record of evidenceManifest.records) {
  assert(path.isAbsolute(record.path));
  assert(record.path.startsWith(auditRoot + path.sep));
  assert(fs.lstatSync(record.path).isFile(), "Evidence record must be a regular non-symlink file");
}
const frozenEvidenceFiles = verifyRecords(evidenceManifest.records);
const queueBase = "queue-remaining/attempt-Z5nZba/";
const qjson = name => json(queueBase + name);
const prepared = qjson("PREPARED-SCRIPTS.json");
assert.equal(verifyRecords(prepared), 6);
assert.equal(digest("queue-remaining/PLAN.md"), "5930eb10e14009f03eecf30fe7f1eb8595af60b508ff14a181eb65b3c325b32a");
const built = qjson("BUILD-RESULT.json");
assert.equal(verifyRecords(built.sources), 401);
assert.equal(verifyRecords(built.dependencies), 5165);
assert.equal(verifyRecords(json("queue-remaining/DEPENDENCIES.json").files), 13);
assert(!built.sources.some(record => record.path === path.join(repo, "frontend/src.v2/App.tsx")));
const buildProcess = qjson("BUILD-PROCESS.json");
assert.equal(buildProcess.outcome.code, 0);
assert.equal(buildProcess.outcome.signal, null);
assert.equal(buildProcess.timedOut, false);
assert.equal(buildProcess.signalled, null);
assert.equal(buildProcess.spawnError, null);
assert.deepEqual(buildProcess.residuals, []);
const summary = qjson("SUMMARY.json"), result = qjson("Q4/RESULT.json");
assert.deepEqual(summary.planned, ["Q4", "Q5", "Q6-same", "Q6-other"]);
assert.deepEqual(summary.executed.map(item => item.scenario), ["Q4"]);
assert.deepEqual(summary.notExecuted, ["Q5", "Q6-same", "Q6-other"]);
for (const name of summary.notExecuted) assert(!fs.existsSync(path.resolve(auditRoot, queueBase, name)));
assert.equal(result.completed, false);
assert.equal(result.sceneAssertionsPassed, false);
assert.equal(result.cleanupFailed, false);
assert.match(result.failure, /Synchronous boolean state wait exceeded 8000ms/);
assert.deepEqual(result.errors, []);
assert.deepEqual(result.websocketAttempts, []);
const states = qjson("Q4/STATES.json"), failure = qjson("Q4/FAILURE-STATE.json");
assert.equal(states.length, 5);
assert.deepEqual(states.map(state => state.stage), ["initial-fixtures", "editing-from-real-menu", "real-Escape-add-held",
  "real-switch-restores-B-before-input", "trusted-B-input-before-late-A-result"]);
assert.deepEqual(states.map(state => state.commands.length), [0, 1, 2, 2, 2]);
const initial = states[0], beforeLate = states.at(-1);
assert.equal(beforeLate.held, 1);
assert.equal(failure.owner, "queue-remaining-b");
assert.equal(failure.workspaceRoot, "/queue-remaining-fixture/b");
assert.deepEqual(failure.live, beforeLate.live);
assert.deepEqual(failure.ownerB, failure.live);
assert.deepEqual(failure.cachedA, failure.ownerA);
assert.deepEqual(failure.commentsB, beforeLate.commentsB);
assert.deepEqual(failure.hidden, initial.hidden);
assert(failure.live.draft.includes("B_NEW_TYPED_DURING_A_CANCEL"));
assert.equal(failure.ownerA.draft, "ORIGINAL_QUEUED_MESSAGE");
assert.deepEqual(failure.ownerA.richDraft, states[2].ownerA.richDraft);
assert.equal(failure.ownerA.queuedEdit.completed, true);
assert.equal(Object.hasOwn(beforeLate.ownerA.queuedEdit, "completed"), false);
const withoutCompleted = draft => {
  const copy = structuredClone(draft);
  if (copy.queuedEdit) delete copy.queuedEdit.completed;
  return copy;
};
assert.deepEqual(withoutCompleted(failure.ownerA), withoutCompleted(beforeLate.ownerA));
const backup = failure.ownerA.queuedEdit.backup;
assert.deepEqual(backup, initial.ownerA);
assert.deepEqual(failure.ownerA.queuedEdit.backupDiffComments, initial.commentsA.comments);
assert.deepEqual(failure.commentsA.comments, []);
assert.equal(failure.identities.originalStable, true);
assert.equal(failure.identities.checkpointRichStable, true);
assert.equal(failure.identities.checkpointAttachmentsStable, true);
assert.equal(failure.identities.checkpointQuoteStable, true);
assert.equal(backup.attachments[0].localFile.text, "backup-file protected bytes");
assert.equal(failure.ownerB.attachments[0].localFile.text, "b-file protected bytes");
assert.equal(failure.hidden.attachments[0].localFile.text, "hidden-file protected bytes");
assert.deepEqual(failure.commands.map(command => command.type),
  ["user_message.queue.cancel", "user_message.queue.add", "user_message.queue.reorder"]);
assert.equal(new Set(failure.commands.map(command => command.client_command_id)).size, 3);
assert(failure.commands.every(command => command.conversation_id === "queue-remaining-a"));
assert.equal(failure.results.length, 3);
for (const command of failure.commands) {
  const response = failure.results.find(item => item.clientCommandId === command.client_command_id);
  assert(response);
  assert.equal(response.command, command.type);
  assert.equal(response.resolved, true);
  assert.equal(response.kind, "acceptance");
  assert.equal(response.frame.type, "command.result");
  assert.equal(response.frame.command, command.type);
  assert.equal(response.frame.client_command_id, command.client_command_id);
  assert.equal(response.frame.level, "success");
  assert.equal(response.frame.data.conversation_id, "queue-remaining-a");
  const acceptedField = { "user_message.queue.cancel": "cancelled", "user_message.queue.add": "queued",
    "user_message.queue.reorder": "reordered" }[command.type];
  assert.equal(response.frame.data[acceptedField], true);
  const matchingFrames = failure.frames.filter(entry => entry.frame?.client_command_id === command.client_command_id);
  assert.equal(matchingFrames.length, 1);
  assert.deepEqual(matchingFrames[0], { frame: response.frame, resolved: true, kind: "acceptance" });
}
assert.equal(failure.held, 0);
assert.deepEqual(failure.unresolvedKnownQueueCommands, []);
assert.deepEqual(failure.boundaryErrors, []);
const queueIds = ["queue-answer-before", "queue-answer-target", "queue-answer-after"];
assert.deepEqual(failure.queue, initial.queue);
assert.deepEqual(failure.queue.map(message => message.queueMessageId), queueIds);
assert.equal(failure.queue[1].content, "ORIGINAL_QUEUED_MESSAGE");
assert.equal(failure.queue[1].backendContent, "ORIGINAL_SERIALIZED_QUEUE_MESSAGE");
const queueProjection = messages => messages.filter(message => message.role === "user" && message.queueState === "queued")
  .sort((left, right) => left.queuePosition - right.queuePosition).map(message => ({ id: message.id,
    queueMessageId: message.queueMessageId, queuePosition: message.queuePosition, content: message.content,
    backendContent: message.backendContent ?? message.content, attachmentRefs: message.attachmentRefs ?? [],
    contextRefs: message.contextRefs ?? [], quotedMessage: message.quotedMessage ?? null }));
assert.deepEqual(queueProjection(failure.messagesA), queueProjection(initial.messagesA));
assert.equal(result.inputs.length, 7);
assert(result.inputs.every(event => event.isTrusted));
assert(result.inputs.some(event => event.type === "keydown" && event.key === "Escape"));
assert(result.inputs.some(event => event.type === "beforeinput" && event.inputType === "insertText"));
assert(result.inputs.some(event => event.type === "input"));
assert.equal(result.requests.length, 24);
assert.equal(result.requests.filter(request => request.boundary === "owned-static").length, 22);
assert.deepEqual(result.requests.filter(request => request.boundary === "declared-memory-api").map(request => request.url).sort(),
  ["https://queue-remaining-api.invalid/api/llm/draft-selection?workspace_root=", "https://queue-remaining-api.invalid/api/official-agents"].sort());
assert(result.requests.every(request => request.method === "GET" && request.boundary !== "aborted"));
assert.deepEqual(result.teardown, { held: 0, unresolvedKnownQueueCommands: [], boundaryErrors: [], teardownResults: [] });
const closed = qjson("Q4/CLOSED.json");
assert.equal(closed.contextReturned, true);
assert.equal(closed.closeError, null);
for (const key of ["observedResiduals", "signalled", "signalErrors", "remaining"]) assert.deepEqual(closed[key], []);
const browserIdentities = closed.recorded.filter(record => record.command === built.pre.executable || record.command.startsWith(built.pre.executable + " "));
assert.equal(browserIdentities.length, 4);
assert.equal(new Set(browserIdentities.map(record => record.pid)).size, 4);
const session = qjson("EXEC-SESSION.json");
assert.equal(session.sessionId, 34424);
assert.equal(session.exitCode, 1);
assert.equal(session.cwd, repo);
const preflight = qjson("PREFLIGHT.json"), postRun = qjson("POST-RUN-VERIFY.json");
assert.equal(preflight.repo, repo);
assert.equal(preflight.head, preparationHead);
assert.equal(preflight.preparationHead, preparationHead);
assert.equal(preflight.branch, "codex/local-issues-20261129");
assert.equal(preflight.productBaseline, productBaseline);
assert.equal(preflight.staged, "");
assert.equal(postRun.postRunVerified, true);
assert.deepEqual(postRun.preflight, { head: preparationHead, branch: "codex/local-issues-20261129", productBaseline, staged: "" });
assert.deepEqual(postRun.manifestCounts, { prepared: 6, source: 401, dependency: 5165, fixed: 13 });
assert.equal(postRun.browserIdentityCount, 4);
assert.deepEqual([...postRun.browserPids].sort(), browserIdentities.map(record => record.pid).sort());
assert.deepEqual(postRun.independentLiveResiduals, []);

const configCandidateFiles = ["SOURCE-MANIFEST.json", "RUNTIME-MANIFEST.json", "entry.sh", "copier.mjs", "runner.mjs", "io_fence.py"];
assert.deepEqual(fs.readdirSync(path.resolve(auditRoot, "app-host-preparation/config-preflight")).sort(), configCandidateFiles.sort());
assert.deepEqual(fs.readdirSync(path.resolve(auditRoot, "app-host-preparation")).sort(),
  ["SOURCE-EVIDENCE.json", "config-preflight", "owned_platform_policy.py", "platform-policy.plist"].sort());
assert.deepEqual(fs.readdirSync(path.resolve(auditRoot, "tool-budget")).sort(), ["exercise.py", "mcp_fixture.py", "run.py"]);
const initialConfigEvidence = json("app-host-preparation/SOURCE-EVIDENCE.json");
assert.equal(initialConfigEvidence.checkedHead, preparationHead);
assert.equal(initialConfigEvidence.businessBaseline, productBaseline);
assert.equal(initialConfigEvidence.dynamicRunsExecuted, 0);
for (const record of initialConfigEvidence.sourceFiles) {
  assert.equal(sha(fs.readFileSync(path.join(repo, record.file))), record.sha256);
}
for (const record of initialConfigEvidence.oldFrozenFiles) {
  assert.equal(sha(fs.readFileSync(path.join(repo, record.file))), record.sha256);
}

const reports = ["ISSUES.md", "queue-remaining.md", "queue-remaining/PLAN.md", "app-host-preparation.md", "tool-budget.md"];
let checkedLocalLinks = 0;
for (const relative of reports) {
  const file = path.resolve(auditRoot, relative);
  for (const match of fs.readFileSync(file, "utf8").matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    let target = match[1].replace(/^<|>$/g, "").split("#")[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const lineMatch = target.match(/:(\d+)$/);
    if (lineMatch) target = target.slice(0, -lineMatch[0].length);
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    assert(fs.existsSync(resolved), `Missing local link: ${match[1]}`);
    if (lineMatch) assert(Number(lineMatch[1]) >= 1 && Number(lineMatch[1]) <= fs.readFileSync(resolved, "utf8").split("\n").length);
    checkedLocalLinks++;
  }
}
console.log(JSON.stringify({ evidenceOnly: true, repository: repo, branch: git(["branch", "--show-current"]),
  head: git(["rev-parse", "HEAD"]), productBaseline, ledgers, inheritedDefects: issueIds.slice(0, 2),
  historicalFollowup: issueIds[2], newDefectIds: [], unclosedAcceptanceGroups: 7,
  queue: { scenesExecuted: ["Q4"], completed: false, ABackupRestored: false, BLivePreserved: true,
    backupStillNested: true, publicResultsResolved: 3, contexts: 1, buildWorkers: 1, browserIdentities: 4,
    notExecuted: summary.notExecuted, sourceFiles: built.sources.length, dependencyFiles: built.dependencies.length },
  frozenEvidenceFiles, q4FrozenEvidenceFiles: queueEvidenceFiles.length, staticStageFiles: staticStageFiles.length,
  staticStages: { reportScope: "static-only; incomplete candidates; no execution claimed", runnableDelivery: false,
    configCandidateFilesPresent: 6, toolBudgetCandidateFilesPresent: 3, attemptDirectoriesPresent: 0 },
  reports: reports.length, checkedLocalLinks }, null, 2));
