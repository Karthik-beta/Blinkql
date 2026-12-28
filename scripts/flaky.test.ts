import { describe, expect, it } from "vitest";
import { type Annotation, FLAKY_ISSUE, markdown, markFlaky, report } from "./ci-report.ts";
import {
  type CiJob,
  type CiRun,
  classify,
  deflake,
  issueBody,
  type Playwright,
  readRuns,
  testsIn,
  writeIssue,
} from "./flaky.ts";
import type { Gh } from "./gh.ts";

const FILE = "e2e/history.spec.ts";
const TITLE =
  "query history and saved queries › keeps past runs across a reload and runs one again";
const LISTED = `[firefox] › ${FILE}:53:3 › ${TITLE} `;

const note = (title: string, message: string, path = ".github", line = 1): Annotation => ({
  ...{ path, title, message, start_line: line },
  annotation_level: "failure",
});
/** What Playwright leaves on a job, in run 52283090257 for example. */
const playwright = (outcome: "failed" | "flaky", listed = LISTED) => [
  note(
    "🎭 Playwright Run Summary",
    `  1 ${outcome}\n    ${listed}\n  1 skipped\n  60 passed (3.1m)`,
  ),
  note(listed, `  1) ${listed}\n    Error: strict mode violation`, FILE, 14),
];

const run = (id: number, given: Partial<CiRun> = {}): CiRun => ({
  ...{ id, event: "push", head_sha: "abc", conclusion: "success" },
  ...{ created_at: "2026-12-27T10:00:00Z", check_suite_node_id: `S${id}`, ...given },
});
const job = (
  conclusion: string,
  annotations: Annotation[] = [],
  { step = "Run Playwright", ...given }: Partial<CiJob> & { step?: string } = {},
): CiJob => ({
  ...{ id: 9, name: "e2e (firefox) 2/4", conclusion, annotations, log: "" },
  ...{ steps: [{ name: step, conclusion }], started: "2026-12-27T10:01:00Z", ...given },
});
const failed = () => job("failure", playwright("failed"));
const groups = (...runs: Parameters<typeof classify>[0]) =>
  classify(runs).map(({ group, failure }) => [group, failure.what]);

describe("what counts as flaky", () => {
  it("counts a test that passed on a retry, in a job that passed or failed", () => {
    for (const conclusion of ["success", "failure"]) {
      const jobs = [job(conclusion, playwright("flaky"))];
      expect(groups({ run: run(1), jobs })).toContainEqual(["flaky", TITLE]);
    }
    expect(groups({ run: run(1), jobs: [job("success")] })).toEqual([]);
  });

  it("counts a test that failed and passed on the same commit, but not on another", () => {
    const failing = { run: run(1), jobs: [failed()] };
    const passing = { run: run(2, { event: "schedule" }), jobs: [job("success")] };
    expect(groups(failing, passing)).toEqual([["flaky", TITLE]]);
    expect(groups(failing)).toEqual([]);
    expect(groups(failing, { ...passing, run: run(2, { head_sha: "def" }) })).toEqual([]);
  });

  it("compares a pull request's attempts, but not its runs, which merged different mains", () => {
    const pull = { event: "pull_request" };
    expect(groups({ run: run(1, pull), jobs: [failed(), job("success")] })).toHaveLength(1);
    const runs = [failed(), job("success")].map((one, i) => ({ run: run(i, pull), jobs: [one] }));
    expect(groups(...runs)).toEqual([]);
  });

  it("doesn't take a job that reused a result for a pass", () => {
    const reused = job("success", [], { step: "Look for an earlier result" });
    expect(groups({ run: run(1), jobs: [failed(), reused] })).toEqual([]);
  });

  it("lists a runner failure apart, and leaves out a broken rule", () => {
    const jobs = [
      job("failure", [], { step: "Install browser" }),
      job("success"),
      job("failure", [], { name: "checks", step: "Lint and format (Biome)" }),
      job("success", [], { name: "checks", step: "Build" }),
    ];
    expect(classify([{ run: run(1), jobs }]).map(({ group }) => group)).toEqual(["infrastructure"]);
  });

  it("lists a failing random input apart, with how to keep it", () => {
    const path = "src/features/share/share-link.test.ts";
    const message =
      'Error: Property failed after 3 tests\n{ seed: 42, path: "2:0" }\nCounterexample: ["@a"]';
    const step = "Unit tests with coverage";
    const found = job("failure", [note(`${path} > round trip`, message, path, 80)], {
      name: "checks",
      step,
    });
    const jobs = [found, job("success", [], { name: "checks", step: "Build" })];
    const seen = classify([{ run: run(1), jobs }]);
    expect(seen.map(({ group }) => group)).toEqual(["random"]);
    expect(seen[0]?.failure.fix).toContain("add the counterexample");
    const body = issueBody(seen, 1, "2026-12-28");
    expect(body).toContain('`Counterexample: ["@a"]`');
    expect(body).toContain("`examples`");
    expect(body).not.toContain("known-flaky");
    // On a pull request it's the change's own failure.
    expect(groups({ run: run(1, { event: "pull_request" }), jobs: [found] })).toEqual([]);
  });
});

