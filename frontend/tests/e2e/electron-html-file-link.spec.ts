/** Only the loopback model is deterministic. VM, nested IO, WebSocket,
 * Markdown, workspace HTTP, IPC and WebContentsView use production code. */
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { electronFrontendEnv, frontendFile, pythonExecutable } from "./electron-fixtures";

type Fact = Record<string, any>;
type WireMessage = { role: string; content: string | Array<{ text?: string }> };
type ProviderRequest = { model: string; messages: WireMessage[]; tools?: Array<{ function: { name: string } }> };
const repoRoot = path.resolve(import.meta.dirname, "../../..");
const desktopRoot = path.join(repoRoot, "desktop");
const electronExecutable = createRequire(path.join(desktopRoot, "package.json"))("electron") as string;
const evidenceRoot = path.resolve(process.env.MINICODE_HTML_LINK_E2E_EVIDENCE_ROOT
  || path.join(repoRoot, "artifacts", "html-file-link-e2e"));
const fixtureModel = "minicode-html-file-link-loopback";
const linkLabel = "苍狼逐北 · 动态战场 HTML";
const locatedLabel = "定位到第 6 行";
const documentMarker = "PROJECTION_HTML_DOCUMENT";
const finalMarker = "HTML_FILE_LINK_COMPLETE";
const html = [
  "<!doctype html>",
  '<html lang="zh-CN">',
  `<head><meta charset="utf-8"><title>${linkLabel}</title></head>`,
  "<body>",
  "<main>",
  `<h1 id="real-html-marker">${documentMarker}</h1>`,
  "<p>这份 HTML 来自生产 VM 的真实 write_file 与 read_file。</p>",
  "</main>",
  "</body>",
  "</html>",
  "",
].join("\n");

function messageText(message: WireMessage): string {
  return typeof message.content === "string" ? message.content : message.content.map(part => part.text || "").join("\n");
}

function nativeCodeReport(text: string): Fact | undefined {
  const header = /^(?:Script running with cell ID ([^\n]+)|Script (completed|failed|terminated))\nWall time [^\n]+\nOutput:\n/.exec(text);
  if (!header) return undefined;
  return { status: header[1] ? "running" : header[2], cellId: header[1], output: text.slice(header[0].length) };
}

