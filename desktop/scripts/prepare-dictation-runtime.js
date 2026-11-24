"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function prepareDictationRuntime(architecture = process.arch) {
  if (process.platform !== "darwin") return;
  const desktopRoot = path.resolve(__dirname, "..");
  const runtimeRoot = path.join(desktopRoot, "dictation-runtime");
  fs.mkdirSync(runtimeRoot, { recursive: true });
  execFileSync("/usr/bin/xcrun", ["swiftc", "-O", "-target",
    `${architecture === "arm64" ? "arm64" : "x86_64"}-apple-macosx14.0`,
    path.join(desktopRoot, "native", "native-window-support.swift"),
    path.join(desktopRoot, "native", "dictation-macos.swift"), "-o", path.join(runtimeRoot, "dictation-macos")], { stdio: "inherit" });
}

if (require.main === module) prepareDictationRuntime();
module.exports = { prepareDictationRuntime };
