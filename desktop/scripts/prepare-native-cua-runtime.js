"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function prepareNativeCuaRuntime(architecture = process.arch) {
  if (process.platform !== "darwin") return;
  const desktopRoot = path.resolve(__dirname, "..");
  const nativeArchitecture = architecture === "arm64" ? "aarch64" : "x86_64";
  const runtimeRoot = path.resolve(desktopRoot, "../backend/mcp/resources", `${nativeArchitecture}-apple-darwin`);
  fs.mkdirSync(runtimeRoot, { recursive: true });
  execFileSync("/usr/bin/xcrun", ["swiftc", "-O", "-target",
    `${architecture === "arm64" ? "arm64" : "x86_64"}-apple-macosx14.0`,
    path.join(desktopRoot, "native", "native-window-support.swift"),
    path.join(desktopRoot, "native", "cua-macos.swift"), "-o", path.join(runtimeRoot, "cua-macos")], { stdio: "inherit" });
}

if (require.main === module) prepareNativeCuaRuntime();
module.exports = { prepareNativeCuaRuntime };
