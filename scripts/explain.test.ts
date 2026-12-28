import { expect, it } from "vitest";
import { explain } from "./explain.ts";
import type { Gh } from "./gh.ts";

const CI = ".github/workflows/ci.yml";
const TITLE = ".github/workflows/pr-title.yml";
const run = (id: number, path: string, conclusion: string | null) => ({
  ...{ id, path, conclusion, name: "x", run_attempt: 1 },
  html_url: `https://github.com/o/r/actions/runs/${id}`,
});

const fake =
  (runs: ReturnType<typeof run>[], jobs: object[] = []): Gh =>
  async ([, path = ""]) => {
    if (path === "graphql") throw new Error("down");
    if (path.endsWith("/logs")) return "";
    if (path.includes("/annotations")) return "[]";
    if (path.includes("/jobs?")) return JSON.stringify({ jobs });
    if (path.includes("/runs?")) return JSON.stringify({ workflow_runs: runs });
    if (path.includes("/compare/")) return JSON.stringify({ behind_by: 3 });
    return JSON.stringify({ head: { sha: "abc" }, mergeable: false });
  };

it("reports the newest run of both required workflows", async () => {
  const jobs = [
    { id: 1, name: "ci-ok", conclusion: "failure" },
    {
      ...{ id: 2, name: "commitlint", conclusion: "failure" },
      steps: [{ name: "Lint PR title", conclusion: "failure" }],
    },
  ];
  const runs = [run(1, CI, "failure"), run(2, CI, "success"), run(3, TITLE, "failure")];
  const { result, notes } = await explain(7, fake(runs, jobs));
  expect(notes).toEqual([]);
  expect(result).toMatchObject({
    schema: 1,
    head: "abc",
    run: "https://github.com/o/r/actions/runs/3",
    behind_main: 3,
    conflicts: true,
    overlaps: null,
    failures: [{ code: "TITLE-001", job: "commitlint" }],
  });
});

it("says when checks are missing, running or waiting, instead of calling them passed", async () => {
  expect((await explain(7, fake([]))).notes.join()).toContain("hasn't run");
  const { notes } = await explain(7, fake([run(1, CI, null), run(2, TITLE, "action_required")]));
  expect(notes).toEqual([
    `${CI} is still running.`,
    `${TITLE} waits for the maintainer to approve it.`,
  ]);
});

it("reports a run that failed without a failed job", async () => {
  const { result } = await explain(7, fake([run(1, CI, "failure"), run(2, TITLE, "success")]));
  expect(result.failures).toMatchObject([{ code: "CI-002", job: CI }]);
});
