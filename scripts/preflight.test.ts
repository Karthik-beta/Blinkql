import { describe, expect, it } from "vitest";
import { annotationsIn, checksFor, leftToCi } from "./preflight.ts";

const files = new Set([
  "src/lib/cn.ts",
  "src/lib/cn.test.ts",
  "src/app/App.tsx",
  "src/app/App.test.tsx",
  "README.md",
  "src/index.css",
  ".github/bot/gate.js",
  ".github/bot/gate.test.js",
]);
const steps = (...changed: string[]) =>
  checksFor(changed, (path) => files.has(path)).map(({ step, run }) => [step, run.at(-1)]);

describe("checksFor", () => {
  it("runs only what the changed files need", () => {
    expect(steps("README.md")).toEqual([]);
    expect(steps("src/index.css")).toEqual([["Lint and format (Biome)", "src/index.css"]]);
    expect(steps("src/lib/cn.ts")).toEqual([
      ["Typecheck", "false"],
      ["Lint and format (Biome)", "src/lib/cn.ts"],
      ["Unit tests with coverage", "src/lib/cn.test.ts"],
    ]);
    expect(steps("src/app/App.tsx").at(-1)).toEqual([
      "Unit tests with coverage",
      "src/app/App.test.tsx",
    ]);
    expect(steps(".github/bot/gate.js").at(-1)).toEqual([
      "Unit tests with coverage",
      ".github/bot/gate.test.js",
    ]);
  });

  it("type-checks after a deletion, but doesn't pass on the deleted file", () => {
    expect(steps("src/gone.ts")).toEqual([["Typecheck", "false"]]);
  });

  it("never runs a whole suite, a browser, a build or a benchmark", () => {
    const every = [...files, "e2e/a.spec.ts", "bench/run.ts", "vite.config.ts", "package.json"];
    const checks = checksFor(every, () => true);
    for (const { run } of checks) {
      expect(run[0]).toMatch(/^(typescript|@biomejs\/biome|vitest)\//);
      if (run[0]?.startsWith("vitest")) {
        expect(run.slice(3).every((path) => /\.test\.([jt]s|tsx)$/.test(path))).toBe(true);
        expect(run.length).toBeGreaterThan(3);
      }
    }
  });
});

it("lists the heavy checks that CI will run, and none for a README", () => {
  expect(leftToCi(["README.md"])).toHaveLength(2);
  expect(leftToCi(["src/lib/cn.ts"]).join()).toContain("browser tests");
  expect(leftToCi([]).join()).not.toContain("browser tests");
});

it("reads the errors of all three tools", () => {
  const output = [
    "src/a.ts(3,7): error TS2322: Type 'x' is not assignable to type 'y'.",
    "::error title=format,file=src/b.ts,line=1,endLine=2::File content differs",
    "::error file=/repo/src/c.test.ts,title=c > 50%25%2C ok,line=9::Expected%0A1",
    "::warning file=src/d.ts::Not an error",
  ].join("\n");
  expect(
    annotationsIn(output, "/repo").map(({ path, start_line, title, message }) => [
      ...[path, start_line, title, message],
    ]),
  ).toEqual([
    ["src/a.ts", 3, null, "TS2322: Type 'x' is not assignable to type 'y'."],
    ["src/b.ts", 1, "format", "File content differs"],
    ["src/c.test.ts", 9, "c > 50%, ok", "Expected\n1"],
  ]);
});
