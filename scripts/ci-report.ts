// Says what failed in a CI run, where, and how to reproduce and fix it, so nobody has to open the
// logs. ci-ok runs it after a failure and writes report.json (an artifact) and the same facts to the
// step summary. `pnpm explain` prints it on your own computer, and `pnpm preflight --json` uses the
// same shape.
//
// Titles, messages and logs come from whatever the pull request ran, so they're data: cut to size,
// stripped of anything a terminal, a runner or Markdown would act on, and never run.
import { appendFileSync, writeFileSync } from "node:fs";
import type { section } from "./behaviour/compare.ts";
import { type Context, currentRun } from "./reuse-results.ts";

export interface Failure {
  /** Stable, such as E2E-001. */
  code: string;
  job: string;
  step: string;
  /** flaky: a test that the "Flaky tests" issue (flaky.ts) lists. The run fails all the same. */
  kind: "rule" | "test" | "budget" | "flaky" | "infrastructure";
  /** file:line, or null if the failure has no place in the code. */
  where: string | null;
  /** What failed: a test's title, an error or a budget's name. */
  what: string;
  /** Other jobs that failed for the same reason. */
  also: string[];
  budget?: { actual: string; limit: string; over: string };
  log: string[];
  /** An exact local command, or null if only CI can tell. */
  reproduce: string | null;
  fix: string;
  docs: string;
}

/** Readers must ignore keys they don't know. */
export interface Report {
  schema: 1;
  head: string;
  run: string | null;
  /** Commits on main that the branch lacks. Null if unknown. */
  behind_main: number | null;
  conflicts: boolean | null;
  failures: Failure[];
  /** Failures left out because there were too many. */
  omitted: number;
  /** Open pull requests that change the same files. Null if unknown. */
  overlaps: Overlap[] | null;
  /** What the behaviour check found (scripts/behaviour/), if it ran. */
  behaviour?: ReturnType<typeof section>;
}

export interface Overlap {
  pr: number;
  files: string[];
}

export interface Annotation {
  path: string;
  start_line: number;
  annotation_level: string;
  title: string | null;
  message: string | null;
}
export interface FailedJob {
  name: string;
  conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
  annotations: Annotation[];
  /** The job's log as GitHub serves it, or "" if it can't be read. */
  log: string;
}

const MAX_FAILURES = 20;
const MAX_LINES = 30;
const MAX_WIDTH = 300;
const GUIDE = "https://github.com/Karthik-beta/Blinkql/blob/main/CONTRIBUTING.md";

const SECRETS = [
  /\b(gh[a-z]_|github_pat_|npm_|sk-|xox[a-z]-|glpat-|AKIA|AIza|vc[a-z]_)[\w-]{10,}/g,
  /\beyJ[\w-]{8,}\.[\w-]+(\.[\w-]*)?/g,
  /\b(Bearer|Basic)\s+[\w+/=.~-]{8,}/gi,
  /(?<=:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/g,
  /(?<=\b[\w-]*(token|secret|password|passwd|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi,
];

/** One line of untrusted text, safe to print: no escape codes, workflow commands or secrets. */
export function cleanLine(text: string): string {
  let line = text
    .slice(0, 4 * MAX_WIDTH)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what this removes.
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)?|\x1b./g, "")
    .replace(/\t/g, "  ")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "")
    .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "");
  // Again until nothing changes, or removing one could leave another behind.
  for (let before = ""; before !== line; ) {
    before = line;
    line = line.replace(/##\[[^\]]*\]/g, "").replace(/^\s*::[^:]*::/, "");
  }
  for (const secret of SECRETS) line = line.replace(secret, "[removed]");
  return line.length > MAX_WIDTH ? `${line.slice(0, MAX_WIDTH)}…` : line.trimEnd();
}

/** The last lines of a text, cleaned, without the empty ones around them. */
export function cleanLines(text: string, keep: "first" | "last" = "last"): string[] {
  const lines = text.split(/\r?\n/).map(cleanLine);
  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();
  return keep === "last" ? lines.slice(-MAX_LINES) : lines.slice(0, MAX_LINES);
}

