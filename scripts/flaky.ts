// Finds the tests that fail at random, and runs one many times.
//
//   node scripts/flaky.ts report     prints what CI's runs of the last 7 days show. With
//                                    --write-issue (flaky-tests.yml) it also updates the issue
//   node scripts/flaky.ts deflake    runs TEST in BROWSER, RUNS times (deflake.yml)
//
// A test is flaky if it passed on a retry, or if its job failed and passed on the same files. For a
// pull request that means attempts of one run, because each run merges the branch into whatever main
// is by then. A job that reused an earlier result isn't a pass, and cancelled runs aren't read.
// Runner failures, timeouts and properties that found a failing input are listed apart.
//
// Titles and logs come from whatever a pull request ran, so they're data (see ci-report.ts).
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import {
  cleanLine,
  type FailedJob,
  type Failure,
  FLAKY_ISSUE,
  failures,
  flakyIssue,
  flakyMarker,
  passedOnRetry,
  testKey,
} from "./ci-report.ts";
import { apiWith, type Gh, gh, REPO } from "./gh.ts";
import { type Job, passed, type Run } from "./reuse-results.ts";

const DAYS = 7;

export type CiRun = Pick<Run, "id" | "event" | "head_sha" | "conclusion"> & {
  created_at: string;
  check_suite_node_id: string;
};
export type CiJob = FailedJob & Job & { id: number; started: string };

export interface Seen {
  group: "flaky" | "random" | "infrastructure";
  failure: Failure;
  /** How it showed: on a retry, or on the same files. */
  how: string;
  date: string;
  url: string;
}

/** What the runs show, one entry for each time a test or a runner failed, in the runs' order. */
export function classify(runs: readonly { run: CiRun; jobs: readonly CiJob[] }[]): Seen[] {
  const files = ({ event, id, head_sha }: CiRun) =>
    event === "pull_request" ? `run ${id}` : head_sha;
  const passes = new Set(
    runs.flatMap(({ run, jobs }) => jobs.filter(passed).map(({ name }) => `${files(run)} ${name}`)),
  );
  return runs.flatMap(({ run, jobs }) =>
    jobs.flatMap((job) => {
      if (job.name === "ci-ok") return [];
      const seen = (group: Seen["group"], how: string) => (failure: Failure) => ({
        ...{ group, how, failure, date: job.started.slice(0, 10) },
        url: `https://github.com/${REPO}/actions/runs/${run.id}/job/${job.id}`,
      });
      if (job.conclusion === "success") {
        return passedOnRetry(job).map(seen("flaky", "passed on a retry"));
      }
      if (job.conclusion === "skipped" || job.conclusion === "neutral") return [];
      const again = passes.has(`${files(run)} ${job.name}`);
      // A budget that a slow runner breaks once is as random as a test.
      const failed = failures([job]).flatMap((failure): Seen[] => {
        if (failure.kind === "infrastructure") return [seen("infrastructure", "")(failure)];
        if (failure.kind === "rule") return [];
        if (failure.log.some((line) => line.includes("Counterexample:"))) {
          // Without a pass, a pull request's own change is what the property caught.
          return again || run.event !== "pull_request" ? [seen("random", "")(failure)] : [];
        }
        return again ? [seen("flaky", "failed and passed on the same files")(failure)] : [];
      });
      return [...failed, ...passedOnRetry(job).map(seen("flaky", "passed on a retry"))];
    }),
  );
}

/** Text from a run as a code span: it can't mention anyone, link anything or end the span. */
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;

const GROUPS = {
  flaky: "Flaky",
  random: "Random inputs that found a failing case (not flaky)",
  infrastructure: "Runner failures, network failures and timeouts (not flaky)",
};
const MOST = 40;

