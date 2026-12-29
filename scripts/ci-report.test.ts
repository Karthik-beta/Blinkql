import { describe, expect, it } from "vitest";
import fixtures from "./ci-report.fixtures.json" with { type: "json" };
import {
  cleanLine,
  cleanLines,
  type FailedJob,
  type Failure,
  failures,
  markdown,
  overlapping,
  report,
} from "./ci-report.ts";

/** Failed runs of this repository, cut to what matters. Each `run` is the id of the real one. */
const real = (name: keyof typeof fixtures): Failure[] =>
  failures(fixtures[name].jobs.map((job) => ({ ...job, log: job.log.join("\n") })) as FailedJob[]);

const job = (step: string, given: Partial<FailedJob> = {}): FailedJob => ({
  name: "checks",
  conclusion: "failure",
  steps: [{ name: step, conclusion: "failure" }],
  annotations: [],
  log: "",
  ...given,
});
const log = (...lines: string[]) =>
  ["##[endgroup]", ...lines, "##[error]Process completed with exit code 1."].join("\n");
const facts = { head: "abc", run: null, behind_main: 0, conflicts: false, overlaps: [] };

describe("failures in real runs", () => {
  it("lists a test that fails in three browsers once, with one command for all of them", () => {
    const [failure, ...rest] = real("sameTestInThreeBrowsers");
    expect(rest).toEqual([]);
    expect(failure).toMatchObject({
      code: "E2E-001",
      kind: "test",
      step: "Run Playwright",
      where: "e2e/keyboard.spec.ts:75",
      what: "Keyboard › skips past the sidebar to the workspace",
    });
    expect([failure?.job, ...(failure?.also ?? [])].sort()).toEqual([
      "e2e (chromium)",
      "e2e (firefox)",
      "e2e (webkit)",
    ]);
    expect(failure?.reproduce).toMatch(
      /^pnpm test:e2e e2e\/keyboard\.spec\.ts:146( --project=(chromium|firefox|webkit)){3}$/,
    );
    expect(failure?.log.join("\n")).toContain("Tab never reached");
  });

  it("lists a type error once, although it broke seven jobs", () => {
    const [failure, ...rest] = real("typeError");
    expect(rest).toEqual([]);
    expect(failure).toMatchObject({
      code: "TYPE-001",
      kind: "rule",
      where: "src/features/workbook/workbook-files.test.ts:121",
      reproduce: "pnpm typecheck",
    });
    expect([failure?.job, ...(failure?.also ?? [])].sort()).toEqual([
      "bench-smoke",
      "checks",
      "e2e (chromium)",
      "e2e (firefox)",
      "e2e (webkit)",
      "lighthouse",
      "size",
    ]);
  });

  it("gives a budget's size, limit and difference", () => {
    expect(real("bundleBudget")).toMatchObject([
      {
        code: "SIZE-001",
        kind: "budget",
        what: "Workbench (/app/): initial JavaScript",
        where: ".size-limit.ts",
        budget: { actual: "254.98 kB gzipped", limit: "250 kB", over: "4.98 kB" },
      },
    ]);
    expect(real("lighthouseBudget")).toMatchObject([
      {
        code: "LIGHTHOUSE-001",
        kind: "budget",
        what: "cumulative-layout-shift on /docs/",
        budget: { actual: "0.1572", limit: "0.1", over: "0.0572" },
      },
    ]);
  });

  it("tells a stalled package mirror from a fault in the change", () => {
    const [failure, ...rest] = real("packageMirror");
    expect(rest).toEqual([]);
    expect(failure).toMatchObject({ code: "INFRA-001", kind: "infrastructure", reproduce: null });
    expect(failure?.log).toHaveLength(30);
    expect(failure?.log.at(-1)).toContain("failed or stalled (attempt 3 of 3)");
  });

  it("names each file that Biome would format", () => {
    expect(real("formatting").map(({ code, where }) => [code, where])).toEqual([
      ["LINT-001", "src/lib/device-storage.ts:1"],
      ["LINT-001", "src/features/summarise/summarise-sql.ts:1"],
      ["LINT-001", "src/features/catalog/formats.ts:1"],
    ]);
  });
});

