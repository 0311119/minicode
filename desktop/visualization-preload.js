"use strict";

const { ipcRenderer } = require("electron");
const GUEST_CHANNEL = "minicode:visualization:guest-init";
const REQUIRED = ["navigate", "notifyMcpAppsHostContext", "notifyMcpAppsToolCancelled",
  "notifyMcpAppsToolInput", "notifyMcpAppsToolResult", "requestMcpAppsResourceTeardown",
  "runWidgetCode", "setAdditionalGlobals", "setSafeArea", "setTheme", "setWidgetData", "setWidgetView"];
const OPTIONAL = ["applyAutofillCandidate", "getCurrentPath", "notifyMcpAppsMcpNotification",
  "prepareEnvironment", "runUserCode", "screenshot", "stop"];
const isPort = value => value !== null && typeof value === "object"
  && typeof value.postMessage === "function" && typeof value.start === "function";
const url = new URL(window.location.href);
const origin = `${url.protocol}//${url.host}`;
const initId = new URLSearchParams(url.hash.slice(1)).get("initId");
const sandboxId = new URLSearchParams(url.hash.slice(1)).get("sandboxId");
const validIdentity = url.protocol === "minicode-visualization:"
  && /^codex-inline-visualization-[a-f0-9]{16}$/.test(url.hostname)
  && url.port === "" && url.username === "" && url.password === ""
  && url.pathname === "/" && url.searchParams.get("app") === "skybridge"
  && [initId, sandboxId].every(value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value));
let initialized = false;

/** F6B1 / native guest preload: only the bound main document can send init. */
window.addEventListener("message", event => {
  if (!validIdentity || window.location.origin !== origin || event.source !== window
    || initialized || event.data?.type !== "init") return;
  const { ports, replyPort } = event.data;
  if (ports === null || typeof ports !== "object" || !isPort(replyPort)
    || REQUIRED.some(name => !isPort(ports[name]))) return;
  const portNames = [...REQUIRED, ...OPTIONAL].filter(name => isPort(ports[name]));
  initialized = true;
  ipcRenderer.postMessage(GUEST_CHANNEL, { type: "init", origin, initId, portNames },
    [...portNames.map(name => ports[name]), replyPort]);
});