class HtmlLinkProvider {
  readonly requests: Fact[] = [];
  readonly failures: Fact[] = [];
  readonly code: string;
  readonly markdown: string;
  stage = 0;
  constructor(readonly filename: string) {
    this.code = [
      `text(await tools.write_file(${JSON.stringify({ file_path: filename, content: html })}));`,
      `text(await tools.read_file(${JSON.stringify({ file_path: filename })}));`,
    ].join("\n");
    this.markdown = `Verified deliverable: [${linkLabel}](<${filename}>)\n\n`
      + `定位查看：[${locatedLabel}](<${filename}:6:1>)\n\n${finalMarker}`;
  }
  readonly server = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ object: "list", data: [{ id: fixtureModel, object: "model", owned_by: "controlled-test" }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ProviderRequest;
    const tools = body.tools?.map(tool => tool.function.name) || [];
    const main = tools.length > 0 && body.messages.some(message => message.role === "user"
      && messageText(message).includes("HTML_FILE_LINK_TASK"));
    const toolMessage = body.messages.findLast(message => message.role === "tool");
    const toolText = toolMessage ? messageText(toolMessage) : "";
    const report = nativeCodeReport(toolText);
    const index = this.requests.length;
    this.requests.push({ at: Date.now(), main, stage: this.stage, model: body.model, tools, toolText, report });
    let content = "", failure = "";
    let calls: Fact[] = [];
    const call = (name: string, args: Fact) => {
      if (!tools.includes(name)) { failure = `Production schema ${name} was not exposed`; return; }
      calls = [{ id: `html-link-${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } }];
    };
    if (!main) content = "HTML 文件链接验收";
    else if (tools.includes("write_file") || tools.includes("read_file")) {
      failure = "code_mode_only exposed direct nested IO tools";
    } else if (report?.status === "running") {
      call("tool_wait", { cell_id: report.cellId, yield_time_ms: 10000, max_tokens: 8000 });
    } else if (this.stage === 0) {
      this.stage = 1;
      call("tool_exec", { code: this.code, yield_time_ms: 10000, max_output_tokens: 8000 });
    } else if (report?.status !== "completed" || !report.output.includes(documentMarker)) {
      failure = "The real completed VM report did not contain the written/read HTML bytes";
    } else content = this.markdown;
    if (failure) {
      this.failures.push({ at: Date.now(), index, message: failure });
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: failure, type: "html_link_fixture_contract_error" } }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const stream = (delta: Fact, finishReason: string | null) => response.write(`data: ${JSON.stringify({
      id: `chatcmpl-html-link-${index}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: fixtureModel,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`);
    stream({ role: "assistant" }, null);
    if (content) stream({ content }, null);
    if (calls.length) stream({ tool_calls: calls.map((item, toolIndex) => ({ index: toolIndex, ...item })) }, null);
    stream({}, calls.length ? "tool_calls" : "stop");
    response.end("data: [DONE]\n\n");
  });
  async start() {
    await new Promise<void>(resolve => this.server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as { port: number }).port}/v1`;
  }
  async close() { await new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve())); }
}

async function availablePort() {
  const server = createPortServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function launch(profile: string, providerUrl: string) {
  const { ELECTRON_RUN_AS_NODE: _nodeMode, ...environment } = process.env;
  return electron.launch({ executablePath: electronExecutable, args: [path.join(desktopRoot, "main.js")], cwd: desktopRoot,
    env: { ...environment, MINICODE_USER_DATA_DIR: profile, MINICODE_STATE_ROOT: profile,
      MINICODE_PYTHON: pythonExecutable(), MINICODE_BACKEND_PORT: String(await availablePort()),
      ...electronFrontendEnv(), MINICODE_DISABLE_HARDWARE_ACCELERATION: "1",
      MINICODE_SYSTEM_CONFIG_FILE: path.join(profile, "absent-system.toml"), MINICODE_REQUIREMENTS_FILE: path.join(profile, "absent-requirements.toml"),
      MINICODE_MANAGED_SETTINGS_DIR: path.join(profile, "managed"), LLM_PROVIDER: "custom", CUSTOM_API_KEY: "controlled-loopback-key",
      CUSTOM_BASE_URL: providerUrl, CUSTOM_MODEL: fixtureModel, CUSTOM_WIRE_API: "chat", CUSTOM_REASONING_EFFORT: "", CUSTOM_SMALL_FAST_MODEL: "",
      CUSTOM_RESPONSES_REASONING_SUMMARY: "off", OPENAI_API_KEY: "", OPENAI_BASE_URL: "", OPENAI_MODEL: "",
      ANTHROPIC_API_KEY: "", ANTHROPIC_BASE_URL: "", ANTHROPIC_MODEL: "" } });
}

async function presentQaWindow(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow }) => {
    const qa = BrowserWindow.getAllWindows()[0];
    if (qa.isMinimized()) qa.restore();
    qa.showInactive();
  });
}

async function capture(app: ElectronApplication, page: Page, name: string) {
  await presentQaWindow(app);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter(animation => animation.playState === "running"
      && animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.allSettled(finite.map(animation => animation.finished));
  });
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(path.join(evidenceRoot, `${name}.png`), Buffer.from(png, "base64"));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
}

async function linkAppearance(link: Locator) {
  return link.evaluate(element => {
    const describe = (node: Element) => {
      const style = getComputedStyle(node);
      return { color: style.color, decoration: style.textDecorationLine, family: style.fontFamily,
        size: style.fontSize, weight: style.fontWeight, lineHeight: style.lineHeight,
        outlineStyle: style.outlineStyle, boxShadow: style.boxShadow };
    };
    const css = getComputedStyle(element);
    const root = element as HTMLElement;
    return { tag: root.tagName, role: root.getAttribute("role"), title: root.title,
      hovered: root.matches(":hover"), focused: root.matches(":focus-visible"),
      supportsHover: matchMedia("(hover: hover)").matches,
      colors: { default: css.getPropertyValue("--codex-link-primary-text").trim(),
        hover: css.getPropertyValue("--codex-link-primary-text-hover").trim() },
      nodes: { outer: describe(root), mention: describe(root.querySelector(".md-inline-file-mention")!),
        label: describe(root.querySelector(".md-file-chip-label")!), name: describe(root.querySelector(".md-file-chip-name")!) } };
  });
}

function rgbForHex(hex: string) {
  expect(hex).toMatch(/^#[a-f\d]{6}$/i);
  return `rgb(${[1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)).join(", ")})`;
}

async function nativePageObservation(app: ElectronApplication, url: string): Promise<Fact | null> {
  return app.evaluate(async ({ BrowserWindow }, expectedUrl) => {
    const qa = BrowserWindow.getAllWindows()[0];
    const child = qa.contentView.children.find(view => "webContents" in view
      && (view as Electron.WebContentsView).webContents.getURL() === expectedUrl) as Electron.WebContentsView | undefined;
    if (!child || child.webContents.isLoading()) return null;
    return { windowId: qa.id, webContentsId: child.webContents.id, bounds: child.getBounds(),
      url: child.webContents.getURL(), title: child.webContents.getTitle(), zoom: qa.webContents.getZoomFactor(),
      document: await child.webContents.executeJavaScript('({ title:document.title, marker:document.querySelector("#real-html-marker")?.textContent, url:location.href })') };
  }, url);
}

function coldTranscript(profile: string, conversationId: string): Fact {
  const script = [
    "import json,sys",
    "from pathlib import Path",
    "from backend.conversations.repository import ConversationRepository",
    "repository=ConversationRepository(Path(sys.argv[1]))",
    "record=repository.get_conversation(sys.argv[2])",
    "summary=repository.get_conversation_summary(sys.argv[2])",
    'print(json.dumps({"record":record.to_dict(),"summary":summary.to_dict()},ensure_ascii=False))',
  ].join("\n");
  return JSON.parse(execFileSync(pythonExecutable(), ["-c", script, path.join(profile, "data", "conversations"), conversationId], {
    cwd: repoRoot, env: { ...process.env, MINICODE_STATE_ROOT: profile }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  }));
}

test("HTML FILE LINK: real VM deliverable opens browser or located source with its actual owner", async () => {
  test.setTimeout(150_000);
  const testRoot = await mkdtemp(path.join(tmpdir(), "minicode-html-file-link-"));
  const profile = path.join(testRoot, "profile"), data = path.join(profile, "data");
  const workspacePath = path.join(testRoot, "AI测试");
  await mkdir(data, { recursive: true });
  await mkdir(workspacePath);
  const workspace = await realpath(workspacePath);
  const filename = path.join(workspace, "genghis-xiongnu.html"), fileUrl = pathToFileURL(filename).href;
  await mkdir(evidenceRoot, { recursive: true });
  await writeFile(path.join(profile, "desktop-preferences.json"), JSON.stringify({ localeOverride: "zh-CN", questionNotifications: false,
    confirmBeforeClose: "never", permissionNotifications: false, turnCompletionNotifications: "never" }));
  await writeFile(path.join(data, "active_workspace.json"), JSON.stringify({ root: workspace }));
  await writeFile(path.join(data, "trusted_workspaces.json"), JSON.stringify({ version: 1, roots: [workspace] }));
  await writeFile(path.join(profile, "settings.json"), JSON.stringify({ agent: { code_mode_only: true, max_iterations: 8 }, memory: { enabled: false } }));
  const provider = new HtmlLinkProvider(filename), incoming: Fact[] = [], outgoing: Fact[] = [], observations: Fact[] = [];
  const providerUrl = await provider.start();
  let app: ElectronApplication | undefined, page: Page | undefined;
  let conversationId = "", nativeEvents: Fact[] = [], durable: Fact | undefined, observerAttached = false;
  try {
    app = await launch(profile, providerUrl);
    page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      const qa = BrowserWindow.getAllWindows()[0];
      qa.webContents.setBackgroundThrottling(false);
      qa.setIgnoreMouseEvents(true);
      qa.setContentSize(1440, 960);
      qa.hide();
    });
    await expect.poll(() => page!.evaluate(() => Boolean((window as any).__zustandStore?.getState().isConnected)), { timeout: 60_000 }).toBe(true);
    expect(page.url()).toBe(pathToFileURL(frontendFile()).href);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    cdp.on("Network.webSocketFrameReceived", ({ response }) => { if (response.opcode === 1) incoming.push(JSON.parse(response.payloadData)); });
    cdp.on("Network.webSocketFrameSent", ({ response }) => { if (response.opcode === 1) outgoing.push(JSON.parse(response.payloadData)); });
    await page.evaluate(() => {
      const evidence = { events: [] as Fact[], unsubscribe: () => {} };
      evidence.unsubscribe = (window as any).__MINICODE_RUNTIME__.desktop.embeddedBrowser.onEvent((event: Fact) => {
        evidence.events.push({ at: Date.now(), event });
      });
      (window as any).__minicodeHtmlLinkObservation = evidence;
    });
    observerAttached = true;
    await page.evaluate(async root => {
      const state = (window as any).__zustandStore.getState();
      state.setWorkingDirectory(root);
      await state.createConversation({ bindWorkspace: true, workspaceRoot: root, appMode: "cowork" });
    }, workspace);
    await expect.poll(() => page!.evaluate(() => (window as any).__zustandStore.getState().conversationId), { timeout: 30_000 }).toBeTruthy();
    conversationId = await page.evaluate(() => (window as any).__zustandStore.getState().conversationId);
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().setPermissionMode("bypass"))).toBe(true);
    const composer = page.locator(".composer-input-region").getByRole("textbox", { name: "消息输入", exact: true });
    await composer.fill("HTML_FILE_LINK_TASK: 用代码模式创建并读回 HTML，然后提供普通链接与第 6 行定位链接。");
    await composer.press("Enter");
    const answer = page.locator('.assistant-cell-wrap[data-streaming="false"]').filter({ hasText: finalMarker });
    await expect(answer).toHaveCount(1, { timeout: 45_000 });
    await expect.poll(() => page!.evaluate(() => (window as any).__zustandStore.getState().isStreaming)).toBe(false);
    expect(provider.failures).toEqual([]);
    const vmCalls = incoming.filter(event => event.type === "tool_call" && event.name === "tool_exec" && event.args?.code === provider.code);
    expect(vmCalls).toHaveLength(1);
    const writes = incoming.filter(event => event.type === "tool_call" && event.name === "write_file");
    const reads = incoming.filter(event => event.type === "tool_call" && event.name === "read_file");
    expect(writes).toHaveLength(1);
    expect(reads).toHaveLength(1);
    expect(writes[0]).toMatchObject({ args: { file_path: filename, content: html }, call_source: { kind: "code_mode" } });
    expect(reads[0]).toMatchObject({ args: { file_path: filename }, call_source: { kind: "code_mode" } });
    for (const call of [writes[0], reads[0]]) {
      const results = incoming.filter(event => event.type === "tool_result" && event.id === call.id);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ status: "success", is_error: false });
    }
    const vmIds = new Set(incoming.filter(event => event.type === "tool_call" && ["tool_exec", "tool_wait"].includes(event.name)).map(event => event.id));
    const completed = incoming.filter(event => event.type === "tool_result" && vmIds.has(event.id)).map(event => JSON.parse(event.summary) as Fact)
      .filter(report => report.status === "completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].output.join("\n")).toContain(documentMarker);
    expect(completed[0].output_tool_call_ids).toEqual([writes[0].id, reads[0].id]);
    expect(provider.requests.some(request => request.main && request.report?.status === "completed"
      && request.report.output.includes(documentMarker))).toBe(true);
    expect(await readFile(filename, "utf8")).toBe(html);
    await writeFile(path.join(evidenceRoot, "generated-html.local.html"), await readFile(filename));
    await expect.poll(() => {
      durable = coldTranscript(profile, conversationId);
      return durable.record.transcript.filter((message: Fact) => message.role === "assistant" && message.content === provider.markdown).length;
    }).toBe(1);
    expect(durable!.record).toMatchObject({ id: conversationId, execution_cwd: workspace, workspace_root: workspace });
    expect(durable!.summary).toMatchObject({ id: conversationId, execution_cwd: workspace, workspace_root: workspace,
      message_count: durable!.record.transcript.length, summary: durable!.record.summary });
    expect(JSON.stringify(durable!.record.transcript)).toContain(documentMarker);
    const plain = answer.getByRole("button", { name: linkLabel, exact: true });
    const located = answer.getByRole("button", { name: locatedLabel, exact: true });
    await expect(plain).toHaveClass(/md-inline-file-link/);
    await expect(plain).toHaveAttribute("title", filename);
    await expect(located).toHaveAttribute("title", filename);
    await expect(answer).not.toContainText(`[${linkLabel}](<`);
    const draft = "HTML_LINK_UNSENT_DRAFT：保留这段输入与当前工作区。";
    await composer.fill(draft);
    const draftId = await page.evaluate(() => (window as any).__zustandStore.getState().activeConversationDraftId);
    await page.mouse.move(0, 0);
    const initial = await linkAppearance(plain);
    expect(initial.nodes.outer.color).toBe(rgbForHex(initial.colors.default));
    observations.push({ phase: "rendered-link", appearance: initial, durable,
      scale: await page.evaluate(() => ({ dpr: devicePixelRatio, width: innerWidth, height: innerHeight,
        fontUi: getComputedStyle(document.documentElement).getPropertyValue("--font-ui") })) });
    await capture(app, page, "00-real-vm-html-rendered-link-and-draft");

    await presentQaWindow(app);
    await plain.click();
    await expect.poll(() => page!.evaluate(() => (window as any).__zustandStore.getState().rightStackTab)).toBe("browser");
    const list = () => page!.evaluate(owner => (window as any).__MINICODE_RUNTIME__.desktop.embeddedBrowser.list({ conversationId: owner }), conversationId) as Promise<Fact[]>;
    await expect.poll(async () => (await list()).filter(target => target.url === fileUrl && target.title === linkLabel && !target.loading).length).toBe(1);
    const target = (await list()).find(item => item.url === fileUrl)!;
    expect(target.active).toBe(true);
    const address = page.getByRole("textbox", { name: "搜索或输入网址", exact: true });
    const defaultAddress = await address.inputValue();
    await address.focus();
    await expect(address).toHaveValue(fileUrl);
    await composer.focus();
    await expect(page.getByRole("tab", { name: linkLabel, exact: true })).toBeVisible();
    await expect.poll(() => page!.evaluate(({ id, owner }) => (window as any).__minicodeHtmlLinkObservation.events.some((entry: Fact) =>
      entry.event.id === id && entry.event.conversationId === owner && entry.event.conversation_id === owner), { id: target.id, owner: conversationId })).toBe(true);
    let nativePage: Fact | null = null;
    await expect.poll(async () => { nativePage = await nativePageObservation(app!, fileUrl); return nativePage?.document.marker; }).toBe(documentMarker);
    expect(nativePage!.url).toBe(fileUrl);
    expect(nativePage!.title).toBe(linkLabel);
    expect(nativePage!.document).toEqual({ title: linkLabel, marker: documentMarker, url: fileUrl });
    expect(nativePage!.bounds.width).toBeGreaterThan(0);
    expect(nativePage!.bounds.height).toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().workspaceFileTabs)).toEqual([]);
    observations.push({ phase: "plain-html-browser", target, nativePage, defaultAddress });
    const browserPng = await app.evaluate(async ({ BrowserWindow }, expectedUrl) => {
      const child = BrowserWindow.getAllWindows()[0].contentView.children.find(view => "webContents" in view
        && (view as Electron.WebContentsView).webContents.getURL() === expectedUrl) as Electron.WebContentsView;
      return (await child.webContents.capturePage()).toPNG().toString("base64");
    }, fileUrl);
    await writeFile(path.join(evidenceRoot, "01a-real-html-webcontents-view.png"), Buffer.from(browserPng, "base64"));
    await capture(app, page, "01-plain-click-real-native-html-browser");

    await presentQaWindow(app);
    const previewResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/workspace/browser-preview"
      && new URL(response.url()).searchParams.get("path") === "genghis-xiongnu.html");
    const modifier = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "Meta" : "Control");
    await plain.click({ modifiers: [modifier as "Meta" | "Control"] });
    const response = await previewResponse;
    expect(response.status()).toBe(200);
    const previewUrl = new URL(response.url()), previewBody = await response.json();
    expect(Object.fromEntries(previewUrl.searchParams)).toMatchObject({ conversation_id: conversationId, execution_cwd: workspace,
      browser_root: workspace, path: "genghis-xiongnu.html" });
    expect(previewUrl.searchParams.get("session_id")).toBeTruthy();
    expect(previewBody.content).toBe(html);
    const viewer = page.getByRole("region", { name: `文件查看器：${linkLabel}`, exact: true });
    await expect(viewer).toBeVisible();
    await expect(viewer.locator(".mc-file-viewer-code")).toContainText(documentMarker);
    const fileTab = await page.evaluate(() => (window as any).__zustandStore.getState().workspaceFileTabs[0]);
    expect(fileTab).toMatchObject({ title: linkLabel, path: "genghis-xiongnu.html", open: true, isPreview: false,
      owner: { scopeId: `conversation:${conversationId}`, conversationId, executionCwd: workspace, browserRoot: workspace } });
    expect(fileTab.line).toBeUndefined();
    expect(fileTab.column).toBeUndefined();
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().rightStackTab)).toBe(`file:${fileTab.id}`);
    observations.push({ phase: "modified-html-source", modifier, fileTab, request: response.url(), preview: previewBody });
    await capture(app, page, "02-modified-click-real-html-file-viewer");

    await presentQaWindow(app);
    await located.click();
    await expect.poll(() => page!.evaluate(id => (window as any).__zustandStore.getState().workspaceFileTabs.find((tab: Fact) => tab.id === id)?.line, fileTab.id)).toBe(6);
    const locatedTab = await page.evaluate(id => (window as any).__zustandStore.getState().workspaceFileTabs.find((tab: Fact) => tab.id === id), fileTab.id);
    expect(locatedTab).toMatchObject({ ...fileTab, line: 6, column: 1, isPreview: false });
    expect(locatedTab.locationRequestId).toBeTruthy();
    const row = viewer.locator('.mc-file-viewer-line[data-file-row="5"]');
    await expect(row).toBeVisible();
    await expect(row.locator(".mc-file-viewer-number")).toHaveText("6");
    await expect(row.locator("code")).toHaveText(html.split("\n")[5]);
    const finalTargets = await list();
    expect(finalTargets).toHaveLength(1);
    expect(finalTargets[0]).toMatchObject({ id: target.id, title: linkLabel, url: fileUrl, loading: false });
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().workspaceFileTabs.length)).toBe(1);
    observations.push({ phase: "located-html-source", locatedTab, targets: finalTargets, row: await row.innerText() });
    await capture(app, page, "03-located-click-real-row-six");

    // Collect all visual states before asserting decorations, so a real hover
    // regression cannot prevent the independent functional/capture evidence.
    await presentQaWindow(app);
    await composer.focus();
    await page.mouse.move(0, 0);
    const idle = await linkAppearance(plain);
    await capture(app, page, "04-link-idle-no-underline");
    await presentQaWindow(app);
    await plain.hover();
    const hover = await linkAppearance(plain);
    await capture(app, page, "05-link-hover-no-underline");
    await presentQaWindow(app);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    await plain.focus();
    const focus = await linkAppearance(plain);
    await capture(app, page, "06-link-keyboard-focus-no-underline");
    observations.push({ phase: "link-visual-states", idle, hover, focus });
    expect(idle.hovered).toBe(false);
    expect(idle.focused).toBe(false);
    expect(hover.supportsHover).toBe(true);
    expect(hover.hovered).toBe(true);
    expect(focus.focused).toBe(true);
    expect(idle.nodes.mention.color).toBe(rgbForHex(idle.colors.default));
    expect(hover.nodes.mention.color).toBe(rgbForHex(hover.colors.hover));
    expect(focus.nodes.mention.color).toBe(rgbForHex(focus.colors.hover));
    expect(focus.nodes.outer.outlineStyle).toBe("none");
    expect(focus.nodes.outer.boxShadow).toBe("none");
    expect(focus.nodes.mention.boxShadow).not.toBe("none");
    for (const state of [idle, hover, focus]) {
      for (const name of ["outer", "mention", "label", "name"] as const) {
        expect(state.nodes[name].decoration).toBe("none");
        expect(state.nodes[name].weight).toBe(idle.nodes[name].weight);
        expect(state.nodes[name].family).toBe(idle.nodes[name].family);
      }
    }
    await expect(composer).toHaveAttribute("contenteditable", "true");
    await expect(composer).toHaveText(draft);
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().draft)).toBe(draft);
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().conversationId)).toBe(conversationId);
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().workingDirectory)).toBe(workspace);
    expect(await page.evaluate(() => (window as any).__zustandStore.getState().activeConversationDraftId)).toBe(draftId);
    expect(await readFile(filename, "utf8")).toBe(html);
    expect(provider.failures).toEqual([]);
  } finally {
    if (page && observerAttached && !page.isClosed()) nativeEvents = await page.evaluate(() => {
      const observation = (window as any).__minicodeHtmlLinkObservation;
      observation.unsubscribe();
      return observation.events;
    });
    if (app) await app.close();
    await provider.close();
    await writeFile(path.join(evidenceRoot, "html-file-link-evidence.local.json"), JSON.stringify({
      boundary: "loopback model only; production VM, nested file IO, persisted transcript, WS, Markdown, HTTP, IPC and WebContentsView",
      testRoot, profile, workspace, filename, fileUrl, conversationId, frontend: frontendFile(), python: pythonExecutable(),
      observations, nativeEvents, providerRequests: provider.requests, fixtureFailures: provider.failures, incomingEvents: incoming, outgoingCommands: outgoing,
    }, null, 2));
  }
});
