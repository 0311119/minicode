"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createTaskPresence } = require("./task-presence");

function fixture(platform = "darwin") {
  const prefs = { macMenuBarEnabled: true, preventSleepWhileRunning: false, localeOverride: "en-US" };
  const trays = [], power = [], actions = [], errors = [];
  class Tray {
    constructor(icon) { this.icon = icon; this.destroyed = false; trays.push(this); }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }
  const presence = createTaskPresence({
    app: { getName: () => "MiniCode", getLocale: () => "en-US", quit: () => actions.push("quit") },
    Tray, Menu: { buildFromTemplate: template => template },
    nativeImage: { createFromPath: path => ({ resize: dimensions => ({ path, dimensions, setTemplateImage(value) { this.template = value; } }) }) },
    powerSaveBlocker: { start: type => { power.push(["start", type]); return power.length; }, stop: id => power.push(["stop", id]) },
    getPreferences: () => prefs, iconPath: "owned-trayTemplate.png", platform,
    onOpenApp: async () => actions.push("open"), onNewChat: async () => actions.push("new"),
    onOpenThread: async thread => actions.push(thread), onError: error => errors.push(error),
  });
  const contents = id => Object.assign(new EventEmitter(), { id });
  const snapshot = (patch = {}) => ({ hasRunningLocalTask: false, runningThreads: [], unreadThreads: [], pinnedThreads: [], recentThreads: [], ...patch });
  const thread = (id, title = id) => ({ conversationId: id, title, projectLabel: "Original workspace", isProjectless: false });
  return { presence, prefs, trays, power, actions, errors, contents, snapshot, thread };
}

test("blocks application suspension only for enabled, real local task owners and releases the last owner", () => {
  const f = fixture();
  const first = f.contents(1), second = f.contents(2), remote = f.contents(3);
  f.presence.update(first, f.snapshot({ hasRunningLocalTask: true }));
  assert.deepEqual(f.power, []);
  f.prefs.preventSleepWhileRunning = true;
  f.presence.syncPreferences();
  f.presence.update(second, f.snapshot({ hasRunningLocalTask: true }));
  assert.deepEqual(f.power, [["start", "prevent-app-suspension"]]);
  f.presence.releaseOwner(first.id);
  assert.equal(f.power.length, 1);
  second.emit("destroyed");
  assert.deepEqual(f.power, [["start", "prevent-app-suspension"], ["stop", 1]]);
  f.presence.update(remote, f.snapshot({ hasRunningLocalTask: true }), "remote-original-host");
  assert.equal(f.power.length, 2);
  f.presence.update(first, f.snapshot({ hasRunningLocalTask: true }));
  f.prefs.preventSleepWhileRunning = false;
  f.presence.syncPreferences();
  assert.deepEqual(f.power.slice(2), [["start", "prevent-app-suspension"], ["stop", 3]]);
  f.presence.dispose();
  assert.equal(f.trays[0].destroyed, true);
});

test("uses the native template icon, source group ordering, three visible threads and full thread identity", async () => {
  const f = fixture();
  const sender = f.contents(7);
  const longTitle = "这是一个保留真实完整名称且在菜单中按字符缩略的会话标题这是一个很长的标题";
  f.presence.update(sender, f.snapshot({
    runningThreads: [f.thread("run")], unreadThreads: [f.thread("unread")],
    pinnedThreads: [f.thread("pin")], recentThreads: [f.thread("recent", longTitle), ...[2, 3, 4, 5].map(id => f.thread(`recent-${id}`))],
  }));
  f.presence.syncPreferences();
  const tray = f.trays[0];
  assert.equal(tray.icon.template, true);
  assert.deepEqual(tray.icon.dimensions, { width: 22, height: 22 });
  assert.deepEqual(tray.menu.filter(item => item.enabled === false).map(item => item.label), ["Running", "Unread", "Pinned", "Recent"]);
  const more = tray.menu.find(item => item.label === "More");
  assert.equal(more.submenu.length, 2);
  const recent = tray.menu.find(item => item.label?.endsWith("…"));
  assert.equal(Array.from(recent.label).length, 35);
  recent.click();
  tray.menu.find(item => item.label === "New Chat").click();
  tray.menu.find(item => item.label === "Open MiniCode").click();
  tray.menu.find(item => item.label === "Quit MiniCode").click();
  await Promise.resolve();
  assert.equal(f.actions[0].title, longTitle);
  assert.equal(f.actions[0].conversationId, "recent");
  assert.equal(f.actions[0].remoteHostId, null);
  assert.deepEqual(f.actions.slice(1), ["new", "open", "quit"]);
  sender.emit("destroyed");
  assert.equal(tray.menu.some(item => item.label === "Running"), false);
  assert.equal(tray.menu.some(item => item.label === "Pinned"), true);
  f.prefs.macMenuBarEnabled = false;
  f.presence.syncPreferences();
  assert.equal(tray.destroyed, true);
  f.prefs.macMenuBarEnabled = true;
  f.prefs.localeOverride = "zh-CN";
  f.presence.syncPreferences();
  assert.equal(f.trays.length, 2);
  assert.equal(f.trays[1].menu.some(item => item.label === "新聊天"), true);
  assert.deepEqual(f.errors, []);
  f.presence.dispose();
});

test("deduplicates matching running observers without confusing equal IDs on different hosts", async () => {
  const f = fixture();
  f.presence.syncPreferences();
  const first = f.contents(1), second = f.contents(2), remote = f.contents(3);
  const same = f.snapshot({ runningThreads: [f.thread("same")] });
  f.presence.update(first, same);
  f.presence.update(second, same);
  f.presence.update(remote, same, "ssh-original");
  const tray = f.trays[0];
  assert.equal(tray.menu.filter(item => item.label === "same").length, 2);
  f.presence.releaseOwner(first.id);
  assert.equal(tray.menu.filter(item => item.label === "same").length, 2);
  tray.menu.filter(item => item.label === "same")[1].click();
  await Promise.resolve();
  assert.equal(f.actions[0].remoteHostId, "ssh-original");
  f.presence.dispose();
});

test("keeps the menu bar setting specific to macOS", () => {
  for (const platform of ["linux", "win32"]) {
    const f = fixture(platform);
    f.presence.syncPreferences();
    assert.deepEqual(f.trays, []);
    f.presence.dispose();
  }
});
