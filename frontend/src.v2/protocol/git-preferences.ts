export interface GitPreferences {
  branch_prefix: string;
  always_force_push: boolean;
  create_draft_pull_requests: boolean;
  pull_request_merge_method: "merge" | "squash";
  commit_instructions: string;
  pull_request_instructions: string;
  review_delivery: "inline" | "detached";
  git_based_review?: boolean;
}

const SAMPLE_BRANCH_SUFFIX = "thread";
const FORBIDDEN_REF_CHARS = new Set(["~", "^", ":", "?", "*", "[", "\\"]);

export function validateGitBranchName(branch: string): string | null {
  if (!branch) return "Branch name cannot be empty.";
  if (branch === "@") return "Branch name cannot be '@'.";
  if (branch.startsWith("-")) return "Branch name cannot start with '-'.";
  if (branch.startsWith("/") || branch.endsWith("/")) return "Branch name cannot start or end with '/'.";
  if (branch.endsWith(".")) return "Branch name cannot end with '.'.";
  if (branch.includes("..") || branch.includes("//") || branch.includes("@{")) {
    return "Branch name cannot contain '..', '//', or '@{'.";
  }
  for (const ch of branch) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || FORBIDDEN_REF_CHARS.has(ch)) {
      return `Branch name contains invalid character ${ch}.`;
    }
  }
  for (const segment of branch.split("/")) {
    if (!segment) return "Branch name cannot contain empty path segments.";
    if (segment.startsWith(".")) return "Branch path segments cannot start with '.'.";
    if (segment.endsWith(".lock")) return "Branch path segments cannot end with '.lock'.";
  }
  return null;
}

export function validateGitBranchPrefix(prefix: string): string | null {
  if (prefix === "") return null;
  return validateGitBranchName(`${prefix}${SAMPLE_BRANCH_SUFFIX}`);
}
