"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { countFolderFiles, FOLDER_FILE_COUNT_LIMIT } = require("./folder-file-count");
const security = require("./security");

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "minicode-folder-count-"));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  return directory;
}

function countWithMetadata(metadata) {
  const moduleBox = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "folder-file-count.js"), "utf8"), {
    module: moduleBox,
    require: name => name === "node:fs/promises" ? metadata : require(name),
  });
  return moduleBox.exports.countFolderFiles;
}

test("counts recursive regular files including hidden files and dependency directories without reading contents", async t => {
  const directory = temporaryDirectory(t);
  const contents = new Map([
    ["top.bin", Buffer.from([0, 127, 255])], [".hidden", Buffer.from("hidden")],
    ["nested/deeper/source.txt", Buffer.from("nested source")], [".git/config", Buffer.from("git metadata")],
    ["node_modules/package/index.js", Buffer.from("module.exports = 1;")],
  ]);
  for (const [relative, bytes] of contents) {
    const file = path.join(directory, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const count = countWithMetadata({ ...fs.promises,
    readFile() { assert.fail("Counting a folder must not read file contents"); },
    open() { assert.fail("Counting a folder must not open file contents"); },
  });
  assert.equal(await count(directory), 5);
  for (const [relative, bytes] of contents) assert.deepEqual(fs.readFileSync(path.join(directory, relative)), bytes);
  const empty = path.join(directory, "empty"); fs.mkdirSync(empty);
  assert.equal(await countFolderFiles(empty), 0);
});

test("does not follow file, directory or cyclic symbolic links", {
  skip: process.platform === "win32" ? "Creating symbolic links requires Windows host privileges" : false,
}, async t => {
  const directory = temporaryDirectory(t), folder = path.join(directory, "folder"), outside = path.join(directory, "outside");
  fs.mkdirSync(folder); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(folder, "regular.txt"), "regular");
  fs.writeFileSync(path.join(outside, "outside.txt"), "outside");
  fs.symlinkSync(path.join(outside, "outside.txt"), path.join(folder, "file-link"));
  fs.symlinkSync(outside, path.join(folder, "directory-link"), "dir");
  fs.symlinkSync(folder, path.join(folder, "cycle"), "dir");
  assert.equal(await countFolderFiles(folder), 1);
});

test("caps the combined recursive count at 1,000 regular files", async t => {
  const directory = temporaryDirectory(t);
  for (const name of ["first", "second"]) {
    const child = path.join(directory, name); fs.mkdirSync(child);
    for (let index = 0; index < 505; index++) fs.writeFileSync(path.join(child, String(index)), "unchanged");
  }
  assert.equal(await countFolderFiles(directory), FOLDER_FILE_COUNT_LIMIT);
  assert.equal(fs.readdirSync(path.join(directory, "second")).length, 505);
});

test("returns null rather than an incomplete count when the shared 1,000-directory budget is exhausted", async t => {
  const directory = temporaryDirectory(t);
  fs.writeFileSync(path.join(directory, "000-file"), "one regular file");
  for (let index = 0; index < 1000; index++) fs.mkdirSync(path.join(directory, "directory-" + String(index).padStart(4, "0")));
  assert.equal(await countFolderFiles(directory), 1);
  fs.mkdirSync(path.join(directory, "directory-1000"));
  assert.equal(await countFolderFiles(directory), null);
});

test("preserves real readDirectory and lstat errors as rejected requests", async t => {
  const directory = temporaryDirectory(t), child = path.join(directory, "child"); fs.mkdirSync(child);
  const readError = Object.assign(new Error("EIO: directory read refused"), { code: "EIO" });
  await assert.rejects(countWithMetadata({ ...fs.promises, readdir: async () => { throw readError; } })(directory), error => error === readError);
  const statError = Object.assign(new Error("EACCES: child metadata refused"), { code: "EACCES" });
  await assert.rejects(countWithMetadata({ ...fs.promises, lstat: async () => { throw statError; } })(directory), error => error === statError);
  await assert.rejects(countFolderFiles(path.join(directory, "missing")), { code: "ENOENT" });
});

test("skips a directory that becomes a symlink between enumeration and lstat", {
  skip: process.platform === "win32" ? "Creating symbolic links requires Windows host privileges" : false,
}, async t => {
  const directory = temporaryDirectory(t), folder = path.join(directory, "folder"), child = path.join(folder, "child");
  const outside = path.join(directory, "outside");
  fs.mkdirSync(child, { recursive: true }); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "unrelated.txt"), "unrelated");
  const count = countWithMetadata({ ...fs.promises, lstat: async target => {
    if (target === child) { fs.rmdirSync(child); fs.symlinkSync(outside, child, "dir"); }
    return fs.promises.lstat(target);
  } });
  assert.equal(await count(folder), 0);
});

