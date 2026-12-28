import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { problems } from "./ci-ok.ts";

// The `needs` context as GitHub fills it in: a matrix job has one result for all its jobs.
const passed = { result: "success", outputs: {} };
const run = (changes: Parameters<typeof problems>[0] = {}) => ({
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
    expect(problems(run(), ["bench-comparison"])).toEqual([]);
  });

  it.each(["failure", "cancelled", "skipped"])("reports a job that ended as %s", (result) => {
    expect(problems(run({ e2e: { result } }), ["bench-comparison"])).toEqual([`e2e: ${result}`]);
  });

  it("reports a failed job even if it could be skipped", () => {
    const needs = run({ "bench-comparison": { result: "failure" } });
    expect(problems(needs, ["bench-comparison"])).toEqual(["bench-comparison: failure"]);
  });

  it("reports a skipped job that wasn't planned", () => {
    expect(problems(run(), [""])).toEqual(["bench-comparison: skipped"]);
  });

  it("reports missing results", () => {
    expect(problems({}, [])).toEqual(["There are no results"]);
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
