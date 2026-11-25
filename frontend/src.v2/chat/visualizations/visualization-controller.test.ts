/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canReloadVisualizationFailure } from "./OrdinaryVisualizationFrame";
import { VisualizationFrameController, type VisualizationFrameOptions } from "./visualization-controller";
import type { VisualizationHostHandlers, VisualizationSandboxApi } from "./visualization-message-channel";
import {
  createOrdinaryVisualizationRoot,
  OrdinaryVisualizationRegistry,
  placeOrdinaryVisualizationRoot,
  type OrdinaryVisualizationFrameInput,
} from "./visualization-registry";

const { connect, loadState } = vi.hoisted(() => ({ connect: vi.fn(), loadState: vi.fn() }));
vi.mock("./visualization-message-channel", () => ({ connectVisualizationSandbox: connect }));
vi.mock("./visualization-service", () => ({ loadVisualizationState: loadState,
  saveVisualizationState: vi.fn(async () => ({ ok: true })) }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const flush = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };
const cleanup: (() => void)[] = [];
function fixture() {
  const ready = deferred<void>(), finished = deferred<void>();
  let failure: Error | null = null, handlers!: VisualizationHostHandlers;
  const request = vi.fn(async () => undefined), teardown = vi.fn(async () => undefined);
  const api: VisualizationSandboxApi = {
    navigate: request, notifyMcpAppsHostContext: request, notifyMcpAppsToolCancelled: request,
    notifyMcpAppsToolInput: request, notifyMcpAppsToolResult: request, setAdditionalGlobals: request,
    setSafeArea: request, setTheme: request, setWidgetData: request, setWidgetView: request,
    requestMcpAppsResourceTeardown: teardown,
    runWidgetCode: vi.fn(async function* () {
      await ready.promise;
      yield { type: "environment_status", status: 2 };
      await finished.promise;
      if (failure !== null) throw failure;
      yield { type: "run_complete", wasFatalError: false };
    }),
  };
  const options: VisualizationFrameOptions = {
    owner: { sessionId: "provider-session", displayThreadId: "display-thread", displayHostId: "local",
      sourceThreadId: "source-thread", turnId: "source-turn" },
    stateIdentity: { hostId: "local", threadId: "display-thread", path: "/workspace/chart.html" },
    retentionKey: "retained-chart", fragment: "<section>Real fixture contents</section>", title: "交互式可视化内容",
    variant: "inline", isWide: true, isStreaming: false, allowInteractions: true, isActive: true,
    locale: "zh-CN", windowZoom: 1, theme: "light", styleVariables: { "--page-content-inline-inset": "8px" },
    desktop: { prepare: vi.fn(async value => ({ ...value, id: value.sandboxId,
      origin: `minicode-visualization://${value.sandboxId}`, src: `minicode-visualization://${value.sandboxId}/bootstrap`,
      partition: `visualization:${value.sandboxId}` })), release: vi.fn(async () => undefined), consumeUserGesture: vi.fn(async () => false) },
    sender: vi.fn(async () => undefined), openExternal: vi.fn(), download: vi.fn(async () => undefined),
    securityViolation: vi.fn(), diagnostic: vi.fn(), onInlineHeightCached: vi.fn(),
  };
  connect.mockImplementation(async request => { handlers = request.handlers; return api; });
  const controller = new VisualizationFrameController(options);
  document.body.append(controller.container); cleanup.push(() => controller.dispose());
  const call = (name: string, value: unknown) => handlers.callTool.call({ signal: new AbortController().signal }, name, value);
  const measured = (height = 137.5, width = 411.25) => call("__codex_inline_visualization_height__", { height, width });
  return { options, controller, api, ready, finished, teardown, measured,
    handlers: () => handlers, fail: (error: Error) => { failure = error; } };
}
beforeEach(() => { connect.mockReset(); loadState.mockReset(); loadState.mockResolvedValue(null); });
afterEach(() => { for (const dispose of cleanup.splice(0).reverse()) dispose(); document.body.replaceChildren(); });

describe("ordinary frame runtime state projection", () => {
  it.each(["height-first", "environment-first"])("waits for both real readiness sources in %s order", async order => {
    const f = fixture(), running = f.controller.start(); await flush();
    expect(f.controller.getSnapshot()).toMatchObject({ status: "pending", ready: false });
    if (order === "height-first") await f.measured();
    else { f.ready.resolve(); await flush(); }
    expect(f.controller.getSnapshot().ready).toBe(false);
    if (order === "height-first") { f.ready.resolve(); await flush(); }
    else await f.measured();
    expect(f.controller.getSnapshot()).toMatchObject({ status: "ready", ready: true, height: 138, measuredWidth: 411.25 });
    expect(f.options.onInlineHeightCached).toHaveBeenCalledWith(138, 411.25);
    expect(loadState).toHaveBeenCalledWith(f.options.owner, f.options.stateIdentity.path, expect.any(AbortSignal));
    expect(f.controller.container.querySelector("webview")?.style.visibility).toBe("visible");
    f.finished.resolve(); await running;
  });

  it("retains a rendered document and the original error when widget execution fails", async () => {
    const f = fixture(), error = Error("actual widget callback failed"), running = f.controller.start();
    await flush(); await f.measured(); f.ready.resolve(); await flush();
    const element = f.controller.container.querySelector("webview")!;
    f.fail(error); f.finished.resolve(); await running;
    expect(f.controller.getSnapshot()).toMatchObject({ status: "failed", ready: true, error });
    expect(f.controller.container.querySelector("webview")).toBe(element);
    expect(element.style.visibility).toBe("visible");
    expect(f.options.diagnostic).toHaveBeenCalledWith("visualization_sandbox.runtime_failed", error);
    expect(f.options.desktop.release).not.toHaveBeenCalled();
  });

  it("retains incoming document measurements while an inactive surface rejects follow-up interaction", async () => {
    const f = fixture(), running = f.controller.start(); await flush();
    await f.measured(); f.ready.resolve(); await flush();
    f.controller.update({ ...f.options, isActive: false });
    await f.handlers().sendFollowUpMessage.call({ signal: new AbortController().signal }, { prompt: "fixture follow-up" });
    await f.measured(251.25, 411.25);
    expect(f.controller.getSnapshot()).toMatchObject({ ready: true, height: 252 });
    expect(f.controller.container.querySelector("webview")!.inert).toBe(true);
    expect(f.options.sender).not.toHaveBeenCalled();
    expect(f.controller.confirmation.getSnapshot()).toBeNull();
    expect(f.options.desktop.release).not.toHaveBeenCalled();
    f.finished.resolve(); await running;
  });

  it("projects a real renderer exit as failure and releases the owned registration once", async () => {
    const f = fixture(), running = f.controller.start(); await flush();
    const element = f.controller.container.querySelector("webview")!;
    const event = new Event("render-process-gone");
    Object.defineProperty(event, "details", { value: { reason: "crashed", exitCode: 9 } });
    element.dispatchEvent(event); await flush();
    expect(f.controller.getSnapshot()).toMatchObject({ status: "failed", ready: false,
      error: expect.objectContaining({ name: "VisualizationRendererStopped" }) });
    expect(f.options.diagnostic).toHaveBeenCalledWith("visualization_sandbox.guest_exit", expect.objectContaining({
      type: "render-process-gone", details: { reason: "crashed", exitCode: 9 },
    }));
    f.controller.dispose(); await flush();
    expect(f.options.desktop.release).toHaveBeenCalledTimes(1);
    expect(f.teardown).toHaveBeenCalledExactlyOnceWith({ timeoutMs: 500 });
    f.ready.resolve(); f.finished.resolve(); await running;
  });

  it("releases a late cold preparation after disposal without connecting or faking readiness", async () => {
    const f = fixture(), registration = deferred<Awaited<ReturnType<VisualizationFrameOptions["desktop"]["prepare"]>>>();
    vi.mocked(f.options.desktop.prepare).mockReturnValue(registration.promise);
    const running = f.controller.start(); f.controller.dispose();
    const request = vi.mocked(f.options.desktop.prepare).mock.calls[0][0];
    registration.resolve({ ...request, id: request.sandboxId, origin: "minicode-visualization://fixture",
      src: "minicode-visualization://fixture/bootstrap", partition: "visualization:fixture" });
    await running;
    expect(connect).not.toHaveBeenCalled();
    expect(f.options.desktop.release).toHaveBeenCalledExactlyOnceWith(request.sandboxId);
    expect(f.controller.getSnapshot().ready).toBe(false);
    expect(f.options.diagnostic).not.toHaveBeenCalled();
  });

  it("recovers cleanly when an inactive or detached guest is destroyed and when a guest re-attaches", async () => {
    const f = fixture(), running = f.controller.start();
    await flush(); await f.measured(); f.ready.resolve(); await flush();
    expect(f.controller.getSnapshot()).toMatchObject({ status: "ready", ready: true });
    expect(f.options.desktop.prepare).toHaveBeenCalledTimes(1);

    const firstElement = f.controller.container.querySelector("webview")!;
    // Simulate Electron firing initial did-attach on first mount, then leaving the thread.
    firstElement.dispatchEvent(new Event("did-attach"));
    f.controller.update({ ...f.options, isActive: false });
    firstElement.remove();
    const destroyed = new Event("destroyed");
    firstElement.dispatchEvent(destroyed);
    await flush();

    // Must never keep stale ready: true with a dead guest API after offscreen destruction.
    expect(f.controller.getSnapshot()).toMatchObject({ status: "pending", ready: false, error: null });
    expect(f.options.desktop.release).toHaveBeenCalledTimes(1);
    expect(f.teardown).toHaveBeenCalledTimes(1);
    f.finished.resolve(); await running;

    // Return to the thread with an active connected container: automatically reloads without user replay.
    const nextReady = deferred<void>(), nextFinished = deferred<void>();
    let nextHandlers!: VisualizationHostHandlers;
    const nextApi: VisualizationSandboxApi = {
      ...f.api,
      runWidgetCode: vi.fn(async function* () {
        await nextReady.promise;
        yield { type: "environment_status", status: 2 };
        await nextFinished.promise;
        yield { type: "run_complete", wasFatalError: false };
      }),
    };
    connect.mockImplementation(async request => { nextHandlers = request.handlers; return nextApi; });
    f.controller.update({ ...f.options, isActive: true });
    await flush();
    expect(f.options.desktop.prepare).toHaveBeenCalledTimes(2);
    await nextHandlers.callTool.call({ signal: new AbortController().signal },
      "__codex_inline_visualization_height__", { height: 220, width: 410 });
    nextReady.resolve();
    await flush();
    expect(f.controller.getSnapshot()).toMatchObject({ status: "ready", ready: true, height: 220 });
    expect(f.options.sender).not.toHaveBeenCalled();

    // Simulate Electron firing initial did-attach on the newly reloaded webview,
    // then later replacing the guest WebContents while mounted (second did-attach).
    const activeElement = f.controller.container.querySelector("webview")!;
    activeElement.dispatchEvent(new Event("did-attach"));
    const thirdReady = deferred<void>(), thirdFinished = deferred<void>();
    let thirdHandlers!: VisualizationHostHandlers;
    const thirdApi: VisualizationSandboxApi = {
      ...f.api,
      runWidgetCode: vi.fn(async function* () {
        await thirdReady.promise;
        yield { type: "environment_status", status: 2 };
        await thirdFinished.promise;
        yield { type: "run_complete", wasFatalError: false };
      }),
    };
    connect.mockImplementation(async request => { thirdHandlers = request.handlers; return thirdApi; });
    activeElement.dispatchEvent(new Event("did-attach"));
    await flush();
    expect(f.options.desktop.prepare).toHaveBeenCalledTimes(3);
    expect(f.options.desktop.release).toHaveBeenCalledTimes(2);
    await thirdHandlers.callTool.call({ signal: new AbortController().signal },
      "__codex_inline_visualization_height__", { height: 240, width: 410 });
    thirdReady.resolve();
    await flush();
    expect(f.controller.getSnapshot()).toMatchObject({ status: "ready", ready: true, height: 240 });
    nextFinished.resolve();
    thirdFinished.resolve();
    await flush();
  });

  it("keeps visualization roots connected in an inert parking host using moveBefore across anchor changes", () => {
    const anchorA = document.createElement("div");
    const anchorB = document.createElement("div");
    const moveBeforeA = vi.fn(function (this: HTMLElement, node: Node, child: Node | null) {
      HTMLElement.prototype.insertBefore.call(this, node, child);
    });
    const moveBeforeB = vi.fn(function (this: HTMLElement, node: Node, child: Node | null) {
      HTMLElement.prototype.insertBefore.call(this, node, child);
    });
    Object.defineProperty(anchorA, "moveBefore", { value: moveBeforeA, configurable: true });
    Object.defineProperty(anchorB, "moveBefore", { value: moveBeforeB, configurable: true });
    document.body.append(anchorA, anchorB);

    const root = createOrdinaryVisualizationRoot("vis-park-1");
    placeOrdinaryVisualizationRoot(root, anchorA);
    expect(root.parentElement).toBe(anchorA);
    expect(root.isConnected).toBe(true);

    // Park instead of removing from document; moveBefore preserves connection.
    const registry = new OrdinaryVisualizationRegistry(() => "vis-park-1");
    const frameInput: OrdinaryVisualizationFrameInput = {
      surfaceId: "surface-1",
      fragment: "<div/>",
      fragmentData: { contents: "<div/>", path: "/w/chart.html" },
      stateIdentity: { hostId: "local", threadId: "t-1", path: "/w/chart.html" },
      file: "chart.html",
      readError: null,
      owner: { sessionId: "s-1", displayThreadId: "t-1", displayHostId: "local" },
      retentionKey: "rk-1",
      title: "Chart",
      variant: "inline",
      isWide: false,
      isStreaming: false,
      allowInteractions: true,
      isActive: true,
      locale: "zh-CN",
      windowZoom: 1,
      theme: "light",
      styleVariables: {},
      desktop: { prepare: vi.fn(), release: vi.fn(), consumeUserGesture: vi.fn() },
      sender: null,
      openExternal: vi.fn(),
      download: vi.fn(),
      securityViolation: vi.fn(),
      diagnostic: vi.fn(),
      presentation: {
        labels: {
          frame: "Chart", error: "Error", close: "Close", reload: "Reload",
          fix: "Fix", expand: "Expand", fixPrompt: () => "fix",
        } as OrdinaryVisualizationFrameInput["presentation"]["labels"],
        chromeVariables: {},
        windowChrome: {} as OrdinaryVisualizationFrameInput["presentation"]["windowChrome"],
        promptCodec: {} as OrdinaryVisualizationFrameInput["presentation"]["promptCodec"],
        sendRepair: null,
        externalLinkDialog: null,
      },
    };
    registry.register(frameInput, anchorA);
    registry.detach("vis-park-1", anchorA);

    const parking = document.body.querySelector('[data-visualization-parking="true"]') as HTMLElement | null;
    expect(parking).not.toBeNull();
    expect(parking!.getAttribute("aria-hidden")).toBe("true");
    expect(parking!.inert).toBe(true);
    expect(root.parentElement).toBe(parking);
    expect(root.isConnected).toBe(true);
    anchorA.remove();
    expect(root.isConnected).toBe(true);

    placeOrdinaryVisualizationRoot(root, anchorB);
    expect(moveBeforeB).toHaveBeenCalledWith(root, null);
    expect(root.parentElement).toBe(anchorB);

    const timeoutError = Error("bridge timeout");
    timeoutError.name = "TimeoutError";
    expect(canReloadVisualizationFailure(timeoutError)).toBe(true);
  });
});
