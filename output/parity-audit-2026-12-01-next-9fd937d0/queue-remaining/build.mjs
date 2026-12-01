import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

export const base = path.dirname(fileURLToPath(import.meta.url));
export const repo = "/Volumes/D/MiniCode";
export const productBaseline = "8e427803e6d45451e82cba0a01a826f83c85717f";
export const preparationHead = "9fd937d091a3964339e205c9874a9d91819e55a7";
export const executable = "/Users/wujiawei/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell";
export const executableHash = "aa25f2e795c02d5cb5ef5d6987745cc5bbe7d8bea58827390c7a4c81c8d2dd7b";
const require = createRequire(path.join(repo, "frontend/package.json"));
export const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const git = args => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: 8000 }).trim();
const nonOutput = text => text.split("\n").filter(Boolean).filter(file => !file.startsWith("output/"));

export async function hashFiles(files) {
  return Promise.all([...new Set(files)].sort().map(async file => {
    const bytes = await fs.readFile(file);
    return { path: file, bytes: bytes.length, sha256: sha(bytes) };
  }));
}

export async function verifyFiles(records) {
  for (const record of records) {
    if (sha(await fs.readFile(record.path)) !== record.sha256) throw new Error("File drift: " + record.path);
  }
}

export async function preflight() {
  const expectedDependencies = JSON.parse(await fs.readFile(path.join(base, "DEPENDENCIES.json"), "utf8"));
  await verifyFiles(expectedDependencies.files);
  if (git(["rev-parse", "--show-toplevel"]) !== repo) throw new Error("Unexpected project root");
  const branch = git(["branch", "--show-current"]), head = git(["rev-parse", "HEAD"]);
  if (branch !== "codex/local-issues-20261129") throw new Error("Unexpected branch: " + (branch || "detached"));
  git(["merge-base", "--is-ancestor", preparationHead, head]);
  const later = git(["diff", "--name-only", preparationHead, head]);
  if (nonOutput(later).length) throw new Error("Non-output commit after preparation: " + later);
  git(["diff", "--quiet", productBaseline, "--", "frontend", "backend", "desktop", "AGENTS.md"]);
  const productUntracked = git(["ls-files", "--others", "--exclude-standard", "--", "frontend", "backend", "desktop", "AGENTS.md"]);
  if (productUntracked) throw new Error("Unreviewed product files: " + productUntracked);
  const unstaged = git(["diff", "--name-only"]), staged = git(["diff", "--cached", "--name-only"]);
  if (nonOutput(unstaged).length || nonOutput(staged).length) throw new Error("Non-output worktree/index change");
  const versions = { node: process.version, vite: require("vite/package.json").version,
    playwright: require("@playwright/test/package.json").version };
  if (versions.node !== "v26.13.1" || versions.vite !== "8.3.5" || versions.playwright !== "1.60.0") {
    throw new Error("Unreviewed runtime versions: " + JSON.stringify(versions));
  }
  await fs.access(executable);
  if (sha(await fs.readFile(executable)) !== executableHash) throw new Error("Unreviewed Chromium executable");
  const dependencyEntries = await hashFiles([
    require.resolve("vite"), require.resolve("@vitejs/plugin-react"), require.resolve("@playwright/test"),
    require.resolve("react/package.json"), require.resolve("react-dom/package.json"),
    path.join(repo, "frontend/node_modules/prosemirror-state/dist/index.js"),
    path.join(repo, "frontend/node_modules/prosemirror-view/dist/index.js"),
    path.join(repo, "frontend/node_modules/prosemirror-view/style/prosemirror.css"),
  ]);
  return { repo, branch, head, preparationHead, productBaseline, versions, executable, expectedDependencies,
    executableSha256: executableHash, nodeExecutable: process.execPath, dependencyEntries,
    status: git(["status", "--short", "--branch"]), staged: git(["diff", "--cached", "--name-status"]),
    outputOnlyChangesAfterPreparation: later };
}

export async function buildProbe(attempt) {
  const resolved = path.resolve(attempt);
  if (path.dirname(resolved) !== base || !path.basename(resolved).startsWith("attempt-")) throw new Error("Invalid owned attempt");
  if (await fs.realpath(resolved) !== resolved) throw new Error("Attempt must not be a symlink");
  const pre = await preflight();
  await fs.writeFile(path.join(attempt, "PREFLIGHT.json"), JSON.stringify(pre, null, 2) + "\n", { flag: "wx" });
  const { build } = await import(require.resolve("vite"));
  const react = (await import(require.resolve("@vitejs/plugin-react"))).default;
  let sources = [], dependencies = [];
  await build({
    configFile: false, envDir: false, root: base, base: "./", publicDir: false,
    cacheDir: path.join(attempt, "vite-cache"), css: { postcss: { plugins: [] } },
    plugins: [react({ babel: { babelrc: false, configFile: false } }), {
      name: "owned-queue-remaining-provenance",
      async generateBundle() {
        const ids = [...this.getModuleIds()].filter(id => !id.includes("\0"));
        const files = [...new Set(ids.map(id => id.split("?")[0]))];
        sources = await hashFiles(files.filter(id => id.startsWith(repo + "/frontend/src.v2/")));
        dependencies = await hashFiles(files.filter(id => id.startsWith(repo + "/frontend/node_modules/")));
      },
    }],
    resolve: {
      alias: [
        { find: "@queue-product", replacement: path.join(repo, "frontend/src.v2") },
        { find: "react", replacement: path.dirname(require.resolve("react/package.json")) },
        { find: "react-dom", replacement: path.dirname(require.resolve("react-dom/package.json")) },
        { find: /^prosemirror-state$/, replacement: path.join(repo, "frontend/node_modules/prosemirror-state/dist/index.js") },
        { find: /^prosemirror-view$/, replacement: path.join(repo, "frontend/node_modules/prosemirror-view/dist/index.js") },
        { find: /^prosemirror-view\/style\/prosemirror\.css$/, replacement: path.join(repo, "frontend/node_modules/prosemirror-view/style/prosemirror.css") },
      ],
      dedupe: ["react", "react-dom", "prosemirror-state", "prosemirror-view"],
    },
    define: { "import.meta.env.VITE_API_BASE_URL": JSON.stringify("https://queue-remaining-api.invalid"),
      "import.meta.env.VITE_WS_BASE_URL": JSON.stringify("wss://queue-remaining-forbidden.invalid") },
    build: { outDir: path.join(attempt, "dist"), emptyOutDir: false, minify: false, sourcemap: false, reportCompressedSize: false },
  });
  await verifyFiles(sources); await verifyFiles(dependencies); await preflight();
  await fs.writeFile(path.join(attempt, "SOURCE-MODULES.json"), JSON.stringify(sources, null, 2) + "\n", { flag: "wx" });
  await fs.writeFile(path.join(attempt, "DEPENDENCY-MODULES.json"), JSON.stringify(dependencies, null, 2) + "\n", { flag: "wx" });
  await fs.writeFile(path.join(attempt, "BUILD-RESULT.json"), JSON.stringify({ pre, sources, dependencies }, null, 2) + "\n", { flag: "wx" });
}

// This worker entry is used only by the explicitly authorized runner. Importing
// this file, or a syntax-only check, does not build or launch the product.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4 || process.argv[2] !== "--owned-build-worker") throw new Error("Not an authorized build-worker invocation");
  try { await buildProbe(process.argv[3]); }
  catch (error) { console.error(error.stack || String(error)); process.exitCode = 1; }
}
