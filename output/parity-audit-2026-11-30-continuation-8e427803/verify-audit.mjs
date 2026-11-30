import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Read-only validation of the audit bundle; it neither runs product tests nor writes files.
const auditRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(auditRoot, "../..");
const sourceBaseline = "8e427803e6d45451e82cba0a01a826f83c85717f";
const git = args => execFileSync("git", args, { cwd: repositoryRoot, encoding: "utf8" }).trim();
const read = relative => fs.readFileSync(path.resolve(auditRoot, relative), "utf8");
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const branch = git(["branch", "--show-current"]);
assert.equal(git(["rev-parse", "--show-toplevel"]), repositoryRoot);
assert.equal(branch, "codex/local-issues-20261129");
const sourceChanges = git(["diff", "--name-only", sourceBaseline, "--"])
  .split("\n").filter(file => file && !file.startsWith("output/"));
const committedSourceChanges = git(["diff", "--name-only", sourceBaseline, "HEAD", "--"])
  .split("\n").filter(file => file && !file.startsWith("output/"));
const stagedSourceChanges = git(["diff", "--cached", "--name-only", sourceBaseline, "--"])
  .split("\n").filter(file => file && !file.startsWith("output/"));
const untrackedSource = git(["ls-files", "--others", "--exclude-standard"])
  .split("\n").filter(file => file && !file.startsWith("output/"));
assert.deepEqual(sourceChanges, [], "Business or unrelated tracked files changed from the source baseline");
assert.deepEqual(committedSourceChanges, [], "Committed business files changed from the source baseline");
assert.deepEqual(stagedSourceChanges, [], "Staged business files changed from the source baseline");
assert.deepEqual(untrackedSource, [], "Untracked files outside the audit output require review");

const ledgerSpecs = [
  ["../parity-audit-2026-11-25-33477ad/ISSUES.md", 405, "d731bf249fdfc6ebc58ee916d700b91db66802524d1b44b59b6d858e926488ca"],
  ["../parity-audit-2026-11-27-c40cbfc/ISSUES.md", 258, "971c10338cc46ced0ce802dbfc92d47be24a3e2c94860a40fe757b35b760e8d6"],
];
const entries = text => [...text.matchAll(/^- \[([ x])\] \[([A-Z0-9_-]+)\]/gm)]
  .map(match => ({ checked: match[1] === "x", id: match[2] }));
const historicalIds = new Set();
const ledgers = ledgerSpecs.map(([relative, count, expectedHash]) => {
  const file = path.resolve(auditRoot, relative);
  const sha256 = digest(file);
  assert.equal(sha256, expectedHash, `Historical ledger changed: ${relative}`);
  const items = entries(fs.readFileSync(file, "utf8"));
  assert.equal(items.length, count);
  assert.equal(new Set(items.map(item => item.id)).size, count);
  assert.ok(items.every(item => item.checked));
  for (const item of items) {
    assert.ok(!historicalIds.has(item.id), `Duplicate historical ID: ${item.id}`);
    historicalIds.add(item.id);
  }
  return { file: relative, count, checked: count, sha256 };
});