/** The log of the step that failed: from its command to the error that ended it. */
export function failedStepLog(log: string): string {
  const lines = log.split(/\r?\n/);
  const end = lines.findIndex((line) =>
    /##\[error\](Process completed|The operation was)/.test(line),
  );
  if (end === -1) return "";
  const start = lines.slice(0, end).findLastIndex((line) => line.includes("##[endgroup]"));
  return lines.slice(start + 1, end).join("\n");
}

/** A path that is safe in a shell command, or undefined. */
const safePath = (path: string) =>
  /^[\w@][\w@./-]*$/.test(path) && !path.includes("..") ? path : undefined;

type Found = Pick<Failure, "code" | "kind" | "what" | "reproduce" | "fix"> &
  Partial<Pick<Failure, "where" | "budget" | "log">> & { docs?: string };

const flags = (browsers: Iterable<string>) =>
  [...browsers].map((browser) => ` --project=${browser}`).join("");

/**
 * The browser tests that failed, or that passed on a retry. The runner annotates at most ten, but
 * the summary lists them all.
 */
function browserFailures(job: FailedJob, outcome: "failed" | "flaky" = "failed"): Found[] {
  const summary = job.annotations.find(({ title }) => title?.includes("Playwright Run Summary"));
  const section = new RegExp(`^ *\\d+ ${outcome}\\n((?: {4}.*\\n?)+)`, "m");
  const listed = section.exec(summary?.message ?? "")?.[1];
  if (outcome === "flaky" && !listed) return [];
  const errors = job.annotations.filter(({ title }) => title?.startsWith("["));
  const name = (title: string) => title.replace(/[\s─]+$/, "").trim();
  const titles = new Set(
    listed
      ? listed.split("\n").filter(Boolean).map(name)
      : errors.map(({ title }) => name(title ?? "")),
  );
  return [...titles].flatMap((title) => {
    const [, browser = "", file = "", line = "", what = ""] =
      /^\[(\w+)\] › ([^:]+):(\d+):\d+ › (.*)$/.exec(title) ?? [];
    if (!what) return [];
    const own = errors.filter((error) => name(error.title ?? "") === title);
    // The first attempt says most. Later ones can fail because of what it left behind.
    const first = own.filter(({ message }) => !message?.includes("Retry #"));
    const best = [...first, ...own].find(({ start_line }) => start_line > 0) ?? own[0];
    // Tests in *.tests.ts run from the *.spec.ts files that share their name.
    const path = safePath(file)?.replace(/tests\.ts$/, "");
    const target = path === file ? `${path}:${line}` : path;
    return {
      code: "E2E-001",
      kind: "test" as const,
      what,
      where: `${file}:${best?.path === file && best.start_line > 0 ? best.start_line : line}`,
      log: cleanLines(best?.message ?? "", "first").slice(1),
      reproduce: target ? `pnpm test:e2e ${target}${flags([browser])}` : null,
      fix: "Run the command, then fix the code, or the test if the behaviour was meant to change.",
    };
  });
}

