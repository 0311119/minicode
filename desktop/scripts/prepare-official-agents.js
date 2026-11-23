"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

function prepareOfficialAgents({ install = true, node = process.execPath } = {}) {
  const root = path.resolve(__dirname, "../../backend/official_agents/node");
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error("Official agent SDKs require Node.js >=22.13");
  if (install) {
    const npmCli = process.env.npm_execpath;
    if (npmCli && fs.existsSync(npmCli)) {
      execFileSync(node, [npmCli, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" });
    } else {
      execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
        cwd: root, stdio: "inherit", shell: process.platform === "win32",
      });
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  for (const name of Object.keys(manifest.dependencies)) {
    const installed = JSON.parse(fs.readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8"));
    if (installed.version !== manifest.dependencies[name]) throw new Error(`Official agent SDK version mismatch: ${name}`);
  }
  // backend extraResources keeps this directory outside app.asar, including
  // SDK chunks and native/platform optional packages selected on this host.
  execFileSync(node, ["--input-type=module", "-e",
    "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url); require('@cursor/sdk'); await Promise.all(['@muse-code/sdk','@opencode-ai/sdk/v2','@opencode/client','@anthropic-ai/claude-agent-sdk'].map(x=>import(x)));"],
  { cwd: root, stdio: "inherit", env: { ...process.env, ...(node !== process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}) } });
}

if (require.main === module) prepareOfficialAgents({ install: !process.argv.includes("--verify-only") });
module.exports = { prepareOfficialAgents };
