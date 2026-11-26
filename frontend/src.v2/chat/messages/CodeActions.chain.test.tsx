// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { useAppStore } from "../../stores";

const runtime = vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) });
  return { clipboard: vi.fn(), toast: vi.fn() };
});
vi.mock("../../overlays/ToastContainer", () => ({ pushToast: runtime.toast }));
const markdown = (code: string) => `\`\`\`ts\n${code}\n\`\`\``;
beforeEach(() => {
  runtime.clipboard.mockReset().mockResolvedValue(undefined);
  runtime.toast.mockClear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: runtime.clipboard } });
  useAppStore.setState({ appMode: "code", workingDirectory: "/project", editorTabs: [{ id: "editable", path: "src/main.ts", content: "original", original: "original", loading: false }], activeTabPath: "src/main.ts" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("actual Markdown code action consumers", () => {
  it("reports a clipboard denial and retries the exact code without line numbers or blank-line padding", async () => {
    const code = "const value = 1;\n\nconsole.log(value);";
    runtime.clipboard.mockRejectedValueOnce(new Error("Clipboard denied"));
    render(<MarkdownRenderer content={markdown(code)} />);
    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    await waitFor(() => expect(runtime.toast).toHaveBeenCalledWith("复制代码失败：Clipboard denied", "error", 3000));
    expect(screen.getByRole("button", { name: "复制代码" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    await screen.findByRole("button", { name: "已复制" });
    expect(runtime.clipboard.mock.calls).toEqual([[code], [code]]);
  });
  it("does not label new code as copied when an earlier clipboard action completes late", async () => {
    let finish!: () => void;
    runtime.clipboard.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const view = render(<MarkdownRenderer content={markdown("const OLD = 1;")} />);
    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    view.rerender(<MarkdownRenderer content={markdown("const NEW = 2;")} />);
    await act(async () => finish());
    expect(screen.getByRole("button", { name: "复制代码" })).toBeTruthy();
    expect(runtime.clipboard).toHaveBeenCalledWith("const OLD = 1;");
  });
  it("offers only icon copy and wrapping without insertion when an editor listener is mounted", async () => {
    const code = "const value = 1;\n\nconsole.log(value);";
    const delivered: string[] = [];
    const handler = (event: Event) => { const detail = (event as CustomEvent<{ text: string; handled: boolean }>).detail; delivered.push(detail.text); detail.handled = true; };
    window.addEventListener("editor:insert-text", handler);
    try {
      const view = render(<MarkdownRenderer content={markdown(code)} />);
      const copy = screen.getByRole("button", { name: "复制代码" });
      const wrap = screen.getByRole("button", { name: /^(启用|禁用)自动换行$/ });
      expect(screen.queryByRole("button", { name: "插入" })).toBeNull();
      expect(view.container.querySelectorAll(".code-block-controls button")).toHaveLength(2);
      expect(view.container.querySelector(".code-block-title")?.textContent).toBe("TypeScript");
      expect(copy.textContent).toBe("");
      expect(wrap.textContent).toBe("");
      expect(wrap.hasAttribute("aria-pressed")).toBe(true);
      fireEvent.click(copy);
      await screen.findByRole("button", { name: "已复制" });
      expect(runtime.clipboard).toHaveBeenCalledWith(code);
      expect(delivered).toEqual([]);
      expect(useAppStore.getState().editorTabs[0].content).toBe("original");
      expect(runtime.toast).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("editor:insert-text", handler);
    }
  });
  it("does not expose insertion, dispatch editor events, or warn before an editor mounts", () => {
    const dispatch = vi.spyOn(window, "dispatchEvent");
    render(<MarkdownRenderer content={markdown("const value = 1;")} />);
    expect(screen.queryByRole("button", { name: "插入" })).toBeNull();
    expect(dispatch.mock.calls.some(([event]) => event.type === "editor:insert-text")).toBe(false);
    expect(useAppStore.getState().editorTabs[0].content).toBe("original");
    expect(runtime.toast).not.toHaveBeenCalled();
  });
  it.each(["image.png", "file.pdf", "loading.ts", "readonly.ts"])("does not expose an insert action for %s", (path) => {
    useAppStore.setState({ editorTabs: [{ id: "uneditable", path, content: "", original: "", loading: path === "loading.ts", readOnly: path === "readonly.ts" }], activeTabPath: path });
    render(<MarkdownRenderer content={markdown("const value = 1;")} />);
    expect(screen.queryByRole("button", { name: "插入" })).toBeNull();
  });
  it("preserves ordinary memory citation markup and fenced samples beside valid citation metadata", () => {
    const literal = "<minicode-memory-citation>literal</minicode-memory-citation>";
    const fenced = "<minicode-memory-citation>[1] code sample</minicode-memory-citation>";
    const view = render(<MarkdownRenderer content={`Known [1].\n\n${literal}\n\n\`\`\`text\n${fenced}\n\`\`\``} citations={[{ source: "https://source.test", range: [0, 0] }]} />);
    expect(view.container.textContent).toContain("Known .");
    expect(view.container.textContent).toContain(literal);
    expect(view.container.querySelector("pre")?.textContent).toContain(fenced);
  });
});
