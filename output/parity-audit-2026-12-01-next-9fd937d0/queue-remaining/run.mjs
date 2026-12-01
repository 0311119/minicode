import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { base, repo, preflight, hashFiles, verifyFiles, sha } from "./build.mjs";

const args = process.argv.slice(2);
const planArgument = args.find(value => value.startsWith("--plan-sha256="));
if (args.length !== 2 || !args.includes("--execute-reviewed-plan") || !/^--plan-sha256=[a-f0-9]{64}$/.test(planArgument || "")) {
  throw new Error("Preparation only: independent full review and an explicit matching PLAN hash are required");
}
if (process.cwd() !== repo) throw new Error("Run only from the project directory");
if (sha(await fs.readFile(path.join(base, "PLAN.md"))) !== planArgument.slice("--plan-sha256=".length)) throw new Error("Reviewed PLAN changed");
const prepared = await hashFiles(["PLAN.md", "DEPENDENCIES.json", "index.html", "entry.tsx", "build.mjs", "run.mjs"].map(file => path.join(base, file)));
const require = createRequire(path.join(repo, "frontend/package.json"));
const { chromium } = require("@playwright/test");
const attempt = await fs.mkdtemp(path.join(base, "attempt-"));
const scenarios = ["Q4", "Q5", "Q6-same", "Q6-other"];
const expectedQueue = ["queue-answer-before", "queue-answer-target", "queue-answer-after"];
const queueTypes = ["user_message.queue.cancel", "user_message.queue.add", "user_message.queue.reorder"];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function bounded(promise, ms, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + " exceeded " + ms + "ms")), ms); })]); }
  finally { clearTimeout(timer); }
}
async function write(file, value, exclusive = false) {
  await fs.writeFile(file, JSON.stringify(value, null, 2) + "\n", exclusive ? { flag: "wx" } : undefined);
}
function processes() {
  const output = spawnSync("/bin/ps", ["-ww", "-axo", "pid=,ppid=,lstart=,command="], { encoding: "utf8", timeout: 3000 });
  if (output.status !== 0) throw new Error("Cannot inspect owned process identities");
  return output.stdout.split("\n").flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), created: match[3], command: match[4] }] : [];
  });
}
const identityKey = record => JSON.stringify([record.pid, record.created, record.command]);
const sameIdentity = (left, right) => identityKey(left) === identityKey(right);
function ownedTree(records = processes()) {
  const ids = new Set([process.pid]); let changed;
  do {
    changed = false;
    for (const record of records) if (ids.has(record.ppid) && !ids.has(record.pid)) { ids.add(record.pid); changed = true; }
  } while (changed);
  return records.filter(record => ids.has(record.pid));
}

