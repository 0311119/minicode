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

  function releaseOwner(id) {
    owners.delete(id);
    syncPower();
    refreshMenu();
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
  }

  function dispose() {
    owners.clear();
    catalogs.clear();
    syncPower();
    tray?.destroy();
    tray = null;
  }

  return { update, releaseOwner, syncPreferences, dispose };
}

module.exports = { createTaskPresence };