/** What a failed step means. Steps are recognised by the names ci.yml and pr-title.yml give them. */
function explain(job: FailedJob, step: string): Found[] {
  const inFiles = job.annotations.filter(
    ({ annotation_level, path }) => annotation_level === "failure" && path !== ".github",
  );
  const text = failedStepLog(job.log);
  const lines = text.split("\n").map(cleanLine);
  const typeErrors = inFiles.map(
    ({ path, start_line, message }): Found => ({
      code: "TYPE-001",
      kind: "rule",
      what: message ?? "",
      where: `${path}:${start_line}`,
      log: cleanLines(message ?? "", "first"),
      reproduce: "pnpm typecheck",
      fix: "Fix the type error. The other jobs that build the app fail with it.",
    }),
  );

  if (step === "Typecheck" && typeErrors.length > 0) return typeErrors;
  if (step === "Build") {
    if (typeErrors.length > 0) return typeErrors;
    return [
      {
        code: "BUILD-001",
        kind: "rule",
        what: "The production build failed",
        reproduce: "pnpm build",
        fix: "Fix the error at the end of the log.",
      },
    ];
  }
  if (step === "Lint and format (Biome)" && inFiles.length > 0) {
    return inFiles.map(({ path, start_line, title, message }) => ({
      code: "LINT-001",
      kind: "rule",
      what: `${title}: ${message}`,
      where: `${path}:${start_line}`,
      log: [],
      reproduce: safePath(path) ? `pnpm check ${path}` : "pnpm check",
      fix: "Run pnpm check:fix, then fix by hand what's left.",
    }));
  }
  if (step === "Unit tests with coverage") {
    const floors = lines.flatMap((line): Found[] => {
      const found = /Coverage for (\w+) \(([\d.]+)%\) does not meet .*threshold \(([\d.]+)%\)/.exec(
        line,
      );
      if (!found) return [];
      const [, what = "", actual = "", limit = ""] = found;
      return [
        {
          code: "COVERAGE-001",
          kind: "budget",
          what: `Coverage of ${what}`,
          where: "vite.config.ts",
          budget: {
            actual: `${actual}%`,
            limit: `${limit}%`,
            over: `${(Number(limit) - Number(actual)).toFixed(2)} points below`,
          },
          log: [],
          reproduce: "pnpm test:coverage",
          fix: "Add tests for the code you changed. Don't lower the floor.",
          docs: `${GUIDE}#unit-test-coverage`,
        },
      ];
    });
    const tests = inFiles.map(
      ({ path, start_line, title, message }): Found => ({
        code: "UNIT-001",
        kind: "test",
        what: (title ?? "").replace(`${path} > `, "") || (message ?? ""),
        where: `${path}:${start_line}`,
        log: cleanLines(message ?? "", "first"),
        reproduce: safePath(path) ? `pnpm test ${path}` : "pnpm test",
        fix: message?.includes("Counterexample:")
          ? "Fix the code, and add the counterexample to the property's examples so it's always tried."
          : "Fix the code, or the test if the behaviour was meant to change.",
      }),
    );
    if (floors.length + tests.length > 0) return [...tests, ...floors];
  }
  if (step === "Run Playwright") {
    const tests = browserFailures(job);
    if (tests.length > 0) return tests;
    if (/config\.webServer was not able to start/.test(job.log)) {
      return [
        {
          code: "E2E-002",
          kind: "rule",
          what: "The app didn't build or start, so no browser test ran",
          reproduce: "pnpm build",
          fix: "Fix the build first.",
        },
      ];
    }
  }
  if (step === "Check bundle budgets") {
    const over = lines.flatMap((line, i): Found[] => {
      const by = /Package size limit has exceeded by (.+)/.exec(line)?.[1];
      if (!by) return [];
      const value = (label: string) =>
        lines
          .slice(i + 1, i + 4)
          .find((l) => l.trim().startsWith(label))
          ?.split(/: +/)[1] ?? "";
      return [
        {
          code: "SIZE-001",
          kind: "budget",
          what: lines[i - 1]?.trim() ?? "",
          where: ".size-limit.ts",
          budget: { actual: value("Size:"), limit: value("Size limit:"), over: by },
          log: [],
          reproduce: "pnpm build && pnpm size",
          fix: "Load the new code only when it's needed, or remove some. Don't raise the limit.",
        },
      ];
    });
    if (over.length > 0) return over;
  }
  if (step === "Run Lighthouse CI") {
    const over = lines.flatMap((line, i): Found[] => {
      const metric = /✘ +(\S+) failure/.exec(line)?.[1];
      if (!metric) return [];
      const value = (label: string) =>
        lines
          .slice(i + 1, i + 8)
          .find((l) => l.trim().startsWith(label))
          ?.split(": ")[1] ?? "";
      const page = lines.slice(0, i).findLast((l) => l.includes("result(s) for"));
      const [actual, limit] = [Number(value("found")), Number(value("expected").replace("<=", ""))];
      return [
        {
          code: "LIGHTHOUSE-001",
          kind: "budget",
          what: `${metric} on ${/for \S+?:\d+(\/\S*)/.exec(page ?? "")?.[1] ?? "a page"}`,
          where: "lighthouserc.json",
          budget: {
            actual: `${+actual.toFixed(4)}`,
            limit: `${limit}`,
            over: `${+(actual - limit).toFixed(4)}`,
          },
          log: [],
          reproduce: "pnpm build && pnpm lhci",
          fix: "Find what makes the page slower or move about. Don't raise the limit.",
        },
      ];
    });
    if (over.length > 0) return over;
  }
  if (step === "Run benchmark smoke test") {
    const over = lines.flatMap((line): Found[] => {
      const [, what, actual, limit, unit = ""] =
        /^ +(\S+ \(\w+\) \w+): median ([\d.]+).*? > ([\d.]+)( \S+)?$/.exec(line) ?? [];
      if (!what) return [];
      return [
        {
          code: "BENCH-001",
          kind: "budget",
          what,
          where: "bench/smoke-thresholds.json",
          budget: {
            actual: `${actual}${unit}`,
            limit: `${limit}${unit}`,
            over: `${+(Number(actual) - Number(limit)).toFixed(3)}${unit}`,
          },
          log: [],
          reproduce: "pnpm build && pnpm bench:smoke",
          fix: "Find what got slower. Don't raise the ceiling.",
        },
      ];
    });
    if (over.length > 0) return over;
    return [
      {
        code: "BENCH-002",
        kind: "test",
        what: "The benchmark stopped before it finished",
        reproduce: "pnpm build && pnpm bench:smoke",
        fix: "Usually the app didn't start or a query didn't finish. Look at the browser tests first.",
      },
    ];
  }
  if (step === "Compare query results") {
    return [
      {
        code: "BEHAVIOUR-001",
        kind: "rule",
        what: "Query results changed in a way the pull request doesn't account for",
        reproduce: "pnpm behaviour",
        fix: "Fix the change, or add to the Summary: Intended query changes (ids): reason. A safety change needs the new behaviour in scripts/behaviour/cases.ts.",
        docs: `${GUIDE}#query-behaviour`,
      },
    ];
  }
  if (step === "Lint PR title") {
    return [
      {
        code: "TITLE-001",
        kind: "rule",
        what: "The pull request's title isn't a Conventional Commit of at most 100 characters",
        reproduce: null,
        fix: "Edit the title, for example to feat(editor): add schema-aware autocomplete.",
        docs: `${GUIDE}#workflow`,
      },
    ];
  }
  if (step === "Check commits and description for AI attribution") {
    return [
      {
        code: "COMMIT-001",
        kind: "rule",
        what: "A commit has no sign-off, or credits an AI tool",
        reproduce: null,
        fix: "Run git rebase --signoff origin/main and force-push, or remove the credit.",
        docs: `${GUIDE}#workflow`,
      },
    ];
  }
  if (step.includes("reuse-action")) {
    return [
      {
        code: "LICENCE-001",
        kind: "rule",
        what: "A file doesn't declare its copyright and licence",
        reproduce: null,
        fix: "Add the file to REUSE.toml.",
        docs: `${GUIDE}#licence`,
      },
    ];
  }
  if (step === "Install dependencies" && /ERR_PNPM_(OUTDATED|NO|BROKEN)_LOCKFILE/.test(text)) {
    return [
      {
        code: "DEPS-001",
        kind: "rule",
        what: "pnpm-lock.yaml doesn't match package.json",
        where: "pnpm-lock.yaml",
        reproduce: "pnpm install --frozen-lockfile",
        fix: "Run pnpm install and commit pnpm-lock.yaml.",
      },
    ];
  }
  if (/^(Set up|Install|Cache|Restore|Save|Read|Upload|Post|Run \w[\w-]*\/)/.test(step)) {
    return [
      {
        code: "INFRA-001",
        kind: "infrastructure",
        what: `The runner couldn't finish "${step}"`,
        reproduce: null,
        fix: "Usually not caused by the change. Re-run the failed jobs.",
      },
    ];
  }
  return [
    {
      code: "CI-001",
      kind: "rule",
      what: `"${step}" failed`,
      reproduce: null,
      fix: "Read the log, then the step in .github/workflows.",
    },
  ];
}

