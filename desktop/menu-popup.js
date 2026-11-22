"use strict";

const NATIVE_MENU_KEYS = new Set(["file", "edit", "view", "help"]);

function popupApplicationMenu(menu, key, window) {
  return new Promise((resolve) => {
    menu.getMenuItemById(`minicode-menu-${key}`).submenu.popup({
      window,
      callback() {
        if (!window.isDestroyed()) window.focus();
        resolve();
      },
    });
  });
}

const IMAGE_CONTEXT_MENU_IDS = new Set([
  "open-image-in-new-tab", "copy-image-address", "add-to-chat", "copy-image",
  "open-in-file-manager", "download-a-copy",
]);

function popupImageContextMenu(Menu, items, position, window) {
  if (!Array.isArray(items) || items.length === 0 || items.length > IMAGE_CONTEXT_MENU_IDS.size
    || new Set(items.map(item => item?.id)).size !== items.length
    || items.some(item => !item || Object.keys(item).length !== 3 || !IMAGE_CONTEXT_MENU_IDS.has(item.id)
      || typeof item.label !== "string" || !item.label.trim() || item.label.length > 256 || typeof item.enabled !== "boolean")
    || !position || Object.keys(position).length !== 2 || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    throw new TypeError("Invalid image context menu");
  }
  if (window.isDestroyed()) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let selected = null;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.removeListener?.("closed", finish);
      if (!window.isDestroyed()) window.focus();
      resolve(selected);
    };
    const menu = Menu.buildFromTemplate(items.map(item => ({
      id: item.id, label: item.label, enabled: item.enabled,
      click: () => { if (item.enabled) selected = item.id; },
    })));
    const zoom = window.webContents.getZoomFactor();
    const bounds = window.getContentBounds();
    const coordinate = (value, limit) => Math.max(0, Math.min(limit - 1, Math.round(value * zoom)));
    window.once?.("closed", finish);
    try {
      menu.popup({ window, x: coordinate(position.x, bounds.width), y: coordinate(position.y, bounds.height), callback: finish });
    } catch (error) {
      window.removeListener?.("closed", finish);
      reject(error);
    }
  });
}

module.exports = { NATIVE_MENU_KEYS, popupApplicationMenu, IMAGE_CONTEXT_MENU_IDS, popupImageContextMenu };
