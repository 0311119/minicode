"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { EventEmitter } = require("node:events");

const { DEFAULT_WINDOW_STATE, isTrustedRendererUrl } = require("./window-manager");

test("renderer navigation stays on the configured development origin", () => {
  const target = { type: "url", value: "http://127.0.0.1:5173/" };

  assert.equal(isTrustedRendererUrl(target, "http://127.0.0.1:5173/settings"), true);
  assert.equal(isTrustedRendererUrl(target, "http://127.0.0.1:8000/"), false);
  assert.equal(isTrustedRendererUrl(target, "https://example.com/"), false);
});

test("packaged renderer navigation stays on the exact local entry file", () => {
  const entry = path.resolve("frontend", "dist", "index.html");
  const entryUrl = new URL(`file:///${entry.replace(/\\/g, "/")}`).toString();
  const otherUrl = new URL(`file:///${path.resolve("other.html").replace(/\\/g, "/")}`).toString();

  assert.equal(isTrustedRendererUrl({ type: "file", value: entry }, entryUrl), true);
  assert.equal(isTrustedRendererUrl({ type: "file", value: entry }, otherUrl), false);
});

test("default and minimum bounds of a standard main window align with Codex Desktop (1280x820 / min 480x600)", async () => {
  assert.equal(DEFAULT_WINDOW_STATE.width, 1280);
  assert.equal(DEFAULT_WINDOW_STATE.height, 820);
  assert.equal(DEFAULT_WINDOW_STATE.minWidth, 480);
  assert.equal(DEFAULT_WINDOW_STATE.minHeight, 600);

  const createdOptions = [];
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), "mc-win-bounds-"));
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      createdOptions.push(options);
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
    }
    loadFile() { return Promise.resolve(); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return false; }
    isMaximized() { return false; }
    getNormalBounds() { return { x: 0, y: 0, width: DEFAULT_WINDOW_STATE.width, height: DEFAULT_WINDOW_STATE.height }; }
    getBounds() { return { x: 0, y: 0, width: DEFAULT_WINDOW_STATE.width, height: DEFAULT_WINDOW_STATE.height }; }
    once(event, handler) { return super.once(event, handler); }
  }
  const fakeElectron = {
    app: { isPackaged: false, getPath: () => tmpUserData },
    BrowserWindow: FakeBrowserWindow,
    shell: {},
    dialog: {},
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
  };
  const electronId = require.resolve("electron");
  const windowManagerId = require.resolve("./window-manager");
  const originalElectron = require.cache[electronId];
  require.cache[electronId] = { id: electronId, filename: electronId, loaded: true, exports: fakeElectron };
  delete require.cache[windowManagerId];
  try {
    const fresh = require("./window-manager");
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mc-app-root-"));
    const distFile = path.join(appRoot, "frontend", "dist", "index.html");
    fs.mkdirSync(path.dirname(distFile), { recursive: true });
    fs.writeFileSync(distFile, "<html></html>");
    fresh.init({ getAppRoot: () => appRoot, preloadFile: path.join(appRoot, "preload.js"), isHttpUrl: () => false });
    await fresh.createNewWindow({ windowOwnerId: "primary" });
    assert.equal(createdOptions.length, 1);
    assert.equal(createdOptions[0].width, 1280);
    assert.equal(createdOptions[0].height, 820);
    assert.equal(createdOptions[0].minWidth, 480);
    assert.equal(createdOptions[0].minHeight, 600);
    fs.rmSync(appRoot, { recursive: true, force: true });
  } finally {
    delete require.cache[windowManagerId];
    if (originalElectron) require.cache[electronId] = originalElectron;
    else delete require.cache[electronId];
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
});