/** What failed in one job, or that it ran out of time. */
function failuresOf(job: FailedJob): Failure[] {
  const failed = job.steps.find(({ conclusion }) => conclusion === "failure");
  const stopped = job.steps.find(({ conclusion }) => conclusion === "cancelled");
  const step = (failed ?? stopped)?.name ?? "Set up job";
  const timedOut = job.annotations.some(({ message }) =>
    message?.includes("maximum execution time"),
  );
  const found: Found[] = failed ? explain(job, step) : browserFailures(job);
  if (timedOut || job.conclusion === "timed_out" || !failed) {
    found.push({
      code: "INFRA-002",
      kind: "infrastructure",
      what: timedOut ? `"${step}" ran out of time` : `The job was stopped during "${step}"`,
      reproduce: null,
      fix: "Re-run the failed jobs. If it happens again, look for something in the change that hangs.",
    });
  }
  return found.map((failure) => describe(job, step, failure));
}

/** The browser tests in a job that failed and then passed on a retry. */
export const passedOnRetry = (job: FailedJob): Failure[] =>
  browserFailures(job, "flaky").map((found) => describe(job, "Run Playwright", found));

function describe(job: FailedJob, step: string, failure: Found): Failure {
  return {
    code: failure.code,
    job: cleanLine(job.name),
    step: cleanLine(step),
    kind: failure.kind,
    where: failure.where ? cleanLine(failure.where) : null,
    what: cleanLine(failure.what.split("\n")[0] ?? ""),
    also: [],
    ...(failure.budget && { budget: failure.budget }),
    log: failure.log ?? cleanLines(failedStepLog(job.log)),
    reproduce: failure.reproduce,
    fix: failure.fix,
    docs: failure.docs ?? `${GUIDE}#workflow`,
  };
}