/** The issue's text. The hidden lines at its end are what ci-report.ts reads. */
export function issueBody(seen: readonly Seen[], runs: number, today: string): string {
  const parts = [
    `flaky-tests.yml rewrites this issue every week, so don't edit it. Read on ${today}: ${runs} CI runs of the last ${DAYS} days, all on Linux.`,
  ];
  if (seen.length === 0) parts.push("Nothing to report.");
  const markers: string[] = [];
  for (const [group, heading] of Object.entries(GROUPS)) {
    const tests = new Map<string, Seen[]>();
    for (const one of seen.filter((other) => other.group === group)) {
      const key = testKey(one.failure.job, one.failure);
      tests.set(key, [...(tests.get(key) ?? []), one]);
    }
    const lines = [...tests]
      .sort(([, a], [, b]) => b.length - a.length)
      .map(([key, times]) => {
        const { failure } = times[0] as Seen;
        const file = failure.where?.split(":")[0];
        const [job = ""] = JSON.parse(key) as string[];
        // Only a test that main has: a pull request could name anything.
        if (group === "flaky" && failure.kind === "test" && file && existsSync(file)) {
          markers.push(flakyMarker(key));
        }
        const dates = times.map(({ date }) => date).sort();
        const links = times.slice(0, 5).map(({ url }, i) => `[${i + 1}](${url})`);
        const facts = [
          `${times.length}×`,
          code(job),
          ...new Set(times.map(({ how }) => how).filter(Boolean)),
          `first ${dates[0]}, last ${dates.at(-1)}`,
          links.join(" "),
        ];
        const inputs =
          group === "random"
            ? [
                "Add the counterexample to the property's `examples`, so it's always tried.",
                ...failure.log
                  .filter((line) => /seed:|Counterexample:/.test(line))
                  .map((line) => code(line.trim())),
              ].map((line) => `\n  - ${line}`)
            : [];
        const name = file ? `${file} › ${failure.what}` : failure.what;
        return `- ${code(name)}: ${facts.join("; ")}${inputs.join("")}`;
      });
    if (lines.length === 0) continue;
    const more = lines.length > MOST ? [`- and ${lines.length - MOST} more`] : [];
    parts.push(`## ${heading}`, [...lines.slice(0, MOST), ...more].join("\n"));
  }
  if (markers.length > 0) parts.push(markers.slice(0, MOST).join("\n"));
  return `${parts.join("\n\n")}\n`;
}

interface CheckSuite {
  checkRuns: {
    nodes: {
      databaseId: number;
      name: string;
      conclusion: string | null;
      startedAt: string | null;
      steps: { nodes: { name: string; conclusion: string | null }[] };
      annotations: {
        nodes: {
          path: string;
          title: string | null;
          message: string;
          annotationLevel: string | null;
          location: { start: { line: number } };
        }[];
      };
    }[];
  };
}

// shortcut: 100 jobs a run, which is five attempts. Read further pages if runs get that long.
const JOBS_QUERY = `query($id: ID!) { node(id: $id) { ... on CheckSuite {
  checkRuns(first: 100, filterBy: { checkType: ALL }) { nodes { databaseId name conclusion startedAt
    steps(first: 60) { nodes { name conclusion } }
    annotations(first: 50) { nodes { path title message annotationLevel location { start { line } } } }
  } } } } }`;

/** Every attempt's jobs in a run. */
async function readJobs(run: Gh, { check_suite_node_id: id, created_at }: CiRun): Promise<CiJob[]> {
  const ask = () => apiWith(run)("/graphql", { query: JOBS_QUERY, variables: { id } });
  // GitHub sometimes cuts an answer off.
  const { data } = (await ask().catch(ask)) as { data: { node: CheckSuite } };
  // An attempt that re-runs some jobs lists the others again.
  const jobs = new Map<string, CiJob>();
  for (const check of data.node.checkRuns.nodes) {
    const { databaseId, name, startedAt } = check;
    const conclusion = check.conclusion?.toLowerCase() ?? null;
    // Some failures can only be told apart by their log. A lost runner leaves none.
    const log =
      conclusion === "failure" || conclusion === "timed_out"
        ? await run(["api", `repos/${REPO}/actions/jobs/${databaseId}/logs`]).catch(() => "")
        : "";
    jobs.set(`${name} ${startedAt}`, {
      ...{ id: databaseId, name, conclusion, log, started: startedAt ?? created_at },
      steps: check.steps.nodes.map((step) => ({
        name: step.name,
        conclusion: step.conclusion?.toLowerCase() ?? null,
      })),
      annotations: check.annotations.nodes.map(({ path, title, message, ...rest }) => ({
        ...{ path, title, message, start_line: rest.location.start.line },
        annotation_level: rest.annotationLevel?.toLowerCase() ?? "",
      })),
    });
  }
  return [...jobs.values()];
}

/** CI's finished runs of the last days, without the cancelled ones. */
export async function readRuns(run: Gh, now: Date) {
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 19);
  const runs: CiRun[] = [];
  for (let page = 1; ; page++) {
    const { workflow_runs } = (await apiWith(run)(
      `actions/workflows/ci.yml/runs?status=completed&created=%3E%3D${since}Z&per_page=100&page=${page}`,
    )) as { workflow_runs: CiRun[] };
    runs.push(...workflow_runs.filter(({ conclusion }) => conclusion !== "cancelled"));
    if (workflow_runs.length < 100) break;
  }
  const read: { run: CiRun; jobs: CiJob[] }[] = [];
  for (let at = 0; at < runs.length; at += 4) {
    const some = runs.slice(at, at + 4);
    read.push(
      ...(await Promise.all(
        some.map(async (one) => ({ run: one, jobs: await readJobs(run, one) })),
      )),
    );
  }
  return read;
}