test("preload and native IPC return real counts without changing sender ownership or the read and trust ledgers", async t => {
  const directory = temporaryDirectory(t), folder = path.join(directory, "outside-workspace"), file = path.join(folder, "private.bin");
  fs.mkdirSync(folder); const bytes = Buffer.from([13, 0, 255]); fs.writeFileSync(file, bytes);
  const ledger = path.join(directory, "trusted-workspaces.json"), ledgerBytes = Buffer.from(JSON.stringify({ version: 1, roots: [] }));
  fs.writeFileSync(ledger, ledgerBytes);
  security.init({ initialRoots: [], readOnlyRoots: [], userOutputRoots: [], trustedRootsFile: ledger });
  t.after(() => security.init({ initialRoots: [], readOnlyRoots: [], userOutputRoots: [] }));
  const handlers = new Map(), invoked = [], frame = {}, contents = { id: 118, mainFrame: frame };
  const window = { webContents: contents, isDestroyed: () => false }, event = { sender: contents, senderFrame: frame };
  const moduleBox = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "ipc-handlers.js"), "utf8"), {
    module: moduleBox, process, console,
    require: name => name === "electron" ? { ipcMain: { on() {}, handle: (channel, handler) => handlers.set(channel, handler) } } : require(name),
  });
  moduleBox.exports.init({ getWindowForSender: sender => sender === contents ? window : null, getWindowRecord: () => ({}) });
  moduleBox.exports.registerIpcHandlers();
  let runtime;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "preload.js"), "utf8"), {
    require: () => ({ ipcRenderer: { on() {}, sendSync: () => ({}), invoke: async (channel, ...args) => {
      invoked.push({ channel, args }); return handlers.get(channel)(event, ...args);
    } }, contextBridge: { exposeInMainWorld: (_key, value) => { runtime = value; } } }),
    process: { env: {}, argv: [], contextIsolated: true, platform: process.platform, arch: process.arch }, window: {}, console,
  });
  assert.equal(await runtime.desktop.attachments.countFolderFiles(folder), 1);
  assert.deepEqual(invoked, [{ channel: "minicode:attachments:countFolderFiles", args: [folder] }]);
  const count = handlers.get("minicode:attachments:countFolderFiles");
  assert.throws(() => count({ sender: contents, senderFrame: {} }, folder), { code: "ERR_UNTRUSTED_IPC_SENDER" });
  assert.throws(() => count({ sender: { id: 999 }, senderFrame: frame }, folder), { code: "ERR_UNTRUSTED_IPC_SENDER" });
  await assert.rejects(runtime.desktop.attachments.countFolderFiles(path.join(folder, "missing")), { code: "ENOENT" });
  for (const target of [folder, file]) {
    assert.equal(security.isReadablePath(target), false);
    assert.equal(security.isWithinTrustedWorkspace(target), false);
  }
  await assert.rejects(runtime.desktop.fs.readFile(file), /outside the trusted workspace/);
  assert.deepEqual(fs.readFileSync(file), bytes); assert.deepEqual(fs.readFileSync(ledger), ledgerBytes);
});