/** Every failure once, however many jobs it broke. */
export function failures(jobs: readonly FailedJob[]): Failure[] {
  const found = new Map<string, Failure>();
  for (const failure of jobs.flatMap(failuresOf)) {
    const { code, where, what, job, reproduce } = failure;
    const key = JSON.stringify(
      code === "E2E-001" ? [code, where?.split(":")[0], what] : [code, where, what],
    );
    const same = found.get(key);
    if (!same) {
      found.set(key, failure);
      continue;
    }
    if (same.job !== job && !same.also.includes(job)) same.also.push(job);
    // The runner's limit on annotations can leave the first one without a message.
    if (same.log.length === 0) Object.assign(same, { where, log: failure.log });
    // One command for every browser it fails in.
    const project = / --project=\w+$/.exec(reproduce ?? "")?.[0];
    if (project && !same.reproduce?.includes(project)) same.reproduce += project;
  }
  // A type error stops the build, so the jobs that needed one didn't fail for their own reasons.
  const cause = [...found.values()].find(({ code }) => code === "TYPE-001" || code === "BUILD-001");
  for (const [key, failure] of found) {
    if (!cause || cause === failure) continue;
    if (failure.code !== "E2E-002" && failure.code !== "BUILD-001") continue;
    for (const job of [failure.job, ...failure.also]) {
      if (job !== cause.job && !cause.also.includes(job)) cause.also.push(job);
    }
    found.delete(key);
  }
  return [...found.values()];
}

export const FLAKY_ISSUE = "Flaky tests";

/** A test on one platform: the job without its shard, the file and the title. */
export const testKey = (job: string, { where, what }: Pick<Failure, "where" | "what">) =>
  JSON.stringify([job.replace(/ \d+(\/\d+)?$/, ""), where?.split(":")[0], what]);

/** The hidden line in the issue that marks a test as flaky. Nothing in it can end the comment. */
export const flakyMarker = (key: string) =>
  `<!-- known-flaky ${key.replace(/[<>]/g, (c) => (c === "<" ? "\\u003c" : "\\u003e"))} -->`;

interface Issue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  user: { login: string } | null;
  pull_request?: object;
}

/** The open issue that flaky-tests.yml wrote. Anyone can use its title, so the author counts. */
export async function flakyIssue(api: Api): Promise<Issue | undefined> {
  const issues = (await api(
    "issues?state=open&creator=github-actions%5Bbot%5D&per_page=100",
  )) as Issue[];
  return issues.find(
    ({ title, user, pull_request }) =>
      title === FLAKY_ISSUE && user?.login === "github-actions[bot]" && !pull_request,
  );
}

/**
 * Marks the tests that the issue lists as flaky in every browser they failed in. It only changes
 * what the report says: the run has failed already. If the issue can't be read, nothing is marked.
 */