describe("failures", () => {
  it("reads coverage floors and benchmark ceilings from the log", () => {
    const coverage =
      "\x1b[31mERROR: Coverage for lines (90.01%) does not meet global threshold (90.59%)\x1b[39m";
    expect(failures([job("Unit tests with coverage", { log: log(coverage) })])).toMatchObject([
      {
        code: "COVERAGE-001",
        budget: { actual: "90.01%", limit: "90.59%", over: "0.58 points below" },
      },
    ]);
    const ceiling = "  rerun-while-running (warm) rerunMs: median 1200.5 ms > 1000 ms";
    expect(failures([job("Run benchmark smoke test", { log: log(ceiling) })])).toMatchObject([
      {
        code: "BENCH-001",
        what: "rerun-while-running (warm) rerunMs",
        budget: { actual: "1200.5 ms", limit: "1000 ms", over: "200.5 ms" },
      },
    ]);
  });

  it("points a unit test at its file", () => {
    const annotations = [
      {
        path: "src/lib/cn.test.ts",
        start_line: 9,
        annotation_level: "failure",
        title: "src/lib/cn.test.ts > cn > joins",
        message: "AssertionError: expected 1 to be 2",
      },
    ];
    expect(failures([job("Unit tests with coverage", { annotations })])).toMatchObject([
      {
        code: "UNIT-001",
        what: "cn > joins",
        where: "src/lib/cn.test.ts:9",
        reproduce: "pnpm test src/lib/cn.test.ts",
      },
    ]);
  });

  it("says when a job ran out of time or was stopped", () => {
    const stopped = {
      conclusion: "cancelled",
      steps: [{ name: "Run Playwright", conclusion: "cancelled" }],
    };
    const message = "The job has exceeded the maximum execution time of 15m0s";
    const annotations = [
      { path: ".github", start_line: 1, annotation_level: "failure", title: "", message },
    ];
    expect(failures([job("", { ...stopped, annotations })])).toMatchObject([
      { code: "INFRA-002", what: '"Run Playwright" ran out of time' },
    ]);
    expect(failures([job("", stopped)])).toMatchObject([
      { code: "INFRA-002", what: 'The job was stopped during "Run Playwright"' },
    ]);
  });

  it("still names the job and step when it knows nothing else", () => {
    expect(failures([job("A new step")])).toMatchObject([
      { code: "CI-001", job: "checks", step: "A new step", log: [] },
    ]);
  });

  it("puts no file name that a shell could act on into a command", () => {
    const lint = (path: string) =>
      failures([
        job("Lint and format (Biome)", {
          annotations: [
            { path, start_line: 1, annotation_level: "failure", title: "format", message: "x" },
          ],
        }),
      ])[0]?.reproduce;
    expect(lint("src/a.ts")).toBe("pnpm check src/a.ts");
    for (const path of [
      "a.ts; curl x",
      "$(id).ts",
      "a b.ts",
      "`id`.ts",
      "--write",
      "../a.ts",
      "src/../../a.ts",
    ]) {
      expect(lint(path)).toBe("pnpm check");
    }
  });
});

describe("untrusted text", () => {
  it("removes timestamps, escape codes, control characters and workflow commands", () => {
    expect(cleanLine("2026-12-27T10:00:00.1234567Z \x1b[31mred\x1b[0m\x07")).toBe("red");
    expect(cleanLine("\x1b]8;;https://evil.example\x07link\x1b]8;;\x07")).toBe("link");
    expect(cleanLine("::error file=a.ts::message")).toBe("message");
    expect(cleanLine("###[x]#[error]message")).toBe("message");
    expect(cleanLine("::a::::set-output name=x::y")).toBe("y");
    expect(cleanLine("safe\u202etxt")).toBe("safetxt");
  });

  it("removes what looks like a secret", () => {
    // Joined here so that no scanner takes them for real ones.
    const samples = [
      ["ghp", "a".repeat(36)].join("_"),
      ["github", "pat", "B".repeat(30)].join("_"),
      ["npm", "c".repeat(36)].join("_"),
      ["eyJhbGciOiJIUzI1", "eyJzdWIiOiIxMjM0", "c2lnbmF0dXJl"].join("."),
    ];
    for (const secret of samples) {
      expect(cleanLine(`before ${secret} after`)).toBe("before [removed] after");
    }
    expect(cleanLine("authorization: Bearer abcdefghijkl")).not.toContain("abcdefghijkl");
    expect(cleanLine("API_KEY=hunter2hunter2")).toBe("API_KEY=[removed]");
    expect(cleanLine("https://me:hunter2@example.com/x")).toBe(
      "https://me:[removed]@example.com/x",
    );
    expect(cleanLine("Expected token but found keyword SELECT")).toContain("found keyword");
  });

  it("limits the lines, their length and the failures", () => {
    const long = cleanLines("x".repeat(5000).concat("\n").repeat(500));
    expect(long).toHaveLength(30);
    expect(Math.max(...long.map((line) => line.length))).toBeLessThanOrEqual(301);
    const many = Array.from({ length: 45 }, (_, i) => job(`Step ${i}`, { name: `job ${i}` }));
    const result = report(facts, failures(many));
    expect(result.failures).toHaveLength(20);
    expect(result.omitted).toBe(25);
    expect(markdown(result)).toContain("failures: 45 (25 not shown)");
  });

  it("can't break out of the summary's Markdown", () => {
    const title = "[webkit] › e2e/a.spec.ts:1:1 › `</code>` # <img src=x> @someone";
    const message = `${title}\n\`\`\`\n# Heading\n\`\`\`\`\`\n<script>`;
    const annotations = [
      { path: "e2e/a.spec.ts", start_line: 4, annotation_level: "failure", title, message },
    ];
    const text = markdown(report(facts, failures([job("Run Playwright", { annotations })])));
    expect(text).toContain("### E2E-001 `'</code>' # <img src=x> @someone`\n");
    expect(text).toContain("\n``````text\n```\n# Heading\n`````\n<script>\n``````\n");
  });
});

it("finds the other pull requests that change the same files", () => {
  const pulls = [
    { pr: 1, files: ["a.ts", "b.ts"] },
    { pr: 2, files: ["b.ts", "c.ts"] },
    { pr: 3, files: ["d.ts"] },
  ];
  expect(overlapping(1, pulls)).toEqual([{ pr: 2, files: ["b.ts"] }]);
});
