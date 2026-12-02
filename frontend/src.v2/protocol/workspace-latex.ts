import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "./api";
import { appendWorkspaceOwner, workspaceRequestOwner } from "./workspace-owner";

export interface LatexDiagnosticItem {
  file: string | null;
  line: number | null;
  message: string;
  severity: string;
}

export interface WorkspaceLatexCompileResult {
  ok: boolean;
  compiler: string | null;
  pdf_path: string | null;
  relative_pdf_path: string | null;
  diagnostics: LatexDiagnosticItem[];
  log: string;
  error: string | null;
}

export async function compileWorkspaceLatex(
  relativePath: string,
  workingDirectory: string,
): Promise<WorkspaceLatexCompileResult> {
  const url = new URL("/api/workspace/latex/compile", apiBase());
  url.searchParams.set("workspace_root", workingDirectory);
  appendWorkspaceOwner(url, workspaceRequestOwner());
  const response = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify({ path: relativePath }),
    },
    { timeoutMs: 65_000 },
  );
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  return (await response.json()) as WorkspaceLatexCompileResult;
}
