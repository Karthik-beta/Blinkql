// Decides whether a pull request can skip CI's heavy steps: builds, unit and end-to-end tests,
// budgets and benchmarks. It can only if every file it touches is on the list below. Anything
// else, including an unknown path or a diff that can't be read, runs everything.
//
//   GITHUB_EVENT_NAME=pull_request GITHUB_OUTPUT=out.txt node scripts/change-scope.ts
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

/**
 * Files that no build step, test, script or page reads. CHANGELOG.md is left out so that release
 * pull requests always run everything. The deploy workflow's `paths-ignore` repeats this list.
 */
export const TRIVIAL_PATHS = [
  ".editorconfig",
  ".github/ISSUE_TEMPLATE/**",
  ".github/pull_request_template.md",
  ".vscode/**",
  "AGENTS.md",
  "CODE_OF_CONDUCT.md",
  "CONTRIBUTING.md",
  "GOVERNANCE.md",
  "LICENSE",
  "README.md",
  "SECURITY.md",
  "bench/README.md",
  "brand/README.md",
];

/** Whether every changed path is on the list. No changes at all proves nothing, so it isn't. */
export function isTrivial(paths: readonly string[]): boolean {
  return (
    paths.length > 0 &&
    paths.every((path) =>
      TRIVIAL_PATHS.some((entry) =>
        entry.endsWith("/**") ? path.startsWith(entry.slice(0, -2)) : path === entry,
      ),
    )
  );
}

/**
 * Whether a file can change what a query answers: the workbench's source, its dependencies and
 * build settings, and the check itself. The public site, styles and unit tests can't.
 */
export function affectsQueryResults(path: string): boolean {
  return (
    /^(src\/(?!(landing|docs|site|styles|test)\/)|app\/|scripts\/behaviour\/|(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vite\.config\.ts|tsconfig[\w.]*\.json)$)/.test(
      path,
    ) && !/\.test\.tsx?$|\.css$|\/test-utils\.ts$/.test(path)
  );
}

/**
 * The paths a pull request changes, from the merge commit that GitHub checks out for it. Its first
 * parent is the base branch. A rename counts as both its old and its new path.
 */
export function changedPaths(cwd = process.cwd()): string[] {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("rev-parse", "--quiet", "--verify", "HEAD^2"); // Throws unless HEAD is a merge.
  return git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD")
    .split("\0")
    .filter(Boolean);
}

if (import.meta.main) {
  let trivial = false;
  // Unless the diff says otherwise, the behaviour check runs.
  let queries = true;
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    try {
      const paths = changedPaths();
      trivial = isTrivial(paths);
      queries = paths.length === 0 || paths.some(affectsQueryResults);
    } catch (error) {
      process.stdout.write(
        `::warning::Couldn't read the changed files, so everything runs. ${error}\n`,
      );
    }
  }
  process.stdout.write(
    trivial ? "Only files that can't affect the app changed.\n" : "Running everything.\n",
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `trivial=${trivial}\nqueries=${queries}\n`);
}