/** Rewrites the open issue, which notifies nobody, or opens one if a test needs attention. */
export async function writeIssue(run: Gh, seen: readonly Seen[], body: string): Promise<string> {
  const issue = await flakyIssue(apiWith(run));
  if (issue) {
    await run(
      ["api", "-X", "PATCH", `repos/${REPO}/issues/${issue.number}`, "--input", "-"],
      JSON.stringify({ body }),
    );
    return `Updated #${issue.number}.`;
  }
  if (seen.every(({ group }) => group === "infrastructure")) return "No issue is needed.";
  await run(
    ["api", `repos/${REPO}/issues`, "--input", "-"],
    JSON.stringify({ title: FLAKY_ISSUE, body }),
  );
  return "Opened the issue.";
}

interface Suite {
  title: string;
  file: string;
  specs?: { title: string; file: string; tests: { results: Result[] }[] }[];
  suites?: Suite[];
}
interface Result {
  status: string;
  startTime: string;
  attachments: { name: string; path?: string }[];
}

/** Every test in Playwright's JSON, by the name that the issue gives it. */
export function testsIn(suites: readonly Suite[]) {
  const found = new Map<string, { file: string; grep: string; results: Result[] }>();
  const walk = (suite: Suite, file: string, titles: string[]) => {
    for (const spec of suite.specs ?? []) {
      const path = [...titles, spec.title];
      const name = `e2e/${spec.file} › ${path.join(" › ")}`;
      const results = spec.tests.flatMap((test) => test.results);
      const same = found.get(name);
      if (same) same.results.push(...results);
      else {
        // Playwright matches it against "browser file titles", so this can't match a longer title.
        const grep = `\\.ts ${path.join(" ").replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}$`;
        // Tests in *.tests.ts run from the *.spec.ts file that calls them.
        found.set(name, { file, grep, results });
      }
    }
    for (const inner of suite.suites ?? []) walk(inner, file, [...titles, inner.title]);
  };
  for (const suite of suites) walk(suite, suite.file, []);
  return found;
}

/** Runs Playwright without a shell and returns its JSON. */
export type Playwright = (args: readonly string[]) => { suites: Suite[] };

const playwright: Playwright = (args) => {
  mkdirSync("deflake", { recursive: true });
  const output = "deflake/results.json";
  const { error } = spawnSync(
    process.execPath,
    ["node_modules/@playwright/test/cli.js", "test", ...args, "--reporter=list,json"],
    { stdio: "inherit", env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: output } },
  );
  if (error) throw error;
  return JSON.parse(readFileSync(output, "utf8"));
};

/** Runs one test many times, one after the other, and counts how often it failed. */
export function deflake(
  { TEST = "", BROWSER = "", RUNS = "" }: Record<string, string | undefined>,
  run: Playwright,
): { failed: number; summary: string; trace: string | undefined } {
  if (!["chromium", "firefox", "webkit"].includes(BROWSER)) throw new Error("Unknown browser.");
  if (!/^([1-9]|[1-4]\d|50)$/.test(RUNS)) throw new Error("The number of runs must be 1 to 50.");
  const project = `--project=${BROWSER}`;
  const tests = testsIn(run([project, "--list"]).suites);
  const test = tests.get(TEST);
  if (!test) throw new Error(`No such test. The tests are:\n${[...tests.keys()].join("\n")}`);

  const flags = ["--workers=1", "--retries=0", "--trace=retain-on-failure"];
  const { suites } = run([
    test.file,
    project,
    `--grep=${test.grep}`,
    `--repeat-each=${RUNS}`,
    ...flags,
  ]);
  const results = (testsIn(suites).get(TEST)?.results ?? [])
    .filter(({ status }) => status !== "skipped")
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  if (results.length !== Number(RUNS)) {
    throw new Error(`Only ${results.length} of ${RUNS} runs took place, so this proves nothing.`);
  }
  const bad = results.filter(({ status }) => status !== "passed");
  const rate = `${bad.length} of ${RUNS} runs failed (${Math.round((100 * bad.length) / results.length)}%)`;
  return {
    failed: bad.length,
    summary: `${code(TEST)} in ${BROWSER}: ${rate}. Every run recorded a trace, which slows it a little.`,
    trace: bad[0]?.attachments.find(({ name }) => name === "trace")?.path,
  };
}

if (import.meta.main) {
  const [command, flag] = process.argv.slice(2);
  const tell = (text: string) => {
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
    // The runner reads commands in what a step prints.
    process.stdout.write(`${text.split("\n").map(cleanLine).join("\n")}\n`);
  };
  if (command === "report") {
    const now = new Date();
    const runs = await readRuns(gh, now);
    const seen = classify(runs);
    const body = issueBody(seen, runs.length, now.toISOString().slice(0, 10));
    tell(body);
    if (flag === "--write-issue") tell(await writeIssue(gh, seen, body));
  } else if (command === "deflake") {
    const { failed, summary, trace } = deflake(process.env, playwright);
    tell(summary);
    if (trace) copyFileSync(trace, "deflake/trace.zip");
    if (failed > 0) process.exitCode = 1;
  } else {
    console.error("Usage: node scripts/flaky.ts report [--write-issue] | deflake");
    process.exitCode = 2;
  }
}
