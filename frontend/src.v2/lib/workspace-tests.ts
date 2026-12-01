import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";
import { appendWorkspaceOwner, workspaceRequestOwner } from "../protocol/workspace-owner";

export type TestFramework = "pytest" | "vitest";
export type TestFrameworkFilter = "all" | TestFramework;

export interface WorkspaceTestCase {
  id: string;
  name: string;
  line: number;
  command: string;
}

export interface WorkspaceTestSuite {
  path: string;
  framework: TestFramework;
  command: string;
  cases: WorkspaceTestCase[];
}

export interface WorkspaceTestDiscoveryResult {
  suites: WorkspaceTestSuite[];
  total_cases: number;
  truncated: boolean;
}

export async function fetchWorkspaceTests(workingDirectory: string): Promise<WorkspaceTestDiscoveryResult> {
  const url = new URL("/api/workspace/tests", apiBase());
  url.searchParams.set("workspace_root", workingDirectory);
  appendWorkspaceOwner(url, workspaceRequestOwner());
  const response = await fetchWithTimeout(url, { headers: authHeaders() });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  const data = (await response.json()) as Partial<WorkspaceTestDiscoveryResult>;
  return {
    suites: Array.isArray(data?.suites) ? data.suites : [],
    total_cases: typeof data?.total_cases === "number" ? data.total_cases : 0,
    truncated: Boolean(data?.truncated),
  };
}

export function filterWorkspaceTestSuites(
  suites: readonly WorkspaceTestSuite[],
  query: string,
  framework: TestFrameworkFilter = "all",
): WorkspaceTestSuite[] {
  const needle = query.trim().toLowerCase();
  const filtered: WorkspaceTestSuite[] = [];
  for (const suite of suites) {
    if (framework !== "all" && suite.framework !== framework) continue;
    if (!needle) {
      filtered.push(suite);
      continue;
    }
    if (suite.path.toLowerCase().includes(needle)) {
      filtered.push(suite);
      continue;
    }
    const matchingCases = suite.cases.filter(
      (tc) => tc.name.toLowerCase().includes(needle) || tc.id.toLowerCase().includes(needle),
    );
    if (matchingCases.length > 0) {
      filtered.push({ ...suite, cases: matchingCases });
    }
  }
  return filtered;
}