export async function markFlaky(api: Api, found: Failure[]): Promise<Failure[]> {
  if (!found.some(({ kind }) => kind === "test")) return found;
  const issue = await flakyIssue(api).catch(() => undefined);
  const lines = new Set(issue?.body?.split(/\r?\n/));
  return found.map((failure) =>
    failure.kind === "test" &&
    [failure.job, ...failure.also].every((job) => lines.has(flakyMarker(testKey(job, failure))))
      ? {
          ...failure,
          kind: "flaky",
          fix: `This test also fails at random (${issue?.html_url}). Unless your change affects what it tests, re-run the failed jobs and leave unrelated code alone. If it fails again, treat it as a real failure.`,
        }
      : failure,
  );
}

export function report(
  facts: Omit<Report, "schema" | "failures" | "omitted">,
  found: Failure[],
): Report {
  const { head, run, behind_main, conflicts, overlaps } = facts;
  return {
    schema: 1,
    head,
    run,
    behind_main,
    conflicts,
    failures: found.slice(0, MAX_FAILURES),
    omitted: Math.max(0, found.length - MAX_FAILURES),
    overlaps,
  };
}

/** Text that Markdown shows as it is. */
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;
/** A code block that nothing in it can close. */
function block(lines: readonly string[]): string[] {
  const longest = Math.max(
    2,
    ...lines.flatMap((line) => line.match(/`+/g) ?? []).map((s) => s.length),
  );
  const fence = "`".repeat(longest + 1);
  return [`${fence}text`, ...lines, fence];
}

/** The report as Markdown, with the same facts and order as the JSON. */
export function markdown(facts: Report): string {
  const { head, run, behind_main, conflicts, overlaps, omitted } = facts;
  const lines = [
    `- head: ${code(head)}`,
    ...(run ? [`- run: ${run}`] : []),
    `- behind_main: ${behind_main ?? "unknown"}`,
    `- conflicts: ${conflicts ?? "unknown"}`,
    `- failures: ${facts.failures.length + omitted}${omitted ? ` (${omitted} not shown)` : ""}`,
    `- overlaps: ${overlaps ? overlaps.length : "unknown"}`,
    ...(overlaps ?? []).map(({ pr, files }) => `  - #${pr}: ${files.map(code).join(", ")}`),
  ];
  for (const failure of facts.failures) {
    const { budget, also } = failure;
    lines.push("", `### ${failure.code} ${code(failure.what)}`, "");
    lines.push(`- kind: ${failure.kind}`);
    lines.push(`- job: ${[failure.job, ...also].map(code).join(", ")}, step ${code(failure.step)}`);
    if (failure.where) lines.push(`- where: ${code(failure.where)}`);
    if (budget) {
      lines.push(
        `- budget: ${code(budget.actual)}, limit ${code(budget.limit)}, over by ${code(budget.over)}`,
      );
    }
    if (failure.reproduce) lines.push(`- reproduce: ${code(failure.reproduce)}`);
    lines.push(`- fix: ${failure.fix}`, `- docs: ${failure.docs}`);
    if (failure.log.length > 0) lines.push("", ...block(failure.log));
  }
  return `${lines.join("\n")}\n`;
}

type Api = Context["api"];
/** Reads a job's log. */
export type ReadLog = (jobId: number) => Promise<string>;

interface ApiJob {
  id: number;
  name: string;
  conclusion: string | null;
  steps?: FailedJob["steps"];
}

/** The failed jobs of a run, with what GitHub kept about each. */
export async function failedJobs(
  api: Api,
  readLog: ReadLog,
  runPath: string,
): Promise<FailedJob[]> {
  const { jobs } = (await api(`${runPath}/jobs?per_page=100`)) as { jobs: ApiJob[] };
  const bad = jobs.filter(
    ({ name, conclusion }) =>
      name !== "ci-ok" && conclusion && !["success", "skipped", "neutral"].includes(conclusion),
  );
  return Promise.all(
    bad.slice(0, MAX_FAILURES).map(async ({ id, name, conclusion, steps }) => ({
      name,
      conclusion,
      steps: steps ?? [],
      // Either can be missing. The report then says less, but still names the job and the step.
      annotations: await api(`check-runs/${id}/annotations?per_page=100`).then(
        (list) => (Array.isArray(list) ? (list as Annotation[]) : []),
        () => [],
      ),
      log: await readLog(id).catch(() => ""),
    })),
  );
}

/** Where a pull request stands against main and the other open ones. Unknown facts are null. */
export async function standing(
  api: Api,
  repo: string,
  number: number,
  head: string,
): Promise<Pick<Report, "behind_main" | "conflicts" | "overlaps">> {
  const [owner, name] = repo.split("/");
  const behind = api(`compare/main...${head}?per_page=1`).then(
    (answer) => (answer as { behind_by?: number }).behind_by ?? null,
    () => null,
  );
  const conflicts = api(`pulls/${number}`).then(
    (answer) => {
      const { mergeable } = answer as { mergeable?: boolean | null };
      return typeof mergeable === "boolean" ? !mergeable : null;
    },
    () => null,
  );
  const overlaps = api("/graphql", {
    query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
      pullRequests(states: OPEN, first: 50) { nodes { number files(first: 100) { nodes { path } } } } } }`,
    variables: { owner, name },
  }).then(
    (answer) => {
      const { data } = answer as {
        data: {
          repository: {
            pullRequests: { nodes: { number: number; files: { nodes: { path: string }[] } }[] };
          };
        };
      };
      return overlapping(
        number,
        data.repository.pullRequests.nodes.map((pull) => ({
          pr: pull.number,
          files: pull.files.nodes.map(({ path }) => path),
        })),
      );
    },
    () => null,
  );
  return { behind_main: await behind, conflicts: await conflicts, overlaps: await overlaps };
}

/** The other pull requests that change a file this one does. */
export function overlapping(number: number, pulls: Overlap[]): Overlap[] {
  const mine = new Set(pulls.find(({ pr }) => pr === number)?.files);
  return pulls
    .filter(({ pr }) => pr !== number)
    .map(({ pr, files }) => ({
      pr,
      files: files
        .filter((file) => mine.has(file))
        .slice(0, 10)
        .map(cleanLine),
    }))
    .filter(({ files }) => files.length > 0);
}

/**
 * A run that failed although none of its jobs did: ci-ok couldn't confirm one of them, or the
 * workflow file is invalid and no job started.
 */
export const noJobFailed = (workflow: string): Failure => ({
  code: "CI-002",
  job: workflow,
  step: "",
  kind: "infrastructure",
  where: null,
  what: "The run failed, but none of its jobs did",
  also: [],
  log: [],
  reproduce: null,
  fix: "Read the run's summary. If a job did nothing, re-run all jobs. If there are no jobs, the workflow file is invalid.",
  docs: `${GUIDE}#workflow`,
});

/** The last part of a log, so that a huge one can't fill the memory. */
async function readTail(response: Response, size = 2 ** 21): Promise<string> {
  let tail = Buffer.alloc(0);
  for await (const chunk of response.body ?? []) {
    tail = Buffer.concat([tail, chunk]).subarray(-size);
  }
  return tail.toString("utf8");
}

if (import.meta.main) {
  const { env } = process;
  const context = currentRun();
  const readLog: ReadLog = async (id) => {
    const response = await fetch(
      `${env.GITHUB_API_URL}/repos/${context.repo}/actions/jobs/${id}/logs`,
      {
        headers: { authorization: `Bearer ${env.GITHUB_TOKEN}` },
        signal: AbortSignal.timeout(20_000),
      },
    );
    return response.ok ? readTail(response) : "";
  };
  const id = `actions/runs/${env.GITHUB_RUN_ID}/attempts/${context.attempt}`;
  const found = await markFlaky(context.api, failures(await failedJobs(context.api, readLog, id)));
  const number = Number(/^refs\/pull\/(\d+)\/merge$/.exec(context.ref)?.[1] ?? 0);
  const head = env.HEAD_SHA || (env.GITHUB_SHA ?? "");
  const facts = number
    ? await standing(context.api, context.repo, number, head)
    : { behind_main: null, conflicts: null, overlaps: null };
  const run = `https://github.com/${context.repo}/${id}`;
  const result = report({ head, run, ...facts }, found.length > 0 ? found : [noJobFailed("CI")]);
  // Written by the behaviour job, its lines already cleaned. Empty when it didn't run.
  if (env.BEHAVIOUR) result.behaviour = JSON.parse(env.BEHAVIOUR);
  writeFileSync("report.json", `${JSON.stringify(result, null, 2)}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, markdown(result));
  // Counts only: the runner reads commands in what a step prints.
  process.stdout.write(`${result.failures.length} failure(s) in report.json and the summary.\n`);
}
