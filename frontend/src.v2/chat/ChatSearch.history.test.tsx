// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSearch } from "./ChatSearch";
import { MessageList } from "./MessageList";
import { useAppStore } from "../stores";
import type { ChatMessage } from "../stores/types";
import { ExecCell } from "./cells/ExecCell";
import { CollaborationCell } from "./cells/CollaborationCell";
import { TranscriptSearchContext } from "./TranscriptSearchContext";
import * as historyPagination from "./historyPagination";

// Keep windowing/projection/search real; isolate the presentational renderer.
vi.mock("./components/ChatTurn", () => ({ ChatTurn: ({ turn }: { turn: {
  id: string; userCell?: { content: string }; finalAnswerCell?: { markdownSource: string };
  activeCell?: { partialMarkdown: string };
} }) => <article data-turn={turn.id}>{turn.userCell?.content}{turn.finalAnswerCell?.markdownSource}{turn.activeCell?.partialMarkdown}</article> }));

const initial = useAppStore.getState();
const pair = (index: number): ChatMessage[] => [
  { id: `user-${index}`, role: "user", content: `question ${index}`, artifacts: [], timestamp: index + 1 },
  { id: `assistant-${index}`, role: "assistant", content: index === 0 ? "historic-exact-needle" : `answer ${index}`,
    artifacts: [], timestamp: index + 1, terminalStatus: "completed", isStreaming: false,
    blocks: [{ type: "text", itemId: `answer-${index}`, source: "model_final", status: "completed", isStreaming: false, content: index === 0 ? "historic-exact-needle" : `answer ${index}` }] },
];
beforeEach(() => {
  useAppStore.setState({ ...initial, reducedMotion: true, messages: Array.from({ length: 60 }, (_, index) => pair(index)).flat(),
    conversationId: "A", conversations: [{ id: "A", title: "search owner", updatedAt: "2026-09-30" }],
    isStreaming: false, conversationHistoryPages: {}, turnDiffs: {}, workingDirectory: "" }, true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function surface(searchActive: boolean) {
  const containerRef = createRef<HTMLDivElement>();
  return <><ChatSearch containerRef={containerRef} onClose={() => {}} />
    <main ref={containerRef}><MessageList searchActive={searchActive} /></main></>;
}

describe("loaded transcript search", () => {
  it("moves native-menu matches through the actual search ranges and releases listeners on close", () => {
    const containerRef = createRef<HTMLDivElement>();
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><p>needle first</p><p>needle second</p><p>needle third</p></main></>);
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "needle" } });
    expect(view.getByText("1/3")).toBeTruthy();
    fireEvent(window, new Event("chat:find-next"));
    expect(view.getByText("2/3")).toBeTruthy();
    expect(window.getSelection()?.getRangeAt(0).startContainer.parentElement?.textContent).toBe("needle second");
    fireEvent(window, new Event("chat:find-previous"));
    expect(view.getByText("1/3")).toBeTruthy();
    view.unmount();
    fireEvent(window, new Event("chat:find-next"));
    expect(window.getSelection()?.rangeCount).toBe(0);
  });
  it("finds a folded command output during search and restores its disclosure preference afterward", async () => {
    const containerRef = createRef<HTMLDivElement>();
    const cell = { kind: "exec" as const, id: "folded-command", command: "build", status: "success" as const, stdoutPreview: ["hidden-error-needle"], stderrPreview: [], collapsed: true, createdAt: 1 };
    const content = (active: boolean) => <><ChatSearch containerRef={containerRef} onClose={() => {}} /><main ref={containerRef}><TranscriptSearchContext.Provider value={active}><ExecCell cell={cell} /></TranscriptSearchContext.Provider></main></>;
    const view = render(content(false));
    expect(view.queryByText("hidden-error-needle")).toBeNull();
    view.rerender(content(true));
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "hidden-error-needle" } });
    await waitFor(() => expect(view.getByText("1/1")).toBeTruthy());
    expect(window.getSelection()?.toString()).toBe("hidden-error-needle");
    view.rerender(content(false));
    expect(view.queryByText("hidden-error-needle")).toBeNull();
  });

  it("states the loaded-history boundary and offers the owner-scoped earlier page", () => {
    const load = vi.spyOn(historyPagination, "loadEarlierConversationMessages").mockResolvedValue(undefined);
    useAppStore.setState({ conversationHistoryPages: { A: { beforeMessageId: "old", hasMore: true, loading: false } } });
    const view = render(surface(true));
    expect(view.getByText(/还有更早历史未检索/)).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "载入更早历史继续搜索" }));
    expect(load).toHaveBeenCalledWith("A");
  });
  it("mounts all loaded turns during search and returns to windowing when closed", async () => {
    const view = render(surface(true));
    expect(document.querySelector('[data-turn="assistant-0"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="virtual-turn-list"]')).toBeNull();
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "historic-exact-needle" } });
    await waitFor(() => expect(view.getByText("1/1")).toBeTruthy());
    expect(window.getSelection()?.toString()).toBe("historic-exact-needle");
    view.rerender(surface(false));
    expect(document.querySelector('[data-turn="assistant-0"]')).toBeNull();
    expect(view.queryByRole("button", { name: /显示更早的消息/ })).toBeNull();
  });

  it("recomputes the same query after actual streamed DOM text changes", async () => {
    const view = render(surface(true));
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "stream-exact-needle" } });
    expect(view.getByText("无匹配项")).toBeTruthy();
    act(() => {
      const messages = useAppStore.getState().messages.slice();
      messages[messages.length - 1] = { ...messages.at(-1)!, content: "stream-exact-needle",
        terminalStatus: undefined, isStreaming: true,
        blocks: [{ type: "text", itemId: "stream-tail", isStreaming: true, content: "stream-exact-needle" }] };
      useAppStore.setState({ messages, isStreaming: true });
    });
    await waitFor(() => expect(view.getByText("1/1")).toBeTruthy());
    expect(window.getSelection()?.toString()).toBe("stream-exact-needle");
  });

  it("searches only its transcript ref, not composer or context text", () => {
    const containerRef = createRef<HTMLDivElement>();
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <aside>not-a-transcript-needle</aside><main ref={containerRef}><p>actual transcript</p></main></>);
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "not-a-transcript-needle" } });
    expect(view.getByText("无匹配项")).toBeTruthy();
  });

  it("uses original Unicode offsets and clears selection when the query is emptied", () => {
    const containerRef = createRef<HTMLDivElement>();
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><p>İx [literal]</p></main></>);
    const input = view.getByLabelText("搜索对话内容");
    fireEvent.change(input, { target: { value: "x [literal]" } });
    expect(view.getByText("1/1")).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe("x [literal]");
    fireEvent.change(input, { target: { value: "" } });
    expect(window.getSelection()?.rangeCount).toBe(0);
    expect((view.getByRole("button", { name: "下一个匹配项" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("matches inline text without joining unrelated paragraphs", () => {
    const containerRef = createRef<HTMLDivElement>();
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><p>join<strong>ed</strong></p><p>cat</p><p>alog</p></main></>);
    const input = view.getByLabelText("搜索对话内容");
    fireEvent.change(input, { target: { value: "joined" } });
    expect(window.getSelection()?.toString()).toBe("joined");
    fireEvent.change(input, { target: { value: "catalog" } });
    expect(view.getByText("无匹配项")).toBeTruthy();
  });

  it("retains the selected match without scrolling again during a streamed DOM update", async () => {
    const containerRef = createRef<HTMLDivElement>();
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><p>needle first</p><p>needle second</p><p data-tail>stream tail</p></main></>);
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "needle" } });
    fireEvent.click(view.getByRole("button", { name: "下一个匹配项" }));
    expect(view.getByText("2/2")).toBeTruthy();
    const selectedNode = window.getSelection()?.getRangeAt(0).startContainer;
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView);
    scroll.mockClear();
    await act(async () => { view.container.querySelector("[data-tail]")!.textContent = "stream tail grew"; });
    await waitFor(() => expect(view.getByText("2/2")).toBeTruthy());
    expect(window.getSelection()?.getRangeAt(0).startContainer).toBe(selectedNode);
    expect(scroll).not.toHaveBeenCalled();
  });

  it("keeps document and shadow matches in displayed order without crossing Range roots", async () => {
    const containerRef = createRef<HTMLDivElement>();
    let shadow: ShadowRoot;
    const addRange = vi.spyOn(window.getSelection()!, "addRange");
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><p>before ordinal</p><div ref={host => {
        if (!host) return;
        shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = '<p>inside ordinal</p><p><span>Value</span><span>&nbsp;</span><span>1599</span></p><style>hidden ordinal stylesheet</style>';
      }} /><p>after ordinal</p></main></>);
    const input = view.getByLabelText("搜索对话内容");
    fireEvent.change(input, { target: { value: "ordinal" } });
    expect(view.getByText("1/3")).toBeTruthy();
    expect(addRange.mock.lastCall![0].startContainer.getRootNode()).toBe(document);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(view.getByText("2/3")).toBeTruthy();
    expect(addRange.mock.lastCall![0].startContainer.getRootNode()).toBe(shadow!);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(view.getByText("3/3")).toBeTruthy();
    expect(addRange.mock.lastCall![0].startContainer.parentElement?.textContent).toBe("after ordinal");
    fireEvent.change(input, { target: { value: "Value 1599" } });
    expect(view.getByText("1/1")).toBeTruthy();
    const range = addRange.mock.lastCall![0];
    expect(range.startContainer.getRootNode()).toBe(shadow!);
    expect(range.endContainer.getRootNode()).toBe(shadow!);
    expect(range.toString().replaceAll("\u00a0", " ")).toBe("Value 1599");
    fireEvent.change(input, { target: { value: "ordinalafter" } });
    expect(view.getByText("无匹配项")).toBeTruthy();
  });

  it("recomputes an unchanged query after text changes only inside a mounted shadow root", async () => {
    const containerRef = createRef<HTMLDivElement>();
    let shadow: ShadowRoot;
    const addRange = vi.spyOn(window.getSelection()!, "addRange");
    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><div ref={host => {
        if (!host) return;
        shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = '<p>old shadow evidence</p>';
      }} /></main></>);
    const lightDOM = containerRef.current!.innerHTML;
    fireEvent.change(view.getByLabelText("搜索对话内容"), { target: { value: "new-shadow-needle" } });
    expect(view.getByText("无匹配项")).toBeTruthy();
    await act(async () => { shadow!.querySelector("p")!.textContent = "new-shadow-needle"; });
    await waitFor(() => expect(view.getByText("1/1")).toBeTruthy());
    expect(containerRef.current!.innerHTML).toBe(lightDOM);
    const range = addRange.mock.lastCall![0];
    expect(range.startContainer.getRootNode()).toBe(shadow!);
    expect(range.toString()).toBe("new-shadow-needle");
  });

  it("follows app-resolved reducedMotion across on/OS-false, off/OS-true, and system preferences while keeping match state", () => {
    const containerRef = createRef<HTMLDivElement>();
    const matchMediaMock = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("matchMedia", matchMediaMock);
    const scrolling = vi.mocked(HTMLElement.prototype.scrollIntoView);

    const view = render(<><ChatSearch containerRef={containerRef} onClose={() => {}} />
      <main ref={containerRef}><p>needle alpha</p><p>needle beta</p></main></>);
    const input = view.getByLabelText("搜索对话内容");

    // App "on" overrides OS false -> instant
    act(() => useAppStore.getState().setReducedMotionPreference("on"));
    scrolling.mockClear();
    fireEvent.change(input, { target: { value: "needle" } });
    expect(view.getByText("1/2")).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe("needle");
    expect(scrolling).toHaveBeenLastCalledWith({ block: "center", inline: "nearest", behavior: "instant" });

    // App "off" overrides OS true -> smooth
    matchMediaMock.mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} });
    act(() => useAppStore.getState().setReducedMotionPreference("off"));
    scrolling.mockClear();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(view.getByText("2/2")).toBeTruthy();
    expect(scrolling).toHaveBeenLastCalledWith({ block: "center", inline: "nearest", behavior: "smooth" });

    // App "system" follows OS reduced=true -> instant
    act(() => useAppStore.getState().setReducedMotionPreference("system"));
    scrolling.mockClear();
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(view.getByText("1/2")).toBeTruthy();
    expect(scrolling).toHaveBeenLastCalledWith({ block: "center", inline: "nearest", behavior: "instant" });
    expect(document.activeElement).toBe(input);
  });

  it("reveals closed CollaborationCell error details and native <details> during search and restores them afterward", async () => {
    const containerRef = createRef<HTMLDivElement>();
    const errorCell = {
      kind: "collaboration" as const,
      id: "collab-err",
      action: "delegated" as const,
      status: "failed" as const,
      error: "hidden-collab-needle",
      entries: [{ agentId: "worker-1", agentLabel: "Worker One", agentStartedAt: 1 }],
      collapsed: true,
      createdAt: 1,
    };

    const view = render(
      <TranscriptSearchContext.Provider value={true}>
        <ChatSearch containerRef={containerRef} onClose={() => {}} />
        <main ref={containerRef}>
          <p>outside hidden-collab-needle</p>
          <CollaborationCell cell={errorCell} conversationId="A" />
          <details data-testid="native-detail">
            <summary>原生折叠块</summary>
            <div>native-detail-needle</div>
          </details>
        </main>
      </TranscriptSearchContext.Provider>,
    );

    const collabDetails = view.container.querySelector(".collaboration-delegated-error") as HTMLDetailsElement;
    const nativeDetails = view.getByTestId("native-detail") as HTMLDetailsElement;
    expect(collabDetails.open).toBe(true);
    expect(nativeDetails.open).toBe(false);

    const input = view.getByLabelText("搜索对话内容");
    fireEvent.change(input, { target: { value: "hidden-collab-needle" } });
    expect(view.getByText("1/2")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(view.getByText("2/2")).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe("hidden-collab-needle");
    expect(collabDetails.contains(window.getSelection()!.getRangeAt(0).startContainer)).toBe(true);

    // Selecting a hit inside an ordinary closed <details> opens it cleanly, and clearing restores it.
    fireEvent.change(input, { target: { value: "native-detail-needle" } });
    expect(view.getByText("1/1")).toBeTruthy();
    expect(nativeDetails.open).toBe(true);
    expect(window.getSelection()?.toString()).toBe("native-detail-needle");

    fireEvent.change(input, { target: { value: "" } });
    expect(nativeDetails.open).toBe(false);

    // Exiting TranscriptSearchContext restores the pre-search closed preference on CollaborationCell.
    view.rerender(
      <TranscriptSearchContext.Provider value={false}>
        <main ref={containerRef}>
          <CollaborationCell cell={errorCell} conversationId="A" />
        </main>
      </TranscriptSearchContext.Provider>,
    );
    expect(view.container.querySelector<HTMLDetailsElement>(".collaboration-delegated-error")?.open).toBe(false);
  });

});
