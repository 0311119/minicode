/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWorkspaceGitHeadFile } from "./useGitGutterDecorations";

describe("fetchWorkspaceGitHeadFile", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("queries /api/workspace/git/file with source=head so clean-on-disk files return their HEAD baseline", async () => {
    const requestedUrls: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(new URL(String(input), "http://localhost"));
      return new Response("int main() { return 0; }\n", { status: 200 });
    }));

    const text = await fetchWorkspaceGitHeadFile(
      "src/main.cpp",
      "/tmp/clean-repo",
      { session_id: "sess-1", conversation_id: "conv-1", environment_id: "local" },
    );

    expect(text).toBe("int main() { return 0; }\n");
    expect(requestedUrls).toHaveLength(1);
    const url = requestedUrls[0];
    expect(url.pathname).toBe("/api/workspace/git/file");
    expect(url.searchParams.get("file")).toBe("src/main.cpp");
    expect(url.searchParams.get("source")).toBe("head");
    expect(url.searchParams.get("side")).toBe("old");
    expect(url.searchParams.get("format")).toBe("raw");
    expect(url.searchParams.get("workspace_root")).toBe("/tmp/clean-repo");
    expect(url.searchParams.get("session_id")).toBe("sess-1");
    expect(url.searchParams.get("conversation_id")).toBe("conv-1");
    expect(url.searchParams.get("environment_id")).toBe("local");
  });

  it("returns null on 404 for untracked files or unborn HEAD repositories", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "File is not tracked in Git HEAD" }), { status: 404 })));

    const text = await fetchWorkspaceGitHeadFile("untracked.cpp", "/tmp/clean-repo");
    expect(text).toBeNull();
  });
});