const issues = read("ISSUES.md");
const confirmedSection = issues.split("## 已确认问题\n")[1]?.split("## 本批验证\n")[0];
const acceptanceSection = issues.split("## 未完成验收（非已确认缺陷）\n")[1];
const followupSection = issues.split("## 旧问题复验补充（保留原 ID）\n")[1]?.split("## 未完成验收（非已确认缺陷）\n")[0];
assert.ok(confirmedSection && acceptanceSection);
assert.ok(followupSection);
const confirmed = entries(confirmedSection);
const acceptance = entries(acceptanceSection);
assert.deepEqual(confirmed.map(item => item.id), [
  "FE-FILE-TREE-CREATE-NOT-OPENED",
  "BE-TYPED-TOOL-IMAGES-BYPASS-MEDIA-SIZE-RECOVERY",
]);
assert.equal(acceptance.length, 7);
assert.ok(acceptance.every(item => item.id.startsWith("AUDIT-")));
const currentIds = [...confirmed, ...acceptance].map(item => item.id);
assert.equal(new Set(currentIds).size, currentIds.length);
assert.ok(currentIds.every(id => !historicalIds.has(id)));
const followups = entries(followupSection);
assert.deepEqual(followups.map(item => item.id), ["FE-QUEUE-EDIT-CANCEL-ACK-OVERWRITES-NEW-DRAFT"]);
assert.ok(followups.every(item => !item.checked && historicalIds.has(item.id)));
for (const required of ["原问题与去重：", "位置与调用链：", "触发与实际行为：", "根因", "验收标准：", "验证方式与证据：", "证据限制：", "修复状态："]) {
  assert.ok(followupSection.includes(required), `Missing historical follow-up field: ${required}`);
}
for (const section of confirmedSection.split(/(?=^- \[[ x]\] \[)/m).slice(1)) {
  for (const required of ["位置：", "触发", "验收标准：", "验证方式：", "修复状态："]) {
    assert.ok(section.includes(required), `Missing issue field: ${required}`);
  }
  assert.ok(section.includes("根因") || section.includes("实际／预期"));
  assert.match(section, /^- \[[ x]\] \[[A-Z0-9_-]+\] \[P[0-3]\]/);
}
for (const section of acceptanceSection.split(/(?=^- \[[ x]\] \[)/m).slice(1)) {
  for (const required of ["位置与入口：", "证据缺口与进展：", "验收标准：", "验证方式：", "认领状态："]) {
    assert.ok(section.includes(required), `Missing acceptance field: ${required}`);
  }
}

const reports = ["ISSUES.md", "frontend.md", "backend.md", "coverage.md", "user-edit.md", "prediction.md", "harness.md", "desktop.md", "queue-browser.md", "prediction-app.md", "memory-instructions.md"];
let checkedLocalLinks = 0;
for (const relative of reports) {
  const document = path.resolve(auditRoot, relative);
  const markdown = fs.readFileSync(document, "utf8");
  for (const match of markdown.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    let target = match[1].replace(/^<|>$/g, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("/")) continue;
    target = target.split("#")[0];
    if (!target) continue;
    const lineMatch = target.match(/:(\d+)$/);
    const line = lineMatch ? Number(lineMatch[1]) : undefined;
    if (lineMatch) target = target.slice(0, -lineMatch[0].length);
    const file = path.resolve(path.dirname(document), decodeURIComponent(target));
    assert.ok(fs.existsSync(file), `Missing local link in ${relative}: ${match[1]}`);
    if (line !== undefined) {
      assert.ok(line >= 1 && line <= fs.readFileSync(file, "utf8").split("\n").length,
        `Out-of-range source line in ${relative}: ${match[1]}`);
    }
    checkedLocalLinks++;
  }
}

const jsonTestSpecs = [
  ["frontend/existing-results.json", 40],
  ["frontend/existing-win32-results.json", 36],
  ["frontend/create-results-run03.json", 4],
  ["user-edit/FINAL-RESULTS.json", 61],
];
const jsonTests = jsonTestSpecs.map(([file, total]) => {
  const data = JSON.parse(read(file));
  assert.equal(data.numTotalTests, total);
  assert.equal(data.numPassedTests, total);
  assert.equal(data.numFailedTests, 0);
  assert.equal(data.numPendingTests, 0);
  assert.equal(data.success, true);
  return { file, total, passed: total, failed: 0 };
});
const xmlTestSpecs = [
  ["backend/pytest-validated.xml", 69],
  ["backend/pytest-media-recovery.xml", 2],
  ["harness/pytest-auto-recovery-verified.xml", 2],
];
const xmlTests = xmlTestSpecs.map(([file, total]) => {
  const suite = read(file).match(/<testsuite\s+[^>]*>/)?.[0];
  assert.ok(suite);
  const attributes = Object.fromEntries([...suite.matchAll(/([a-z]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
  assert.equal(Number(attributes.tests), total);
  for (const attribute of ["errors", "failures", "skipped"]) assert.equal(Number(attributes[attribute]), 0);
  return { file, total, errors: 0, failures: 0, skipped: 0 };
});
const desktopOutput = read("desktop/TEST-RESULT.txt");
assert.match(desktopOutput, /ℹ tests 27\n/);
assert.match(desktopOutput, /ℹ pass 27\n/);
assert.match(desktopOutput, /ℹ fail 0\n/);
const build = JSON.parse(read("BUILD-VERIFICATION.json"));
for (const item of ["frontendBuild", "bundleBudget", "uiDebt"]) assert.equal(build[item].exitCode, 0);
const pngVerification = JSON.parse(read("harness/png-wire-verification.json"));
assert.equal(pngVerification.ownedPng.verified, true);
assert.equal(pngVerification.typedCanonicalMatchesRejectedFunctionOutput, true);
assert.equal(pngVerification.allRejectedAndCanonicalImagesMatchOwnedPng, true);
assert.equal(pngVerification.ordinaryRetryImageCount, 0);
const ownedPng = path.resolve(auditRoot, "harness/auto-recovery-tests-04/test_observe_full_automatic_me1/owned.png");
assert.equal(digest(ownedPng), pngVerification.ownedPng.sha256);
const imageBlocks = value => Array.isArray(value) ? value.flatMap(imageBlocks)
  : value && typeof value === "object" ? [
    ...(value.type === "input_image" ? [value] : []), ...Object.values(value).flatMap(imageBlocks),
  ] : [];
const recoveryEvidence = "harness/auto-recovery-tests-04/";
const typedWire = JSON.parse(read(`${recoveryEvidence}test_observe_full_automatic_me0/wire/request-2.body`));
const ordinaryWire = JSON.parse(read(`${recoveryEvidence}test_observe_full_automatic_me1/wire/request-2.body`));
const ordinaryRetry = JSON.parse(read(`${recoveryEvidence}test_observe_full_automatic_me1/wire/request-3.body`));
const typedSnapshot = JSON.parse(read(`${recoveryEvidence}test_observe_full_automatic_me0/snapshot.json`));
const ownedBytes = fs.readFileSync(ownedPng);
for (const evidence of [typedWire, ordinaryWire, typedSnapshot]) {
  const blocks = imageBlocks(evidence);
  assert.equal(blocks.length, 1);
  assert.ok(Buffer.from(blocks[0].image_url.split(",")[1], "base64").equals(ownedBytes));
}
assert.equal(imageBlocks(ordinaryRetry).length, 0);
const ordinaryResult = ordinaryRetry.input.find(item => item.type === "function_call_output" && item.call_id === "media-read");
assert.ok(ordinaryResult && String(ordinaryResult.output).includes("media-size recovery"));
const typedResult = typedWire.input.find(item => item.type === "function_call_output" && item.call_id === "media-cell");
const canonicalResult = typedSnapshot.history.find(item => item.tool_call_id === "media-cell");
assert.ok(typedResult && canonicalResult);
assert.deepEqual(typedResult.output, canonicalResult.code_mode_output);

// Check saved browser states and public frames directly; the async wait helper
// is NOT used as evidence that its requested predicate ever became true.
const json = file => JSON.parse(read(file));
const queueBase = "queue-browser/attempt-AYo6BQ/";
const queueSummary = json(queueBase + "SUMMARY.json");
assert.deepEqual(queueSummary.executed.map(item => item.scenario), ["Q1", "Q2", "Q3"]);
assert.deepEqual(queueSummary.executed.map(item => item.completed), [true, true, false]);
const queueNotExecuted = ["Q4", "Q5", "Q6-same", "Q6-other"];
for (const name of queueNotExecuted) assert.ok(!fs.existsSync(path.resolve(auditRoot, queueBase, name)));
const queueRuns = queueSummary.executed.map((item, index) => {
  const states = json(queueBase + item.scenario + "/STATES.json");
  const result = json(queueBase + item.scenario + "/RESULT.json");
  const closed = json(queueBase + item.scenario + "/CLOSED.json");
  assert.equal(states.length, [5, 8, 7][index]);
  assert.equal(result.completed, item.completed);
  assert.deepEqual(result.errors, []);
  assert.equal(result.teardown.held, 0);
  assert.deepEqual(result.teardown.boundaryErrors, []);
  assert.deepEqual(result.teardown.teardownFrames, []);
  assert.equal(closed.contextReturned, true);
  assert.equal(closed.closeError, null);
  assert.deepEqual(closed.remaining, []);
  assert.deepEqual(closed.signalled, []);
  assert.ok(result.inputs.some(event => event.type === "keydown" && event.key === "Escape" && event.isTrusted));
  assert.ok(result.requests.every(request => request.method === "GET" && request.boundary !== "aborted"));
  const last = states.at(-1);
  const commands = last.commands;
  assert.equal(commands.length, [3, 3, 4][index]);
  assert.equal(new Set(commands.map(command => command.client_command_id)).size, commands.length);
  assert.ok(commands.every(command => ["user_message.queue.cancel", "user_message.queue.add", "user_message.queue.reorder"].includes(command.type)));
  assert.ok(commands.every(command => command.conversation_id === "queue-continuation-a"));
  assert.deepEqual(last.queue.map(message => message.queueMessageId), ["queue-answer-before", "queue-answer-target", "queue-answer-after"]);
  assert.equal(last.queue[1].backendContent, "ORIGINAL_SERIALIZED_QUEUE_MESSAGE");
  assert.equal(last.frames.length, [10, 10, 11][index]);
  assert.deepEqual(last.awaitingQueueCommands, []);
  assert.equal(last.live.queuedEdit, null);
  assert.deepEqual(last.live.richDraft, states[0].live.richDraft);
  assert.equal(last.live.attachments[0].localFile.bytes, "backup-file protected bytes");
  assert.equal(last.ownerB.attachments[0].localFile.bytes, "b-file protected bytes");
  assert.equal(last.hidden.attachments[0].localFile.bytes, "hidden-file protected bytes");
  if (item.scenario === "Q2") {
    const newInput = states.find(state => state.stage === "trusted-new-input-during-hold");
    const accepted = states.find(state => state.stage === "accepted-keeps-successor");
    const postAck = states.find(state => state.stage === "post-ack-Escape-no-op");
    assert.equal(accepted.live.queuedEdit.completed, true);
    for (const state of [accepted, postAck]) {
      assert.ok(state.live.draft.includes("NEW_TYPED_WHILE_CANCEL_PENDING"));
      assert.deepEqual(state.live.richDraft, newInput.live.richDraft);
      assert.deepEqual(state.cachedA.richDraft, state.live.richDraft);
    }
    // ProseMirror handles the trusted Backspace key itself; the saved trace
    // does not contain a native deleteContentBackward input event.
    assert.ok(result.inputs.some(event => event.type === "keydown" && event.key === "Backspace" && event.isTrusted));
  }
  if (item.scenario === "Q3") {
    const newInput = states.find(state => state.stage === "trusted-new-input-during-hold");
    for (const stage of ["trusted-new-input-during-hold", "add-rejected-keeps-new-input", "real-Escape-successful-retry-held"]) {
      const state = states.find(state => state.stage === stage);
      assert.equal(state.live.draft, "NEW_TYPED_WHILE_CANCEL_PENDING");
      assert.deepEqual(state.live.richDraft, newInput.live.richDraft);
      assert.deepEqual(state.live.richDraft.selection, { start: 30, end: 30, composing: false });
      assert.equal(Object.hasOwn(state.live.queuedEdit, "completed"), false);
    }
    assert.ok(newInput.ui.inputEvents.some(event => event.type === "beforeinput" && event.inputType === "insertText" && event.isTrusted));
    assert.ok(!result.inputs.some(event => /delete/.test(event.inputType || "")));
    const adds = commands.filter(command => command.type === "user_message.queue.add");
    assert.equal(adds.length, 2);
    assert.notEqual(adds[0].client_command_id, adds[1].client_command_id);
    assert.ok(adds.every(command => command.content === "ORIGINAL_SERIALIZED_QUEUE_MESSAGE"));
    const results = last.frames.filter(item => item.frame).map(item => item.frame);
    assert.ok(results.some(frame => frame.client_command_id === adds[0].client_command_id && frame.level === "error" && frame.data.queued === false));
    assert.ok(results.some(frame => frame.client_command_id === adds[1].client_command_id && frame.level === "success" && frame.data.queued === true));
    assert.equal(commands.filter(command => command.type === "user_message.queue.reorder").length, 1);
    const failure = json(queueBase + "Q3/FAILURE-STATE.json");
    for (const state of [last, failure]) {
      assert.equal(state.live.draft, "**BACKUP_UNSENT_DRAFT**");
      assert.equal(state.live.queuedEdit, null);
      assert.equal(state.cachedA.draft, state.live.draft);
      assert.deepEqual(state.cachedA.richDraft, state.live.richDraft);
      assert.deepEqual(state.live.richDraft.selection, { start: 21, end: 21, composing: false });
      assert.equal(state.identities.checkpointRichStable, false);
    }
  }
  return { scenario: item.scenario, completed: result.completed, states: states.length,
    queueCommands: commands.length, publicFrames: last.frames.length, contextClosed: true };
});
const sourceModules = json(queueBase + "SOURCE-MODULES.json");
assert.equal(sourceModules.length, 403);
for (const module of sourceModules) assert.equal(digest(module.path), module.sha256, `Queue source drift: ${module.path}`);
assert.equal(digest(path.resolve(auditRoot, "queue-browser/attempt-IJnd1o/BUILD-FAILURE.txt")), "8d81222ecd734cf22ec81a1e1d87843a26eadf2531b3aa0670e09379e3f9c669");
assert.ok(!fs.existsSync(path.resolve(auditRoot, "queue-browser/attempt-IJnd1o/SUMMARY.json")));

const appRuns = ["run-01", "run-02", "run-03"].map((runId, index) => {
  const result = json(`prediction-app/${runId}/runtime/RESULTS.json`);
  const end = json(`prediction-app/${runId}/runtime/RUN-END.json`);
  assert.equal(result.completed, false);
  assert.equal(end.completed, false);
  assert.equal(end.exitCode, 1);
  assert.deepEqual(result.states, []);
  assert.deepEqual(result.provider, []);
  assert.deepEqual(result.outboundWire, []);
  assert.equal(result.pythonDenied.length, [0, 9, 1][index]);
  assert.equal(result.portCleanup.length, index === 0 ? 0 : 3);
  assert.ok(result.portCleanup.every(port => port.closed));
  assert.deepEqual(result.processCleanup.sameIdentityStillRunning, []);
  assert.ok(result.http.every(row => row.runnerShutdown && row.direction === "sent"));
  if (index === 0) assert.match(result.error, /ENOBUFS/);
  if (index === 1) assert.ok(result.pythonDenied.some(row => row.value === "/private/etc/apache2/mime.types"));
  if (index === 2) {
    assert.equal(result.backendExitCode, 3);
    assert.equal(result.isolation.sourceSha256, result.isolation.ownedSha256);
    assert.equal(digest(result.isolation.ownedPath), result.isolation.sourceSha256);
    assert.match(result.pythonDenied[0].value, /^\/Library\/Managed Preferences\/root\/com\.minicode\.plist$/);
  }
  return { runId, completed: false, functionalStates: 0, providerRequests: 0,
    inlineRequests: 0, compareWriteRequests: 0, wsFrames: 0,
    pythonDenied: result.pythonDenied.length, allocatedPorts: result.portCleanup.length,
    capturedProcesses: result.processCleanup.capturedIdentities, remainingProcesses: 0 };
});

// Keep preparation failures separate from product acceptance. Only the second
// memory attempt reached two real Phase1 requests; neither completed Phase2.
const suiteCounts = file => {
  const suite = read(file).match(/<testsuite\s+[^>]*>/)?.[0];
  assert.ok(suite);
  const attributes = Object.fromEntries([...suite.matchAll(/([a-z]+)="([^"]*)"/g)]
    .map(match => [match[1], match[2]]));
  return Object.fromEntries(["tests", "errors", "failures", "skipped"].map(key => [key, Number(attributes[key])]));
};
const memoryRoot = "memory-instructions/";
const memoryFreeze = json(memoryRoot + "freeze-02.json");
assert.equal(digest(path.resolve(auditRoot, memoryRoot + "freeze-02.json")), "fe2a4e9f49be1ce7b093f35b997e0b274cd6a00f5a4bcfeb7850830fe674831c");
assert.equal(memoryFreeze.dependencies.length, 40);
assert.equal(memoryFreeze.firstRunEvidence.length, 6);
for (const item of [...memoryFreeze.dependencies, ...memoryFreeze.firstRunEvidence]) {
  assert.equal(digest(item.path), item.sha256, `Memory dependency or historical evidence drift: ${item.path}`);
}
// The report was legitimately finalized after execution; its preflight hash
// in freeze-02 remains an approval record, not a hash of the final report.
assert.equal(digest(memoryFreeze.ownedFiles[0].path), memoryFreeze.ownedFiles[0].sha256);
const memoryFirst = json(memoryRoot + "postflight-01.json");
assert.equal(memoryFirst.classification, "fixture_isolation_failure_then_collector_failure_NOT_product_counterexample");
assert.equal(memoryFirst.exitCode, 1);
assert.equal(memoryFirst.stoppedByX, true);
assert.equal(memoryFirst.v2NotExecuted, true);
assert.equal(memoryFirst.providerRequestBodies, 0);
assert.deepEqual(memoryFirst.ownedRuntimeReadOnlySQL.runtimeLeases, []);
assert.deepEqual(memoryFirst.temporaryPublicationTrees, []);
assert.equal(memoryFirst.inventory.length, 18);
for (const item of memoryFirst.inventory) {
  const file = path.resolve(auditRoot, memoryRoot, item.path);
  assert.equal(digest(file), item.sha256, `First memory attempt changed: ${item.path}`);
  assert.equal(fs.statSync(file).size, item.bytes);
}
for (const file of memoryFirst.missingExpectedEvidence) {
  assert.ok(!fs.existsSync(path.resolve(auditRoot, memoryRoot, "tests-01/test_published_source_revoke_r0", file)));
}
const memorySecondBase = memoryRoot + "tests-02/test_published_source_revoke_r0/";
const memoryObservation = json(memorySecondBase + "OBSERVATION.json");
assert.equal(memoryObservation.version, "v1");
assert.deepEqual(memoryObservation.steps, []);
assert.equal(memoryObservation.phase1Clock.offsetSeconds, 25200);
assert.equal(memoryObservation.defaultRuntimeClosed, true);
assert.equal(memoryObservation.defaultSingletonRestored, true);
assert.equal(memoryObservation.sourceFilesUnchanged, true);
assert.deepEqual(memoryObservation.sourceHashesBefore, memoryObservation.sourceHashesAfter);
assert.equal(Object.keys(memoryObservation.sourceHashesAfter).length, 20);
for (const [relative, sha256] of Object.entries(memoryObservation.sourceHashesAfter)) {
  assert.equal(digest(path.resolve(repositoryRoot, relative)), sha256, `Memory observed source drift: ${relative}`);
}
const memoryState = json(memorySecondBase + "published-first.json");
const memoryPhase1Jobs = memoryState.sql.jobs.filter(row => row.kind === "memory_stage1");
const memoryPhase2Jobs = memoryState.sql.jobs.filter(row => row.kind === "memory_consolidate_global");
assert.equal(memoryPhase1Jobs.length, 2);
assert.ok(memoryPhase1Jobs.every(row => row.status === "succeeded" && row.last_success_revision === 1));
assert.equal(memoryPhase2Jobs.length, 1);
assert.equal(memoryPhase2Jobs[0].status, "error");
assert.equal(memoryPhase2Jobs[0].last_error, "MemoryConsolidationAgentError");
assert.equal(memoryPhase2Jobs[0].last_success_revision, null);
assert.ok(memoryState.sql.jobs.every(row => row.ownership_token === null && row.worker_id === null && row.lease_until === null));
assert.equal(memoryState.files["MEMORY.md"], "");
assert.equal(Object.hasOwn(memoryState.files, "memory_summary.md"), false);
assert.equal(memoryState.sql.memory_state[0].max_consolidated_threads, 0);
assert.equal(memoryState.sql.stage1_outputs.length, 2);
assert.ok(memoryState.sql.stage1_outputs.every(row => row.selected_for_phase2 === 0));
const memoryWireFiles = fs.readdirSync(path.resolve(auditRoot, memorySecondBase, "wire"));
assert.deepEqual(memoryWireFiles.filter(file => /^request-\d+\.body$/.test(file)).sort(), ["request-0.body", "request-1.body"]);
const memoryFacts = [
  ["OWNED_FACT_REVOKED_E_D75B", "owned_e"],
  ["OWNED_FACT_RETAINED_T_41CC", "owned_t"],
];
for (const [index, [fact, slug]] of memoryFacts.entries()) {
  const request = json(memorySecondBase + `wire/request-${index}.body`);
  const headers = read(memorySecondBase + `wire/request-${index}.headers`);
  assert.match(headers, /^POST \/v1\/responses HTTP\/1\.1\r?\n/);
  assert.match(headers, /Host: 127\.0\.0\.1:51871\r?\n/i);
  assert.equal(request.model, "owned-memory-fixture");
  assert.equal(request.stream, true);
  assert.deepEqual(Object.keys(request.text.format.schema.properties).sort(), ["raw_memory", "rollout_slug", "rollout_summary"]);
  assert.ok(JSON.stringify(request.input).includes(fact));
  assert.ok(!JSON.stringify(request.input).includes(memoryFacts[1 - index][0]));
  const events = read(memorySecondBase + `wire/response-${index}.body`).split("\n")
    .filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
  const response = events.find(event => event.type === "response.completed")?.response;
  assert.equal(response?.status, "completed");
  assert.deepEqual(JSON.parse(response.output[0].content[0].text), { rollout_summary: fact, rollout_slug: slug, raw_memory: fact });
  assert.ok(memoryState.sql.stage1_outputs.some(row => row.raw_memory === fact && row.rollout_slug === slug));
}
const memoryIO = json(memorySecondBase + "io-observation.json");
assert.equal(memoryIO.denied.length, 8);
assert.deepEqual(memoryIO.denied.slice(0, 5).map(row => row.path), [
  "/etc/timezone", "/var/db/zoneinfo", "/etc/sysconfig/clock", "/etc/conf.d/clock", "/usr/share/zoneinfo/Asia/Shanghai",
]);
assert.equal(memoryIO.denied[5].event, "os.mkdir");
assert.match(memoryIO.denied[5].path, /\/T\/tmp[^/]+$/);
assert.deepEqual(memoryIO.denied.slice(6).map(row => row.path), [
  "/Library/Managed Preferences/root/com.minicode.plist", "/private/etc/minicode/config.toml",
]);
const memoryNotReached = ["after-revoke.json", "cooldown-control.json", "cooldown-fixture.json", "published-second.json", "warm", "fresh", "cold"];
for (const file of memoryNotReached) assert.ok(!fs.existsSync(path.resolve(auditRoot, memorySecondBase, file)));
const memoryPostflight = json(memoryRoot + "postflight-02.json");
assert.equal(memoryPostflight.classification, "owned_host_preparation_fixture_isolation_boundary_NOT_product_behavior_counterexample");
assert.equal(memoryPostflight.status, "last_authorized_run_failed_domain_finally_closed_no_test_changes_or_reruns");
assert.equal(memoryPostflight.exitCode, 1);
assert.equal(memoryPostflight.pytest.executed, 1);
assert.equal(memoryPostflight.pytest.passed, 0);
assert.equal(memoryPostflight.pytest.failed, 1);
assert.deepEqual(memoryPostflight.pytest.notExecuted, ["v2"]);
assert.deepEqual(memoryPostflight.denied, memoryIO.denied);
assert.equal(memoryPostflight.pythonAuditEventCount, memoryIO.pythonAuditEvents.length);
assert.equal(memoryPostflight.actualStages.phase1JobsSucceeded, 2);
assert.deepEqual(memoryPostflight.actualStages.firstPhase2Job, memoryPhase2Jobs[0]);
for (const key of ["firstConsolidatedPublicationSucceeded", "revokeExecuted", "normalCooldownExecuted", "ownedJobAgingExecuted", "secondPublicationExecuted"]) {
  assert.equal(memoryPostflight.actualStages[key], false);
}
for (const key of ["warmConsumerHTTP", "freshConsumerHTTP", "coldConsumerHTTP"]) assert.equal(memoryPostflight.actualStages[key], 0);
assert.deepEqual(memoryPostflight.actualStages.proofCompletedSteps, []);
assert.deepEqual(memoryPostflight.realRuntimeAndSingletonReceipt, {
  closed: true, restored: true, ownedForgettingSettled: true, forgettingTaskNeverCreated: true,
});
assert.equal(memoryPostflight.wire.totalProviderHTTPRequests, 2);
assert.equal(memoryPostflight.wire.phase1HTTPRequests, 2);
assert.equal(memoryPostflight.wire.firstPhase2ProviderHTTPRequests, 0);
assert.equal(memoryPostflight.wire.warmFreshColdHTTPRequests, 0);
assert.equal(memoryPostflight.inventoryCount, 63);
assert.equal(memoryPostflight.inventory.filter(item => item.type === "file").length, 63);
assert.equal(memoryPostflight.inventory.filter(item => item.type === "symlink").length, 2);
for (const item of memoryPostflight.inventory) {
  if (item.type === "symlink") assert.equal(fs.readlinkSync(item.path), item.target);
  else {
    assert.equal(digest(item.path), item.sha256, `Second memory attempt changed: ${item.path}`);
    assert.equal(fs.statSync(item.path).size, item.bytes);
  }
}
assert.equal(memoryPostflight.diagnosticAnchors.length, 4);
for (const item of memoryPostflight.diagnosticAnchors) assert.equal(digest(item.path), item.sha256);
const memoryLog = read(memoryRoot + "pytest-02.log");
assert.ok(memoryLog.includes("PermissionError: Owned memory audit I/O rejected:"));
assert.ok(memoryLog.includes("backend.config_layers.ConfigLayerError: Failed to read config /private/etc/minicode/config.toml"));
assert.ok(memoryLog.includes("Agent runtime failed outside provider recovery"));
assert.ok(memoryLog.includes("Memory Phase 2 failed: Memory consolidation agent did not complete (status=failed, reason=unknown)"));
const memoryCleanup = memoryPostflight.readOnlyCleanupTools;
assert.equal(memoryCleanup.leaseCount.exit_code, 0);
assert.deepEqual(JSON.parse(memoryCleanup.leaseCount.output), [{ runtimeLeaseCount: 0 }]);
assert.equal(memoryCleanup.taskRows.exit_code, 0);
assert.equal(memoryCleanup.taskRows.output, "");
assert.equal(memoryCleanup.agentRuns.exit_code, 0);
const memoryRuntimeRows = JSON.parse(memoryCleanup.agentRuns.output);
assert.equal(memoryRuntimeRows.length, 1);
const memoryRuntimePayload = JSON.parse(memoryRuntimeRows[0].payload_json);
assert.equal(memoryRuntimePayload.status, "failed");
assert.equal(memoryRuntimePayload.terminal_reason, "runtime_error");
assert.equal(memoryRuntimePayload.cleanup_pending, false);
assert.equal(memoryCleanup.port.noObservedListener, true);
assert.equal(memoryCleanup.port.output, "");
assert.deepEqual(memoryPostflight.temporaryPublicationTrees, []);
const collectedSources = json(memorySecondBase + "source-transcripts.json");
assert.equal(memoryPostflight.sourceRows.length, 2);
for (const source of memoryPostflight.sourceRows) {
  const metadata = json(memorySecondBase + `conversations/${source.id}.g1.meta.json`);
  const transcript = read(memorySecondBase + `conversations/${source.id}.g1.transcript.jsonl`).trim()
    .split("\n").map(line => JSON.parse(line));
  assert.equal(metadata.memory_mode, "enabled");
  assert.equal(metadata.revision, 1);
  assert.equal(metadata.content_revision, 1);
  assert.deepEqual(transcript, collectedSources[source.id]);
  const fact = memoryFacts.find(([, slug]) => slug.replace("_", "-") === source.title)?.[0];
  assert.ok(fact && transcript.length === 2 && transcript[0].content === fact && transcript[1].content === `Verified ${fact}`);
}
const memoryAttempts = ["01", "02"].map((attempt, index) => {
  const file = memoryRoot + `pytest-${attempt}.xml`;
  const counts = suiteCounts(file);
  assert.deepEqual(counts, { tests: 1, errors: 0, failures: 1, skipped: 0 });
  assert.match(read(file), /<testcase\s+[^>]*name="[^\"]+\[v1\]"/);
  assert.ok(!fs.existsSync(path.resolve(auditRoot, memoryRoot, `tests-${attempt}/test_published_source_revoke_r1`)));
  const lifecycle = json(memoryRoot + `tests-${attempt}/test_published_source_revoke_r0/wire/receiver-lifecycle.json`);
  for (const key of ["serverClosed", "writersClosed", "tasksSettled"]) assert.equal(lifecycle[key], true);
  assert.deepEqual(lifecycle.errors, []);
  return { attempt: `tests-${attempt}`, ...counts, executed: ["v1"], notExecuted: ["v2"],
    phase1HttpRequests: index === 0 ? 0 : 2, phase2HttpRequests: 0, warmFreshColdHttpRequests: 0,
    phase2Succeeded: false, receiverClosed: true };
});
assert.ok(!fs.existsSync(path.resolve(auditRoot, memoryRoot, "tests-03")));
const memoryFinalFreeze = json(memoryRoot + "final-freeze-02.json");
const memoryFinalFreezeSha256 = digest(path.resolve(auditRoot, memoryRoot, "final-freeze-02.json"));
assert.equal(memoryFinalFreezeSha256, "3740376ef7dabfd0b1e991d4a419cc6650b78e289200dc5758effeb2a9edda79");
assert.equal(memoryFinalFreeze.finalFiles.length, 15);
for (const item of memoryFinalFreeze.finalFiles) {
  assert.equal(digest(item.path), item.sha256, `Final memory artifact drift: ${item.path}`);
  assert.equal(fs.statSync(item.path).size, item.bytes);
}
assert.equal(digest(path.resolve(auditRoot, "queue-browser.md")), "5a783d40449ba3ce9d3b08e6c1af801dfa8b8a035ed6d14a8fcccc4f3c2d9215");
// Final staged whitespace check removed one report-only trailing blank line;
// the frozen App scripts and raw run evidence were not changed.
assert.equal(digest(path.resolve(auditRoot, "prediction-app.md")), "4139fed4be109aa17afc8382a4b09a378181a08751f028cea3159e383a344682");
const reportSha256 = Object.fromEntries(reports.map(relative => [relative, digest(path.resolve(auditRoot, relative))]));

console.log(JSON.stringify({
  validation: "passed", sourceBaseline, repositoryRoot, branch, checkedHead: git(["rev-parse", "HEAD"]),
  businessChangesFromBaseline: sourceChanges, committedSourceChanges, stagedSourceChanges, untrackedOutsideOutput: untrackedSource,
  confirmedIssueIds: confirmed.map(item => item.id), acceptanceTaskIds: acceptance.map(item => item.id),
  historicalFollowupIds: followups.map(item => item.id),
  ledgers, checkedReports: reports, checkedLocalLinks, reportSha256,
  validatorSha256: digest(fileURLToPath(import.meta.url)), jsonTests, xmlTests,
  desktopTests: { total: 27, passed: 27, failed: 0 },
  buildExitCodes: { frontendBuild: 0, bundleBudget: 0, uiDebt: 0 },
  pngSha256: pngVerification.ownedPng.sha256,
  rawWireCheck: { typedAndOrdinaryRejectedImagesMatchPng: true, typedCanonicalBodyMatchesWire: true, ordinaryRetryImages: 0, callIdAndSizeNoticePreserved: true },
  queueBrowser: { runs: queueRuns, notExecuted: queueNotExecuted, sourceModulesVerified: sourceModules.length,
    asyncWaitPredicateIsNotTimingEvidence: true, firstAttemptWasBuildOnlyFailure: true },
  predictionApp: { runs: appRuns, fullPredictionSaveChainAccepted: false,
    boundary: "Owned preparation/isolation failures before ready and Chromium; not product defects." },
  memoryInstructions: { attempts: memoryAttempts, sourceDependenciesVerified: memoryFreeze.dependencies.length,
    firstRunEvidencePreserved: memoryFreeze.firstRunEvidence.length, firstRunInventoryPreserved: memoryFirst.inventory.length,
    secondRunInventoryPreserved: memoryPostflight.inventoryCount, diagnosticAnchorsVerified: memoryPostflight.diagnosticAnchors.length,
    finalArtifactsVerified: memoryFinalFreeze.finalFiles.length, finalFreezeSha256: memoryFinalFreezeSha256,
    runtimeLeasesAfterClose: 0, forgettingTaskNeverCreated: true, sourceTranscriptsPreserved: true,
    publicationRevocationFreshColdChainAccepted: false, secondAttemptDeniedEvents: memoryIO.denied.length,
    notReached: memoryNotReached,
    boundary: "Host isolation failures; two Phase1 HTTP extractions are not successful Phase2 publication, revocation, warm/fresh/cold acceptance, App/WS or OS restart." },
  countingBoundary: "Per-run checks only; repeated, observation and protocol-injection tests are not product acceptance or a unique coverage total.",
}, null, 2));
