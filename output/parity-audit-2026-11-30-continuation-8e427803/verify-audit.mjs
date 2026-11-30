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
const untrackedSource = git(["ls-files", "--others", "--exclude-standard"])
  .split("\n").filter(file => file && !file.startsWith("output/"));
assert.deepEqual(sourceChanges, [], "Business or unrelated tracked files changed from the source baseline");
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
assert.ok(confirmedSection && acceptanceSection);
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

const reports = ["ISSUES.md", "frontend.md", "backend.md", "coverage.md", "user-edit.md", "prediction.md", "harness.md", "desktop.md"];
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

console.log(JSON.stringify({
  validation: "passed", sourceBaseline, repositoryRoot, branch, checkedHead: git(["rev-parse", "HEAD"]),
  businessChangesFromBaseline: sourceChanges, untrackedOutsideOutput: untrackedSource,
  confirmedIssueIds: confirmed.map(item => item.id), acceptanceTaskIds: acceptance.map(item => item.id),
  ledgers, checkedReports: reports, checkedLocalLinks, jsonTests, xmlTests,
  desktopTests: { total: 27, passed: 27, failed: 0 },
  buildExitCodes: { frontendBuild: 0, bundleBudget: 0, uiDebt: 0 },
  pngSha256: pngVerification.ownedPng.sha256,
  countingBoundary: "Per-run checks only; repeated, observation and protocol-injection tests are not product acceptance or a unique coverage total.",
}, null, 2));
