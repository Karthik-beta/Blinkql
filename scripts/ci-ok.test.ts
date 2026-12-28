import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { problems, summary, type Unneeded, unneeded } from "./ci-ok.ts";
import type { Context } from "./reuse-results.ts";

// The `needs` context as GitHub fills it in: a matrix job has one result for all its jobs.
const passed = { result: "success", outputs: {} };
const skipped = { result: "skipped", outputs: {} };
const JOBS = ["checks", "e2e", "size", "lighthouse", "bench-smoke"];
const run = (changes: Parameters<typeof problems>[0] = {}) => ({
  plan: skipped,
  ...Object.fromEntries(JOBS.map((job) => [job, passed])),
  "bench-comparison": skipped,
  ...changes,
});
const usual: Unneeded = { skipped: ["plan", "bench-comparison"], reused: [] };
const link = "https://github.com/owner/name/actions/runs/123/attempts/1";

describe("problems", () => {
  it("finds none when every job did its work, or was skipped as usual", () => {
    expect(problems(run(), [], usual)).toEqual([]);
  });

  it.each(["failure", "cancelled"])("reports a job that ended as %s", (result) => {
    expect(problems(run({ e2e: { result } }), [], usual)).toEqual([`e2e: ${result}`]);
    const allowed = { ...usual, reused: ["e2e"], link };
    expect(problems(run({ e2e: { result } }), ["e2e"], allowed)).toEqual([`e2e: ${result}`]);
  });

  it.each([
    ["was skipped", run({ e2e: skipped }), []],
    ["passed without doing its work", run(), ["e2e"]],
  ])("reports a job that %s for no reason", (_, needs, idle) => {
    const problem = "e2e didn't do its work, and there's no reason to skip it";
    expect(problems(needs, idle, usual)).toEqual([problem]);
    expect(problems(needs, idle, { ...usual, reused: ["e2e"], link })).toEqual([]);
  });

  it("reports missing results", () => {
    expect(problems({}, [], usual)).toEqual(["There are no results"]);
  });
});

it("lists reused jobs apart from skipped ones, with a link to the run", () => {
  expect(summary(run(), ["e2e"], { ...usual, reused: ["e2e"], link })).toBe(
    `- Reused: [e2e](${link})\n- Skipped: plan, bench-comparison\n`,
  );
  expect(summary(run(), [], usual)).toBe("- Reused: none\n- Skipped: plan, bench-comparison\n");
});

describe("unneeded", () => {
  /** One repository per changed path, which the tests only read. */
  const folders = new Map<string, string>();
  afterAll(() => {
    for (const folder of folders.values()) rmSync(folder, { recursive: true, force: true });
  });
  /** Checks out a pull request's merge commit that changes `path`. */
  const checkOut = (path: string) => {
    const cwd = mkdtempSync(join(tmpdir(), "ci-ok-"));
    folders.set(path, cwd);
    // One process writes all three commits. Starting one for each step takes seconds on Windows.
    const commit = (ref: string, ...lines: string[]) =>
      [
        `commit ${ref}`,
        "committer t <t@example.com> 1700000000 +0000",
        "data 0",
        ...lines,
        "",
      ].join("\n");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
    execFileSync("git", ["fast-import", "--quiet"], {
      cwd,
      input: [
        commit("refs/remotes/origin/main"),
        commit(
          "refs/heads/feature",
          "from refs/remotes/origin/main",
          `M 100644 inline ${path}`,
          "data 1",
          "1",
        ),
        commit(
          "refs/heads/main",
          "from refs/remotes/origin/main",
          "merge refs/heads/feature",
          `M 100644 inline ${path}`,
          "data 1",
          "1",
        ),
      ].join(""),
    });
    return cwd;
  };
  /** A run on that commit, with an API that has no earlier runs. */
  const context = (event: string, path: string): Context => {
    const cwd = folders.get(path) ?? checkOut(path);
    const api = async (url: string) => (url.includes("/runs") ? { workflow_runs: [] } : []);
    return {
      api,
      cwd,
      repo: "owner/name",
      event,
      attempt: "2",
      runNumber: 100,
      before: "",
      ref: "",
      headRef: "feature",
    };
  };

  it("lets every job stay idle only if the files can't affect the app", async () => {
    const trivial = await unneeded(context("pull_request", "README.md"), run(), JOBS, false);
    expect(problems(run(), JOBS, trivial)).toEqual([]);
    const code = await unneeded(context("pull_request", "main.ts"), run(), JOBS, false);
    expect(problems(run(), JOBS, code)).toHaveLength(JOBS.length);
  });

  it("never lets a push to main skip a job because of the files it changed", async () => {
    const needs = run({ plan: passed });
    const allowed = await unneeded(context("push", "README.md"), needs, JOBS, false);
    expect(problems(needs, JOBS, allowed)).toHaveLength(JOBS.length);
  });

  it("expects plan on a push, and bench-comparison when it was asked for", async () => {
    const push = await unneeded(context("push", "main.ts"), run(), [], false);
    expect(problems(run(), [], push)).toHaveLength(1);
    const manual = await unneeded(context("workflow_dispatch", "main.ts"), run(), [], true);
    expect(problems(run(), [], manual)).toHaveLength(1);
  });

  it("lets the behaviour check stay idle only if no query's result can have changed", async () => {
    const needs = run({ behaviour: passed });
    const readme = await unneeded(
      context("pull_request", "README.md"),
      needs,
      ["behaviour"],
      false,
    );
    expect(problems(needs, ["behaviour"], readme)).toEqual([]);
    const code = await unneeded(context("pull_request", "src/a.ts"), needs, ["behaviour"], false);
    expect(problems(needs, ["behaviour"], code)).toHaveLength(1);
    const skippedOnPush = run({ plan: passed, behaviour: skipped });
    const push = await unneeded(context("push", "src/a.ts"), skippedOnPush, [], false);
    expect(problems(skippedOnPush, [], push)).toEqual([]);
  });

  it("throws, so the check fails, if the earlier results can't be read", async () => {
    const failing = { ...context("pull_request", "main.ts"), api: () => Promise.reject("502") };
    await expect(unneeded(failing, run(), ["e2e"], false)).rejects.toBe("502");
  });
});

it("the ci-ok job needs every other job in the workflow", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const jobs = [...workflow.slice(workflow.indexOf("\njobs:")).matchAll(/^ {2}([\w-]+):$/gm)];
  const names = jobs.map(([, name]) => name).filter((name) => name !== "ci-ok");
  const needs = /\n {2}ci-ok:\n(?:.*\n)*? {4}needs: \[(.*)\]/.exec(workflow)?.[1]?.split(", ");
  expect(names).toContain("e2e");
  expect(needs?.sort()).toEqual(names.sort());
});