async function oneBuild() {
  const pre = await preflight();
  await verifyFiles(prepared);
  const workerPath = path.join(base, "build.mjs");
  const child = spawn(process.execPath, [workerPath, "--owned-build-worker", attempt], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "", spawnError = null;
  child.stdout?.on("data", bytes => { stdout += bytes; });
  child.stderr?.on("data", bytes => { stderr += bytes; });
  const ended = new Promise(resolve => {
    child.once("error", error => { spawnError = String(error); resolve({ code: null, signal: null }); });
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const initial = ownedTree(), workerIdentity = initial.find(record => record.pid === child.pid);
  const known = [...initial];
  let outcome, failure = null, timedOut = false, signalled = null;
  try { outcome = await bounded(ended, 120000, "One owned build worker"); }
  catch (error) {
    failure = error.stack || String(error); timedOut = true;
    known.push(...ownedTree());
    const current = processes().find(record => record.pid === child.pid);
    // The only build cancellation target is this directly spawned Node worker.
    // No descendant or unrelated Node process is signalled by name or wildcard.
    if (workerIdentity && current && current.ppid === process.pid && sameIdentity(current, workerIdentity)
      && current.command.includes(workerPath + " --owned-build-worker " + attempt)) {
      process.kill(current.pid, "SIGTERM"); signalled = current;
    }
    try { outcome = await bounded(ended, 3000, "Owned build worker TERM completion"); }
    catch (closeError) { failure += "\n" + String(closeError); }
  }
  await fs.writeFile(path.join(attempt, "BUILD.stdout.log"), stdout, { flag: "wx" });
  await fs.writeFile(path.join(attempt, "BUILD.stderr.log"), stderr, { flag: "wx" });
  const now = processes();
  const residuals = now.filter(record => record.pid !== process.pid && known.some(old => sameIdentity(record, old)));
  await write(path.join(attempt, "BUILD-PROCESS.json"), { pre, pid: child.pid, initial, known, outcome, timedOut, signalled, spawnError, residuals }, true);
  if (failure || spawnError || outcome?.code !== 0 || residuals.length) {
    await fs.writeFile(path.join(attempt, "BUILD-FAILURE.txt"), failure || spawnError || "Build worker failed or left an owned residual", { flag: "wx" });
    throw new Error("One build failed; no Chromium context or scene will start");
  }
  await verifyFiles(prepared); await preflight();
  const built = JSON.parse(await fs.readFile(path.join(attempt, "BUILD-RESULT.json"), "utf8"));
  await verifyFiles(built.sources); await verifyFiles(built.dependencies);
  return built;
}

async function closeOwnedContext(context, recorded, executable) {
  let closeError = null;
  const records = new Map(recorded.map(record => [identityKey(record), record]));
  const isBrowser = record => record.command === executable || record.command.startsWith(executable + " ");
  const collect = () => { for (const record of ownedTree()) records.set(identityKey(record), record); };
  collect();
  if (context) {
    try { await bounded(context.close(), 15000, "Owned context close"); }
    catch (error) { closeError = String(error); }
  }
  collect();
  const residual = () => {
    collect();
    const browsers = [...records.values()].filter(record => record.pid !== process.pid && isBrowser(record));
    return processes().filter(record => browsers.some(old => sameIdentity(old, record)));
  };
  const deadline = Date.now() + 3000;
  while (residual().length && Date.now() < deadline) await pause(100);
  const observedResiduals = residual(), signalled = [], signalErrors = [];
  for (const record of observedResiduals) {
    const current = processes().find(item => item.pid === record.pid);
    // Revalidate all three fields against this task's recorded descendant.
    if (!current || !sameIdentity(current, record) || !isBrowser(current)) continue;
    try { process.kill(current.pid, "SIGTERM"); signalled.push(current); }
    catch (error) { signalErrors.push({ record: current, error: String(error) }); }
  }
  const termDeadline = Date.now() + 3000;
  while (residual().length && Date.now() < termDeadline) await pause(100);
  return { contextReturned: Boolean(context), closeError, recorded: [...records.values()], observedResiduals,
    signalled, signalErrors, remaining: residual(), verifiedAt: new Date().toISOString() };
}

const summaries = [];
await write(path.join(attempt, "PREPARED-SCRIPTS.json"), prepared, true);
console.log(JSON.stringify({ phase: "attempt-created", attempt, planned: scenarios, queueCommandMaximum: 12 }));
const built = await oneBuild();

for (const scenario of scenarios) {
  await verifyFiles(prepared); await verifyFiles(built.sources); await verifyFiles(built.dependencies); await preflight();
  const out = path.join(attempt, scenario); await fs.mkdir(out);
  const states = [], requests = [], errors = [], consoles = [], websocketAttempts = [];
  let context, page, recorded = [], sceneAssertionsPassed = false, failure = null, requestWrites = Promise.resolve();
  const sceneDeadline = Date.now() + 120000;
  let operationCount = 0;
  const op = async (task, label, maximum = 8000) => {
    if (++operationCount > 64) throw new Error("Scene operation budget exceeded");
    const remaining = sceneDeadline - Date.now();
    if (remaining <= 0) throw new Error("Scene wall-clock budget exceeded before " + label);
    return bounded(task(), Math.min(maximum, remaining), label);
  };
  const persistRequests = () => {
    const evidence = structuredClone(requests);
    requestWrites = requestWrites.then(() => write(path.join(out, "REQUESTS.json"), evidence));
    return requestWrites;
  };
  const queueCommands = state => state.commands.filter(command => command.type.startsWith("user_message.queue."));
  const assertBoundaries = state => {
    assert.deepEqual(errors, [], "Request/page/WebSocket boundary error");
    assert(!requests.some(record => record.boundary === "aborted"), "Undeclared request");
    assert.deepEqual(state.boundaryErrors, [], "Host command boundary error");
  };
  const settled = state => queueCommands(state).length === 3 && state.held === 0 && state.unresolvedKnownQueueCommands.length === 0
    && state.results.length === 3 && state.results.every(result => result.resolved === true && result.kind === "acceptance");
  const recovered = state => Boolean(state.ownerA && state.ownerA.queuedEdit === null
    && state.ownerA.draft.includes("BACKUP_UNSENT_DRAFT") && settled(state));
  const snap = async stage => {
    const snapshot = await op(() => page.evaluate(() => window.auditQueue.snapshot()), "Coherent evidence snapshot " + stage);
    states.push({ stage, ...snapshot }); await write(path.join(out, "STATES.json"), states);
    console.log(JSON.stringify({ scenario, stage, queueCommands: queueCommands(snapshot).length, held: snapshot.held }));
    assertBoundaries(snapshot); return states.at(-1);
  };
  const waitState = async predicate => {
    await op(() => page.waitForFunction(source => {
      const state = window.auditQueue.peek();
      if (!state || typeof state.then === "function") throw new Error("peek() must be synchronous");
      const value = (0, eval)("(" + source + ")")(state);
      if (typeof value !== "boolean") throw new Error("State predicate must return an actual boolean, never a Promise");
      return value;
    }, predicate.toString(), { timeout: 8000, polling: "raf" }), "Synchronous boolean state wait");
  };
  try {
    context = await op(() => chromium.launchPersistentContext(path.join(out, "profile"), {
      executablePath: built.pre.executable, headless: true, viewport: { width: 1120, height: 900 },
      serviceWorkers: "block", acceptDownloads: false, timeout: 20000,
    }), "Owned headless-shell launch", 20000);
    recorded = ownedTree(); await write(path.join(out, "PROCESSES.json"), recorded);
    page = context.pages()[0]; page.setDefaultTimeout(8000); page.setDefaultNavigationTimeout(8000);
    context.on("page", unexpected => { errors.push("Undeclared extra page"); void unexpected.close(); });
    page.on("download", download => { errors.push("Forbidden download"); void download.cancel(); });
    await op(() => context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      const record = { url: url.href, method: request.method(), resource: request.resourceType() };
      if (request.method() === "GET" && url.origin === "https://queue-remaining.invalid") {
        const index = url.pathname === "/" || url.pathname === "/index.html";
        const queryAllowed = index ? url.search === "?scenario=" + encodeURIComponent(scenario) : !url.search;
        const relative = decodeURIComponent(url.pathname).replace(/^\//, "") || "index.html";
        const file = path.resolve(attempt, "dist", relative), dist = path.join(attempt, "dist");
        if (queryAllowed && file.startsWith(dist + "/") && requests.filter(item => item.boundary === "owned-static").length < 64) {
          try {
            const real = await fs.realpath(file);
            if (!real.startsWith(dist + "/")) throw new Error("Static symlink escaped the owned dist");
            const types = { ".js": "application/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
            const contentType = types[path.extname(real)];
            if (contentType) {
              const body = await fs.readFile(real);
              requests.push({ ...record, boundary: "owned-static", file: path.relative(attempt, real) });
              await persistRequests(); return route.fulfill({ body, contentType });
            }
          } catch { /* Missing/unapproved static data is a boundary failure, not a fallback. */ }
        }
      }
      if (request.method() === "GET" && url.origin === "https://queue-remaining-api.invalid") {
        let response;
        if (url.pathname === "/api/llm/draft-selection" && url.searchParams.toString() === "workspace_root=") {
          response = { current_model: "queue-fixture", available_models: [], models_source: "configured",
            available_permission_modes: ["auto"], config_version: "fixture", config_cwd: "", feature_flags: {}, composer_commands: [] };
        } else if (url.pathname === "/api/official-agents" && !url.search) response = { connections: [], providers: [] };
        if (response && requests.filter(item => item.boundary === "declared-memory-api" && item.url === url.href).length < 2) {
          requests.push({ ...record, boundary: "declared-memory-api" }); await persistRequests();
          return route.fulfill({ contentType: "application/json", body: JSON.stringify(response), headers: { "access-control-allow-origin": "https://queue-remaining.invalid" } });
        }
      }
      requests.push({ ...record, boundary: "aborted" }); errors.push("Undeclared request: " + request.method() + " " + url.href);
      await persistRequests(); return route.abort();
    }), "Install exact in-memory request boundary");
    await op(() => context.routeWebSocket("**/*", socket => {
      websocketAttempts.push(socket.url()); errors.push("Forbidden WebSocket: " + socket.url()); socket.close();
    }), "Block all WebSockets");
    page.on("pageerror", error => errors.push(error.stack || error.message));
    page.on("console", message => {
      consoles.push({ type: message.type(), text: message.text() });
      if (message.type() === "error") errors.push("Browser console error: " + message.text());
    });
    await op(() => page.addInitScript(() => {
      window.__MINICODE_RUNTIME__ = { windowOwnerId: "owned-queue-remaining-window", apiBaseUrl: "https://queue-remaining-api.invalid", wsBaseUrl: "wss://queue-remaining-forbidden.invalid" };
      window.auditInputEvents = [];
      for (const type of ["keydown", "beforeinput", "input", "click"]) document.addEventListener(type, event => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || (!target.isContentEditable && !target.closest("button"))) return;
        window.auditInputEvents.push({ type, key: event.key, inputType: event.inputType, isTrusted: event.isTrusted,
          text: target.textContent, label: target.closest("button")?.getAttribute("aria-label"), at: performance.now() });
      }, true);
    }), "Install owned runtime identity and trusted-input recorder");
    const editor = page.locator('[data-composer-input][contenteditable="true"]').first();
    const press = key => op(() => editor.press(key), "Real editor key " + key);
    const replace = async text => {
      await op(() => editor.click(), "Focus real editor"); await press("ControlOrMeta+a");
      await op(() => page.keyboard.insertText(text), "Trusted replacement input");
    };
    const clear = async () => { await op(() => editor.click(), "Focus real editor for consumption"); await press("ControlOrMeta+a"); await press("Backspace"); };
    await op(() => page.goto("https://queue-remaining.invalid/?scenario=" + encodeURIComponent(scenario), { waitUntil: "load" }), "Owned document navigation");
    await op(() => editor.waitFor(), "Wait for actual Composer editor");
    await waitState(state => Boolean(state.live.draft.includes("BACKUP_UNSENT_DRAFT")));
    const initial = await snap("initial-fixtures");
    await op(() => page.getByRole("button", { name: "排队消息 2 的更多操作", exact: true }).click(), "Real target row menu");
    await op(() => page.getByRole("menuitem", { name: "编辑", exact: true }).click(), "Real queued Edit action");
    await waitState(state => Boolean(state.live.queuedEdit && state.live.draft === "ORIGINAL_QUEUED_MESSAGE"
      && state.results.length === 1 && state.results[0].resolved === true));
    await op(() => page.evaluate(() => window.auditQueue.captureOriginal()), "Capture real edit identity");
    await snap("editing-from-real-menu");
    await op(() => page.evaluate(() => window.auditQueue.holdRestoreAdd()), "Declare owned restore-add hold");
    await press("Escape"); await waitState(state => state.held === 1);
    await snap("real-Escape-add-held");
    let beforeLate;
    if (scenario === "Q4") {
      await op(() => page.evaluate(() => window.auditQueue.switchToB()), "Public authoritative switch fixture to B");
      await waitState(state => state.owner === "queue-remaining-b" && state.workspaceRoot === "/queue-remaining-fixture/b");
      await snap("real-switch-restores-B-before-input");
      await replace("B_NEW_TYPED_DURING_A_CANCEL");
      await waitState(state => Boolean(state.live.draft.includes("B_NEW_TYPED_DURING_A_CANCEL")));
      await op(() => page.evaluate(() => window.auditQueue.captureCheckpoint()), "Capture B successor draft");
      beforeLate = await snap("trusted-B-input-before-late-A-result");
    } else if (scenario === "Q5") {
      await op(() => page.evaluate(() => window.auditQueue.completeBackupUpload()), "Public backup upload-result fixture");
      beforeLate = await snap("upload-completed-in-backed-up-draft");
      assert.equal(beforeLate.identities.originalStable, true); assert.equal(beforeLate.identities.wrapperChanged, true);
      assert.equal(beforeLate.identities.backupFileStable, true);
      assert.equal(beforeLate.live.queuedEdit.backup.attachments[0].artifactId, "COMPLETED_BACKUP_ARTIFACT");
      assert.equal(beforeLate.live.queuedEdit.backup.attachments[0].docId, "COMPLETED_BACKUP_DOC");
      assert.equal(beforeLate.live.queuedEdit.backup.attachments[0].status, "ready");
    } else if (scenario === "Q6-same") {
      await replace("NEW_TYPED_WHILE_CANCEL_PENDING");
      await waitState(state => Boolean(state.live.draft.includes("NEW_TYPED_WHILE_CANCEL_PENDING")));
      await op(() => page.evaluate(() => window.auditQueue.addSameScopeCommentAndQuote()), "Public same-owner comment and quote fixtures");
      await waitState(state => state.commentsA.comments.length === 1 && state.live.quotedMessage?.content === "NEW_A_QUOTE");
      await op(() => page.evaluate(() => window.auditQueue.captureCheckpoint()), "Capture actual A successor draft");
      beforeLate = await snap("trusted-A-successor-with-same-scope-context");
    } else {
      await op(() => page.evaluate(() => window.auditQueue.addOtherScopeComment()), "Public B-only comment fixture");
      beforeLate = await snap("other-owner-comment-control");
      assert.equal(beforeLate.commentsA.comments.length, 0);
      assert.equal(beforeLate.commentsB.comments.at(-1).content[0].text, "NEW_B_COMMENT");
    }
    await op(() => page.evaluate(() => window.auditQueue.releaseRestoreAdd()), "Release owned late queue result");
    let afterLate;
    if (scenario === "Q6-same") {
      await waitState(state => Boolean(state.live.queuedEdit?.completed === true && state.results.length === 3
        && state.results.every(result => result.resolved === true && result.kind === "acceptance") && state.held === 0));
      afterLate = await snap("accepted-keeps-same-owner-successor");
      assert(afterLate.live.draft.includes("NEW_TYPED_WHILE_CANCEL_PENDING"));
      assert.equal(afterLate.identities.checkpointRichStable, true);
      assert.deepEqual(afterLate.live.richDraft, beforeLate.live.richDraft);
      assert.deepEqual(afterLate.live.quotedMessage, beforeLate.live.quotedMessage);
      assert.deepEqual(afterLate.commentsA.comments, beforeLate.commentsA.comments);
      assert.deepEqual(afterLate.cachedA.richDraft, afterLate.live.richDraft);
      await press("Escape"); const escape = await snap("completed-edit-real-Escape-does-not-readd");
      assert.equal(queueCommands(escape).length, 3);
      await clear(); await waitState(state => state.live.draft === "");
      const textEmpty = await snap("real-text-clear-context-still-owns-successor");
      assert.equal(textEmpty.live.queuedEdit.completed, true); assert.equal(textEmpty.commentsA.comments.length, 1);
      assert.equal(textEmpty.live.quotedMessage.content, "NEW_A_QUOTE");
      await op(() => page.getByRole("button", { name: "取消引用", exact: true }).click(), "Real quote removal button");
      await waitState(state => state.live.quotedMessage === null);
      const quoteRemoved = await snap("real-quote-removal-comment-still-blocks-backup");
      assert.equal(quoteRemoved.live.queuedEdit.completed, true); assert.equal(quoteRemoved.live.draft, "");
      assert.equal(quoteRemoved.commentsA.comments.length, 1);
      await op(() => page.getByRole("button", { name: "移除所有 Diff 评论", exact: true }).click(), "Real Diff comment removal button");
      await waitState(state => Boolean(state.ownerA.queuedEdit === null && state.ownerA.draft.includes("BACKUP_UNSENT_DRAFT")
        && state.results.length === 3 && state.held === 0 && state.unresolvedKnownQueueCommands.length === 0));
      afterLate = await snap("true-successor-consumption-restores-backup");
    } else {
      await waitState(state => Boolean(state.ownerA && state.ownerA.queuedEdit === null && state.ownerA.draft.includes("BACKUP_UNSENT_DRAFT")
        && state.results.length === 3 && state.held === 0 && state.unresolvedKnownQueueCommands.length === 0));
      afterLate = await snap("late-result-restores-A-backup");
      assert(recovered(afterLate));
    }
    if (scenario === "Q4") {
      assert.equal(afterLate.owner, "queue-remaining-b"); assert.equal(afterLate.workspaceRoot, "/queue-remaining-fixture/b");
      assert.deepEqual(afterLate.live, beforeLate.live, "Late A result must leave the entire live B draft intact");
      assert.equal(afterLate.identities.checkpointOwnerMatches, true); assert.equal(afterLate.identities.checkpointRichStable, true);
      assert.equal(afterLate.identities.checkpointAttachmentsStable, true); assert.equal(afterLate.identities.checkpointQuoteStable, true);
      assert.deepEqual(afterLate.commentsB.comments, beforeLate.commentsB.comments);
    } else {
      assert.equal(afterLate.owner, "queue-remaining-a");
      assert.deepEqual(afterLate.ownerB, initial.ownerB); assert.deepEqual(afterLate.hidden, initial.hidden);
    }
    assert.equal(afterLate.ownerA.queuedEdit, null); assert.deepEqual(afterLate.ownerA.richDraft, initial.ownerA.richDraft);
    assert.equal(afterLate.ownerA.attachments[0].localFile.text, "backup-file protected bytes");
    assert.deepEqual(afterLate.ownerA.attachments[0].localFile.bytes, initial.ownerA.attachments[0].localFile.bytes);
    assert.deepEqual(afterLate.ownerA.quotedMessage, initial.ownerA.quotedMessage);
    assert.deepEqual(afterLate.commentsA.comments, initial.commentsA.comments);
    assert.equal(afterLate.ownerB.attachments[0].localFile.text, "b-file protected bytes");
    assert.equal(afterLate.identities.otherFileStable, true); assert.equal(afterLate.identities.hiddenStable, true);
    assert.deepEqual(afterLate.hidden, initial.hidden);
    if (scenario === "Q5") {
      assert.equal(afterLate.ownerA.attachments[0].status, "ready");
      assert.equal(afterLate.ownerA.attachments[0].artifactId, "COMPLETED_BACKUP_ARTIFACT");
      assert.equal(afterLate.ownerA.attachments[0].docId, "COMPLETED_BACKUP_DOC");
      assert.deepEqual(afterLate.ownerA.attachments[0].attachment, beforeLate.live.queuedEdit.backup.attachments[0].attachment);
      assert.equal(afterLate.identities.backupFileStable, true); assert.equal(afterLate.isStreaming, false);
      await press("Escape"); const idleEscape = await snap("idle-post-ACK-real-Escape-does-not-readd-or-Stop");
      assert.equal(queueCommands(idleEscape).length, 3); assert.equal(idleEscape.ownerA.queuedEdit, null);
      assert.deepEqual(idleEscape.live, afterLate.live);
    }
    if (scenario === "Q6-other") assert.deepEqual(afterLate.commentsB.comments, beforeLate.commentsB.comments);
    else assert.deepEqual(afterLate.commentsB.comments, initial.commentsB.comments);
    const final = await snap("final-invariants-observed");
    assert(settled(final)); assert.deepEqual(queueCommands(final).map(command => command.type), queueTypes);
    assert.equal(new Set(queueCommands(final).map(command => command.client_command_id)).size, 3);
    assert.deepEqual(final.queue.map(message => message.queueMessageId), expectedQueue);
    assert.equal(final.queue[1].id, "queue-user-target"); assert.equal(final.queue[1].backendContent, "ORIGINAL_SERIALIZED_QUEUE_MESSAGE");
    assert.equal(final.queue[1].content, "ORIGINAL_QUEUED_MESSAGE");
    const visibleQueue = final.messagesA.filter(message => message.role === "user" && message.queueState === "queued")
      .sort((left, right) => left.queuePosition - right.queuePosition);
    assert.deepEqual(visibleQueue.map(message => message.queueMessageId), expectedQueue);
    assert.equal(final.commands.filter(command => command.type === "user_message" || command.type === "interrupt").length, 0);
    const inputs = final.ui.inputEvents;
    assert(inputs.some(event => event.type === "click" && event.label === "排队消息 2 的更多操作" && event.isTrusted));
    assert(inputs.some(event => event.type === "keydown" && event.key === "Escape" && event.isTrusted));
    if (scenario === "Q4" || scenario === "Q6-same") {
      assert(inputs.some(event => event.type === "beforeinput" && event.isTrusted));
      assert(inputs.some(event => event.type === "input" && event.isTrusted));
    }
    if (scenario === "Q6-same") {
      for (const label of ["取消引用", "移除所有 Diff 评论"]) assert(inputs.some(event => event.type === "click" && event.label === label && event.isTrusted));
    }
    assert(inputs.length <= 180, "Trusted input evidence budget exceeded");
    await op(() => page.screenshot({ path: path.join(out, "final.png") }), "Final owned screenshot");
    await fs.writeFile(path.join(out, "PAGE.html"), await op(() => page.content(), "Final owned DOM"));
    await op(() => Promise.all([verifyFiles(prepared), verifyFiles(built.sources), verifyFiles(built.dependencies), preflight()]), "Post-scene source/dependency/baseline verification");
    sceneAssertionsPassed = true;
  } catch (error) {
    failure = error.stack || String(error); await fs.writeFile(path.join(out, "FAILURE.txt"), failure);
    if (page && !page.isClosed()) {
      try {
        await write(path.join(out, "FAILURE-STATE.json"), await bounded(page.evaluate(() => window.auditQueue?.snapshot()), 8000, "Failure state capture"));
        await fs.writeFile(path.join(out, "FAILURE.html"), await bounded(page.content(), 8000, "Failure DOM capture"));
      } catch (captureError) { await fs.writeFile(path.join(out, "CAPTURE-FAILURE.txt"), String(captureError)); }
    }
  } finally {
    // Capture descendants even if launch rejected before a context returned.
    const finallyOwned = ownedTree();
    recorded = [...new Map([...recorded, ...finallyOwned].map(record => [identityKey(record), record])).values()];
    let teardown = null, inputs = [];
    if (page && !page.isClosed()) {
      try {
        inputs = await bounded(page.evaluate(() => window.auditInputEvents ?? []), 8000, "Cleanup input evidence");
        teardown = await bounded(page.evaluate(() => window.auditQueue?.closeFixture()), 8000, "Owned fixture cleanup");
      } catch (error) { errors.push("Teardown: " + String(error)); }
    }
    const closed = await closeOwnedContext(context, recorded, built.pre.executable);
    await bounded(requestWrites, 8000, "Final request evidence persistence").catch(error => { errors.push("Request evidence persistence: " + String(error)); });
    const cleanupFailed = Boolean(closed.closeError || closed.observedResiduals.length || closed.signalErrors.length || closed.remaining.length
      || errors.length || !teardown || teardown.held || teardown.unresolvedKnownQueueCommands?.length || teardown.boundaryErrors?.length);
    const completed = Boolean(sceneAssertionsPassed && !failure && !cleanupFailed);
    await write(path.join(out, "PROCESSES-FINALLY.json"), finallyOwned);
    await write(path.join(out, "PROCESSES.json"), closed.recorded);
    await write(path.join(out, "CLOSED.json"), closed);
    await write(path.join(out, "RESULT.json"), { scenario, completed, sceneAssertionsPassed, cleanupFailed, failure,
      states: states.length, operationCount, requests, websocketAttempts, errors, inputs, consoles, teardown,
      transport: "owned in-memory sender + actual public queue reducer/result waiter; no backend or model", fullApp: false });
    summaries.push({ scenario, completed, sceneAssertionsPassed, cleanupFailed, states: states.length, failure, errors, closed });
    await write(path.join(attempt, "SUMMARY.json"), { attempt, planned: scenarios, executed: summaries,
      notExecuted: scenarios.filter(name => !summaries.some(summary => summary.scenario === name)) });
    if (!completed) throw new Error("Scene failed or cleanup/boundary was not verified; stop this domain without retry or further contexts");
  }
}
await verifyFiles(prepared); await verifyFiles(built.sources); await verifyFiles(built.dependencies); await preflight();
console.log(JSON.stringify({ phase: "finished", attempt, completed: summaries.length, summaries }));
