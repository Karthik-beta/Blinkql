import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { problems } from "./ci-ok.ts";

// The `needs` context as GitHub fills it in: a matrix job has one result for all its jobs, and a
// job without outputs has an empty object.
const passed = { result: "success", outputs: {} };
const run = (changes: Parameters<typeof problems>[0] = {}) => ({
  plan: { result: "success", outputs: { skip: "bench-comparison" } },
  checks: passed,
  e2e: passed,
  size: passed,
  lighthouse: passed,
  "bench-smoke": passed,
  "bench-comparison": { result: "skipped", outputs: {} },
  ...changes,
});

describe("problems", () => {
  it("finds none when every job passed or was skipped as planned", () => {
    expect(problems(run())).toEqual([]);
  });

  it.each(["failure", "cancelled"])("reports a job that ended as %s", (result) => {
    expect(problems(run({ e2e: { result, outputs: {} } }))).toEqual([`e2e: ${result}`]);
  });

  it("reports a failed job even if the plan let it be skipped", () => {
    expect(problems(run({ "bench-comparison": { result: "failure", outputs: {} } }))).toEqual([
      "bench-comparison: failure",
    ]);
  });

  it("reports a skipped job the plan didn't name", () => {
    expect(problems(run({ e2e: { result: "skipped", outputs: {} } }))).toEqual([
      "e2e was skipped, but the plan didn't say so",
    ]);
  });

  it.each(["failure", "cancelled", "skipped"])(
    "accepts no skips from a plan that ended as %s",
    (result) => {
      const plan = { result, outputs: { skip: "bench-comparison" } };
      const found = problems(run({ plan }));
      expect(found).toHaveLength(2);
      expect(found[0]).toContain("plan");
      expect(found[1]).toContain("bench-comparison was skipped");
    },
  );

  it.each<Record<string, string>>([{ skip: "" }, {}])(
    "accepts no skips when the plan named none: %o",
    (outputs) => {
      expect(problems(run({ plan: { result: "success", outputs } }))).toEqual([
        "bench-comparison was skipped, but the plan didn't say so",
      ]);
    },
  );

  it("reports a missing plan", () => {
    expect(problems({ checks: passed })).toEqual(["The plan job is missing"]);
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
