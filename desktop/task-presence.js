"use strict";

function createTaskPresence({ app, Tray, Menu, nativeImage, powerSaveBlocker, getPreferences,
  iconPath, onOpenApp, onNewChat, onOpenThread, onError, platform = process.platform }) {
  const owners = new Map();
  const catalogs = new Map();
  const trackedContents = new Set();
  let tray = null;
  let blockerId = null;

  const label = (zh, en) => /^zh(?:[-_](?:cn|sg|hans.*))?$/i.test(getPreferences().localeOverride ?? app.getLocale()) ? zh : en;
  const invoke = action => { void action().catch(onError); };
  const threadKey = thread => `${thread.remoteHostId ?? "local"}:${thread.conversationId}`;
  const uniqueThreads = threads => [...new Map(threads.map(thread => [threadKey(thread), thread])).values()];
  const withHost = (threads, remoteHostId) => threads.map(thread => ({ ...thread, remoteHostId }));

  function threadItem(thread) {
    const title = Array.from(thread.title);
    return {
      label: title.length <= 35 ? thread.title : `${title.slice(0, 34).join("").trimEnd()}…`,
      sublabel: thread.isProjectless ? label("聊天", "Chats") : thread.projectLabel,
      click: () => invoke(() => onOpenThread(thread)),
    };
  }

  function group(title, threads) {
    if (threads.length === 0) return [];
    return [
      { label: title, enabled: false },
      ...threads.slice(0, 3).map(threadItem),
      ...(threads.length > 3 ? [{ label: label("更多", "More"), submenu: threads.slice(3).map(threadItem) }] : []),
    ];
  }

  function refreshMenu() {
    if (!tray) return;
    const inventories = [...catalogs.values()];
    const groups = [
      group(label("正在运行", "Running"), uniqueThreads([...owners.values()].flatMap(owner => owner.runningThreads))),
      group(label("未读", "Unread"), uniqueThreads(inventories.flatMap(catalog => catalog.unreadThreads))),
      group(label("已置顶", "Pinned"), uniqueThreads(inventories.flatMap(catalog => catalog.pinnedThreads))),
      group(label("最近", "Recent"), uniqueThreads(inventories.flatMap(catalog => catalog.recentThreads))),
    ].filter(items => items.length > 0);
    const threads = groups.flatMap((items, index) => index === 0 ? items : [{ type: "separator" }, ...items]);
    tray.setContextMenu(Menu.buildFromTemplate([
      ...threads,
      ...(threads.length ? [{ type: "separator" }] : []),
      { label: label("新聊天", "New Chat"), click: () => invoke(onNewChat) },
      { type: "separator" },
      { label: label("打开 MiniCode", "Open MiniCode"), click: () => invoke(onOpenApp) },
      { type: "separator" },
      { label: label("退出 MiniCode", "Quit MiniCode"), click: () => app.quit() },
    ]));
  }

  function syncPower() {
    const block = getPreferences().preventSleepWhileRunning && [...owners.values()].some(owner => owner.hasRunningLocalTask);
    if (block && blockerId === null) blockerId = powerSaveBlocker.start("prevent-app-suspension");
    else if (!block && blockerId !== null) {
      powerSaveBlocker.stop(blockerId);
      blockerId = null;
    }
  }

  function syncBadge() {
    const unreadCount = uniqueThreads([...catalogs.values()].flatMap(catalog => catalog.unreadThreads)).length;
    if (typeof app.setBadgeCount === "function") app.setBadgeCount(unreadCount);
    if (platform === "darwin" && app.dock && typeof app.dock.setBadge === "function") {
      app.dock.setBadge(unreadCount > 0 ? String(unreadCount) : "");
    }
  }

  function releaseOwner(id) {
    owners.delete(id);
    syncPower();
    refreshMenu();
    syncBadge();
  }

  function update(contents, snapshot, remoteHostId = null) {
    if (!trackedContents.has(contents.id)) {
      trackedContents.add(contents.id);
      contents.once("destroyed", () => {
        trackedContents.delete(contents.id);
        releaseOwner(contents.id);
      });
    }
    const catalog = {
      runningThreads: withHost(snapshot.runningThreads, remoteHostId),
      unreadThreads: withHost(snapshot.unreadThreads, remoteHostId),
      pinnedThreads: withHost(snapshot.pinnedThreads, remoteHostId),
      recentThreads: withHost(snapshot.recentThreads, remoteHostId),
    };
    catalogs.set(remoteHostId, catalog);
    owners.set(contents.id, { runningThreads: catalog.runningThreads, hasRunningLocalTask: !remoteHostId && snapshot.hasRunningLocalTask });
    syncPower();
    refreshMenu();
    syncBadge();
  }

  function updateThreadTitle(remoteHostId, conversationId, title) {
    if (!conversationId || typeof title !== "string") return false;
    const catalog = catalogs.get(remoteHostId ?? null);
    if (!catalog) return false;
    let updated = false;
    for (const bucket of ["runningThreads", "unreadThreads", "pinnedThreads", "recentThreads"]) {
      for (const thread of catalog[bucket]) {
        if (thread.conversationId === conversationId && thread.title !== title) {
          thread.title = title;
          updated = true;
        }
      }
    }
    if (updated) refreshMenu();
    return updated;
  }

  function syncPreferences() {
    if (platform === "darwin" && getPreferences().macMenuBarEnabled) {
      if (!tray) {
        const icon = nativeImage.createFromPath(iconPath).resize({ width: 22, height: 22 });
        icon.setTemplateImage(true);
        tray = new Tray(icon);
        tray.setToolTip(app.getName());
      }
      refreshMenu();
    } else if (tray) {
      tray.destroy();
      tray = null;
    }
    syncPower();
    syncBadge();
  }

  function dispose() {
    owners.clear();
    catalogs.clear();
    syncPower();
    syncBadge();
    tray?.destroy();
    tray = null;
  }

  return { update, updateThreadTitle, releaseOwner, syncPreferences, dispose };
}

module.exports = { createTaskPresence };
