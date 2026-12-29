import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { affectsQueryResults, changedPaths, isTrivial, TRIVIAL_PATHS } from "./change-scope.ts";

describe("isTrivial", () => {
  it.each([
    ["a listed file", ["README.md"], true],
    ["listed files and folders", ["SECURITY.md", ".github/ISSUE_TEMPLATE/bug_report.yml"], true],
    ["code", ["src/main.tsx"], false],
    ["listed files mixed with code", ["README.md", "src/main.tsx"], false],
    ["an unknown path", ["notes/ideas.md"], false],
    ["a listed name in another folder", ["src/README.md"], false],
    ["a name that only starts like a listed one", ["LICENSES/MIT.txt", "README.md.ts"], false],
    ["pages and files that ship", ["docs/index.html"], false],
    ["llms.txt", ["public/llms.txt"], false],
    ["a workflow", [".github/workflows/ci.yml"], false],
    // Its tests are unit tests, so they have to run.
    ["the contributor bot", [".github/bot/config.js"], false],
    ["a release", [".release-please-manifest.json", "CHANGELOG.md", "package.json"], false],
    ["an empty diff", [], false],
  ])("%s", (_, paths, expected) => {
    expect(isTrivial(paths)).toBe(expected);
  });

  it("covers the same paths as the preview deployment's filter", () => {
    const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
    const list = /paths-ignore:\n((?: +- .+\n)+)/.exec(workflow)?.[1] ?? "";
    expect([...list.matchAll(/- "?([^"\n]+)"?/g)].map((match) => match[1])).toEqual(TRIVIAL_PATHS);
  });
});

describe("changedPaths", () => {
  let repo: string;
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "change-scope-"));
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], {
      cwd: repo,
      stdio: "pipe",
    });
  const commitAll = () => {
    git("add", "--all");
    git("commit", "--quiet", "--no-gpg-sign", "--message=change");
  };

  // Starts about 12 processes, which can take longer than the default 5 seconds on Windows.
  it("lists deletions and both ends of a rename, and throws unless HEAD is a merge", () => {
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(repo, "deleted.ts"), "Deleted.\n");
    writeFileSync(join(repo, "code.ts"), "The same text before and after the move.\n");
    commitAll();
    expect(() => changedPaths(repo)).toThrow();

    // GitHub checks out a pull request as a merge of its branch into the base branch.
    git("checkout", "--quiet", "-b", "topic");
    rmSync(join(repo, "deleted.ts"));
    renameSync(join(repo, "code.ts"), join(repo, "README.md"));
    commitAll();
    git("checkout", "--quiet", "main");
    git("merge", "--quiet", "--no-ff", "--no-gpg-sign", "--message=merge", "topic");

    const paths = changedPaths(repo);
    expect(paths).toEqual(["README.md", "code.ts", "deleted.ts"]);
    expect(isTrivial(paths)).toBe(false);
  }, 60_000);
});

it.each([
  ["src/engine/engine.ts", true],
  ["src/features/templates/library/oee.ts", true],
  ["pnpm-lock.yaml", true],
  ["scripts/behaviour/cases.ts", true],
  ["src/engine/engine.test.ts", false],
  ["src/styles/tokens.css", false],
  ["src/landing/landing.ts", false],
  ["e2e/results.spec.ts", false],
  [".github/workflows/ci.yml", false],
  ["README.md", false],
])("whether %s can change a query's result: %s", (path, affects) => {
  expect(affectsQueryResults(path)).toBe(affects);
});