describe("the issue", () => {
  const seen = (listed?: string) =>
    classify([{ run: run(1), jobs: [job("success", playwright("flaky", listed))] }]);

  it("says how often, where, when and in which runs", () => {
    const later = {
      run: run(2),
      jobs: [job("success", playwright("flaky"), { started: "2026-12-28T01:00:00Z" })],
    };
    const body = issueBody([...seen(), ...classify([later])], 80, "2026-12-28");
    expect(body).toContain(
      `- \`${FILE} › ${TITLE}\`: 2×; \`e2e (firefox)\`; passed on a retry; first 2026-12-27, last 2026-12-28; [1](https://github.com/Karthik-beta/Blinkql/actions/runs/1/job/9) [2](`,
    );
  });

  it("keeps a hostile title inside its code span, and never marks a file main lacks", () => {
    const body = issueBody(
      seen("[webkit] › e2e/none.spec.ts:1:1 › a` @someone --> <b>"),
      1,
      "2026-12-28",
    );
    expect(body).toContain("`e2e/none.spec.ts › a' @someone --> <b>`");
    expect(body).not.toContain("<!--");
    const marked = issueBody(seen(`[webkit] › ${FILE}:1:1 › a --> <b>`), 1, "2026-12-28");
    expect(marked.split("<!--")[1]).toMatch(/^[^<>]* -->\n$/);
  });

  it("links the newest five runs, which come first", () => {
    const runs = [9, 8, 7, 6, 5, 4].map((id) => ({
      run: run(id),
      jobs: [job("success", playwright("flaky"))],
    }));
    const links = issueBody(classify(runs), 6, "2026-12-28").match(/(?<=runs\/)\d(?=\/job)/g);
    expect(links).toEqual(["9", "8", "7", "6", "5"]);
  });

  const issue = (login: string) => ({
    ...{ number: 5, title: FLAKY_ISSUE, body: "", html_url: "https://x/5", user: { login } },
  });
  const github = (issues: object[]) => {
    const writes: string[] = [];
    const gh: Gh = async (args, input) => {
      if (input) writes.push(args.join(" "));
      return JSON.stringify(input ? {} : issues);
    };
    return { gh, writes };
  };

  it("is rewritten when there's nothing to report, but never opened for that", async () => {
    const empty = issueBody([], 80, "2026-12-28");
    expect(empty).toContain("Nothing to report.");
    const open = github([issue("someone"), issue("github-actions[bot]")]);
    await writeIssue(open.gh, [], empty);
    expect(open.writes).toEqual([expect.stringMatching(/^api -X PATCH .*issues\/5 /)]);
    const none = github([issue("someone")]);
    await writeIssue(none.gh, [], empty);
    const lost = job("failure", [], { step: "Install browser" });
    await writeIssue(none.gh, classify([{ run: run(1), jobs: [lost] }]), "text");
    expect(none.writes).toEqual([]);
    await writeIssue(none.gh, seen(), "text");
    expect(none.writes).toHaveLength(1);
  });

  it("marks its tests in the report, in the listed browser only, and the failure stays", async () => {
    const body = issueBody(seen(), 1, "2026-12-28").replaceAll("\n", "\r\n");
    const api = (login: string) => async () => [{ ...issue(login), body }];
    const { failures } = await import("./ci-report.ts");
    const bot = "github-actions[bot]";
    const own = failures([failed()]);
    const [marked, ...rest] = await markFlaky(api(bot), own);
    expect(rest).toEqual([]);
    expect(marked).toMatchObject({ code: "E2E-001", kind: "flaky", what: TITLE });
    expect(marked?.fix).toContain("https://x/5");
    const facts = { head: "a", run: null, behind_main: 0, conflicts: false, overlaps: [] };
    expect(markdown(report(facts, marked ? [marked] : []))).toContain("- failures: 1\n");

    const both = failures([failed(), { ...failed(), name: "e2e (webkit) 2/4" }]);
    expect(await markFlaky(api(bot), both)).toEqual(both);
    expect(await markFlaky(api("someone"), own)).toEqual(own);
    expect(await markFlaky(() => Promise.reject(new Error("down")), own)).toEqual(own);
  });
});

