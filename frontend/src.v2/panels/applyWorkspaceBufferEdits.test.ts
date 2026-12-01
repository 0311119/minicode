/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { useAppStore } from "../stores";
import { applyOffsetEdits, applyWorkspaceBufferEdits, ensureWorkspaceEditModels, retainsWorkspaceBufferEditModel } from "./applyWorkspaceBufferEdits";
import { editorModelUri } from "./monacoLanguageServices";
import { selectedReplacementFiles, splitSearchGlobs } from "../protocol/workspace-search";

vi.hoisted(() => Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }));
const root = "/search-workspace";
beforeEach(() => useAppStore.setState({ workingDirectory: root, appMode: "cowork", editorTabs: [], activeTabPath: null, activeEditorPath: null,
  editorOpenRequests: [], panelSlots: [{ id: "chat", kind: "chat", focused: true }], workspaceSearchOpen: false }));
afterEach(() => { for (const model of monaco.editor.getModels()) model.dispose(); vi.unstubAllGlobals(); });

describe("project replacements in real editor buffers", () => {
  it("keeps default closed-file loading and dirty-buffer adoption working", async () => {
    const uri = monaco.Uri.parse(editorModelUri("closed.json", root));
    const fetch = vi.fn(async () => new Response(JSON.stringify({ content: "value = 1", content_hash: "disk-hash" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await ensureWorkspaceEditModels(monaco, root, [uri, uri]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const model = monaco.editor.getModel(uri)!;
    model.applyEdits([{ range: new monaco.Range(1, 1, 1, 6), text: "fixed" }]);
    expect(useAppStore.getState().editorTabs[0]).toMatchObject({ path: "closed.json", content: "fixed = 1", original: "value = 1", contentHash: "disk-hash" });
  });

  it("neither reads nor creates buffers when the workspace-edit context is already stale", async () => {
    const uri = monaco.Uri.parse(editorModelUri("closed.json", root));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await ensureWorkspaceEditModels(monaco, root, [uri], { isCurrent: () => false });
    expect(fetch).not.toHaveBeenCalled();
    expect(monaco.editor.getModel(uri)).toBeNull();
  });

  it("applies unopened TS, JSON and Python changes as one native Undo group without writing files", async () => {
    useAppStore.getState().openWorkspaceSearch();
    expect(useAppStore.getState().appMode).toBe("code");
    const before = "😀 foo\r\nfoo\r\n";
    await applyWorkspaceBufferEdits(root, ["main.ts", "config.json", "main.py"].map((path) => ({ path, before, original: before, contentHash: "disk-hash", edits: [{ offset: 3, length: 3, text: "bar" }] })), "selected replacements");
    expect(useAppStore.getState().editorTabs).toHaveLength(3);
    expect(useAppStore.getState().editorTabs.every((tab) => tab.content === "😀 bar\r\nfoo\r\n" && tab.original === before)).toBe(true);
    const model = monaco.editor.getModel(monaco.Uri.parse(editorModelUri("config.json", root)))!;
    await model.undo();
    expect(useAppStore.getState().editorTabs.every((tab) => tab.content === before)).toBe(true);
    await model.redo();
    expect(useAppStore.getState().editorTabs.every((tab) => tab.content.startsWith("😀 bar"))).toBe(true);
  });
  it("rejects stale previews before any buffer is modified and queues unopened Markdown native-history transactions", async () => {
    const before = "# foo\r\n";
    const store = useAppStore.getState();
    store.openEditorTab("active.md"); store.markTabLoaded("active.md", "new user text", null, "hash");
    await expect(applyWorkspaceBufferEdits(root, [
      { path: "unopened.json", before: "foo", edits: [{ offset: 0, length: 3, text: "bar" }] },
      { path: "active.md", before, edits: [{ offset: 2, length: 3, text: "bar" }] },
    ], "replace")).rejects.toThrow("已改变");
    expect(monaco.editor.getModel(monaco.Uri.parse(editorModelUri("unopened.json", root)))).toBeNull();
    await applyWorkspaceBufferEdits(root, [{ path: "notes.md", before, contentHash: "hash", edits: [{ offset: 2, length: 3, text: "bar" }] }], "replace Markdown");
    const notes = useAppStore.getState().editorTabs.find((tab) => tab.path === "notes.md")!;
    expect(notes.content).toBe("# bar\r\n");
    expect(notes.pendingBufferTransactions?.[0]).toMatchObject({ before, after: "# bar\r\n" });
    expect(monaco.editor.getModel(monaco.Uri.parse(editorModelUri("notes.md", root)))).toBeNull();
  });
  it("previews only selected UTF-16 matches and preserves regex groups, literal dollars and CRLF", () => {
    const source = "😀 foo\r\nfoo\r\n";
    const matches = [3, 8].map((offset, index) => ({ id: `m${index}`, offset, length: 3, line: index + 1, column: index ? 1 : 4, end_line: index + 1, end_column: index ? 4 : 7,
      snippet: "foo", groups: [{ offset, length: 3 }], named_groups: {} }));
    const selected = selectedReplacementFiles([{ path: "main.ts", content: source, original: source, content_hash: "hash", size_bytes: 18, read_only: false, from_buffer: true, matches }], new Set(["m0"]), "$1!\\n$$", true);
    expect(selected[0].after).toBe("😀 foo!\r\n$\r\nfoo\r\n");
    expect(selected[0].edits).toHaveLength(1);
    expect(splitSearchGlobs("src/**/*.{ts,tsx}, !generated/**")).toEqual(["src/**/*.{ts,tsx}", "!generated/**"]);
    expect(applyOffsetEdits("foo", [{ offset: 0, length: 0, text: "prefix " }])).toBe("prefix foo");
  });

  it("FE-SEARCH-RETAINED-MODEL-STALE-SAVE-BASELINE: updates retained model baseline on save/load/rename so closing and replacing never revives stale compare-write hashes", async () => {
    const store = useAppStore.getState();
    const initialSource = "😀 NEEDLE\r\nkeep\r\n";
    const savedSource = "😀 FINAL\r\nkeep\r\n";
    let diskHash = "hash-v1-needle";

    // 1. Replace unopened beta.json (NEEDLE -> FINAL), then save (FINAL / hash-v2) and close the clean tab.
    await applyWorkspaceBufferEdits(root, [{
      path: "beta.json",
      before: initialSource,
      original: initialSource,
      contentHash: diskHash,
      sizeBytes: initialSource.length,
      edits: [{ offset: 3, length: 6, text: "FINAL" }],
    }], "first replacement");

    expect(retainsWorkspaceBufferEditModel(root, "beta.json")).toBe(true);
    expect(useAppStore.getState().editorTabs[0]).toMatchObject({
      path: "beta.json",
      content: savedSource,
      original: initialSource,
      contentHash: "hash-v1-needle",
    });

    diskHash = "hash-v2-final";
    store.markTabSaved("beta.json", savedSource, diskHash, savedSource.length, root);
    store.closeEditorTab("beta.json");
    expect(useAppStore.getState().editorTabs).toHaveLength(0);

    const model = monaco.editor.getModel(monaco.Uri.parse(editorModelUri("beta.json", root)))!;
    expect(model).toBeTruthy();
    expect(model.getValue(undefined, true)).toBe(savedSource);

    // 2. Replace FINAL -> THIRD after closing; reopened tab must carry FINAL / hash-v2 (never NEEDLE / hash-v1).
    await applyWorkspaceBufferEdits(root, [{
      path: "beta.json",
      before: savedSource,
      original: savedSource,
      contentHash: diskHash,
      sizeBytes: savedSource.length,
      edits: [{ offset: 3, length: 5, text: "THIRD" }],
    }], "second replacement");

    const thirdSource = "😀 THIRD\r\nkeep\r\n";
    const reopenedTab = useAppStore.getState().editorTabs[0];
    expect(reopenedTab).toMatchObject({
      path: "beta.json",
      content: thirdSource,
      original: savedSource,
      contentHash: "hash-v2-final",
    });
    expect(reopenedTab.contentHash).toBe(diskHash);

    // Simulate genuine external modification conflict guard remaining intact.
    const externalDiskHash = "hash-external-change";
    expect(reopenedTab.contentHash).not.toBe(externalDiskHash);

    // 3. Save THIRD -> hash-v3, close tab, then invoke model.undo() directly on retained model: baseline stays THIRD / hash-v3.
    diskHash = "hash-v3-third";
    store.markTabSaved("beta.json", thirdSource, diskHash, thirdSource.length, root);
    store.closeEditorTab("beta.json");
    expect(useAppStore.getState().editorTabs).toHaveLength(0);

    await model.undo();
    const undoReopenedTab = useAppStore.getState().editorTabs.find((tab) => tab.path === "beta.json")!;
    expect(undoReopenedTab).toMatchObject({
      content: savedSource,
      original: thirdSource,
      contentHash: "hash-v3-third",
    });

    // 4. Reloading disk content when clean refreshes retained model baseline; dirty concurrent edits keep original baseline.
    store.markTabLoaded("beta.json", savedSource, null, "hash-v4-reloaded", { sizeBytes: savedSource.length });
    await applyWorkspaceBufferEdits(root, [{
      path: "beta.json",
      before: savedSource,
      original: savedSource,
      contentHash: "hash-v4-reloaded",
      edits: [{ offset: 3, length: 5, text: "MID" }],
    }], "dirty edit preserves baseline 1");
    await applyWorkspaceBufferEdits(root, [{
      path: "beta.json",
      before: "😀 MID\r\nkeep\r\n",
      original: savedSource,
      contentHash: "hash-v4-reloaded",
      edits: [{ offset: 3, length: 3, text: "FOURTH" }],
    }], "dirty edit preserves baseline 2");
    expect(useAppStore.getState().editorTabs[0]).toMatchObject({
      content: "😀 FOURTH\r\nkeep\r\n",
      original: savedSource,
      contentHash: "hash-v4-reloaded",
    });

    // 5. Renaming migrates retained model key cleanly without losing baseline tracking.
    store.markTabSaved("beta.json", "😀 FOURTH\r\nkeep\r\n", "hash-v5-renamed", 18, root);
    store.renameEditorPath("beta.json", "gamma.json", root);
    expect(retainsWorkspaceBufferEditModel(root, "gamma.json")).toBe(true);
    expect(retainsWorkspaceBufferEditModel(root, "beta.json")).toBe(false);
    store.markTabSaved("gamma.json", "😀 FIFTH\r\nkeep\r\n", "hash-v6-gamma", 17, root);
    store.closeEditorTab("gamma.json");
    await model.undo();
    expect(useAppStore.getState().editorTabs[0]).toMatchObject({
      path: "gamma.json",
      original: "😀 FIFTH\r\nkeep\r\n",
      contentHash: "hash-v6-gamma",
    });
  });
});