it("reads every attempt once, retries a cut-off answer and leaves out cancelled runs", async () => {
  const check = (databaseId: number, conclusion: string, startedAt: string) => ({
    ...{ databaseId, name: "e2e (firefox) 2/4", conclusion, startedAt },
    steps: { nodes: [{ name: "Run Playwright", conclusion }] },
    annotations: {
      nodes: playwright("failed").map(({ start_line, annotation_level, ...rest }) => ({
        ...{
          ...rest,
          annotationLevel: annotation_level,
          location: { start: { line: start_line } },
        },
      })),
    },
  });
  const nodes = [
    check(1, "FAILURE", "2026-12-27T10:00:00Z"),
    check(2, "SUCCESS", "2026-12-27T11:00:00Z"),
    check(3, "SUCCESS", "2026-12-27T11:00:00Z"),
  ];
  let asked = 0;
  const gh: Gh = async (args) => {
    if (args[1]?.endsWith("/logs")) throw new Error("gone");
    if (args[1] !== "graphql") {
      return JSON.stringify({ workflow_runs: [run(1), run(2, { conclusion: "cancelled" })] });
    }
    asked++;
    return asked === 1 ? '{"data":' : JSON.stringify({ data: { node: { checkRuns: { nodes } } } });
  };
  const runs = await readRuns(gh, new Date("2026-12-28T00:00:00Z"));
  expect(asked).toBe(2);
  expect(runs.map(({ jobs }) => jobs.length)).toEqual([2]);
  expect(groups(...runs)).toEqual([["flaky", TITLE]]);
});

describe("deflake", () => {
  const NAME = "e2e/landing.tests.ts › landing page (dark) › has no (serious) violations";
  const suites = (statuses: string[]) => [
    {
      ...{ title: "landing.dark.spec.ts", file: "landing.dark.spec.ts" },
      suites: [
        {
          ...{ title: "landing page (dark)", file: "landing.tests.ts" },
          specs: statuses.map((status, i) => ({
            ...{ title: "has no (serious) violations", file: "landing.tests.ts" },
            tests: [
              {
                results: [
                  {
                    ...{ status, startTime: `2026-12-28T00:00:0${9 - i}Z` },
                    attachments: [{ name: "trace", path: `trace-${i}.zip` }],
                  },
                ],
              },
            ],
          })),
        },
      ],
    },
  ];
  const start = (given: object, statuses: string[] = ["passed"]) => {
    const calls: (readonly string[])[] = [];
    const tool: Playwright = (args) => {
      calls.push(args);
      return { suites: suites(args.includes("--list") ? ["skipped"] : statuses) };
    };
    const inputs = { TEST: NAME, BROWSER: "webkit", RUNS: "1", ...given };
    return { calls, result: () => deflake(inputs, tool) };
  };

  it("runs exactly the test it's given, one at a time without retries", () => {
    const { calls, result } = start({ RUNS: "4" }, ["passed", "failed", "timedOut", "passed"]);
    expect(result()).toMatchObject({
      failed: 2,
      summary: expect.stringContaining("2 of 4 runs failed (50%)"),
      // The earlier failure, though it's listed later.
      trace: "trace-2.zip",
    });
    expect(calls[1]).toEqual([
      "landing.dark.spec.ts",
      "--project=webkit",
      "--grep=\\.ts landing page \\(dark\\) has no \\(serious\\) violations$",
      "--repeat-each=4",
      "--workers=1",
      "--retries=0",
      "--trace=retain-on-failure",
    ]);
  });

  it("refuses inputs that aren't on the lists before it runs anything", () => {
    for (const RUNS of ["0", "51", "5; ls", "", "1e1"]) {
      const { calls, result } = start({ RUNS });
      expect(result).toThrow("1 to 50");
      expect(calls).toEqual([]);
    }
    expect(start({ BROWSER: "chrome --x" }).result).toThrow("Unknown browser");
    const { calls, result } = start({ TEST: "--config=evil.ts" });
    expect(result).toThrow(`The tests are:\n${NAME}`);
    expect(calls).toHaveLength(1);
  });

  it("doesn't call it proof if the test was skipped or ran too few times", () => {
    expect(start({}, ["skipped"]).result).toThrow("Only 0 of 1");
    expect(start({ RUNS: "3" }, ["passed", "passed"]).result).toThrow("Only 2 of 3");
  });

  it("names tests as Playwright's summary does", () => {
    expect([...testsIn(suites(["passed"])).keys()]).toEqual([NAME]);
  });
});
