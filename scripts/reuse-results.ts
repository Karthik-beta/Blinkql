// Finds an earlier CI run that already tested the same files, so that this run needn't repeat it.
// Writes the jobs it covers to GITHUB_OUTPUT. Whenever something is missing, unclear or can't be
// read, it writes nothing, and every job runs. ci-ok.ts looks again before it accepts the result.
//
//   pull request     the browser tests, if the same inputs passed on main or earlier in this PR
//   push to main     every job, if the merged pull request's last run tested exactly main's files
//   anything else    nothing: nightly and manual runs, and "Re-run all jobs", always run in full
//
// Why a result can be trusted: no job leaves a marker behind, because a pull request can change
// what a job writes to a cache, an artifact or a check run. Everything here comes from what GitHub
// itself records about a run (repository, workflow file, event, commit, and the result of each job
// and step) and from the commits. A job can pass without testing anything, so the step that does
// the work must have passed too. The files a run tested are worked out from git, and must equal this run's,
// ci.yml and the scripts included. So a run of an edited workflow only ever matches the same edit.
//
// GitHub doesn't record which merge commit a pull request's run tested, and refs/pull/N/merge moves.
// But it merged the recorded head into some commit of main, so every merge it can have been is made
// again here, and all of them have to match. That needs main to have been the base all along.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { isTrivial } from "./change-scope.ts";

const WORKFLOW = ".github/workflows/ci.yml";
const BROWSERS = ["chromium", "firefox", "webkit"];
/** The step in each job that shows it did its work. A job that needn't do it skips this step. */
const WORK: Record<string, string> = {
  checks: "Build",
  e2e: "Run Playwright",
  size: "Check bundle budgets",
  lighthouse: "Run Lighthouse CI",
  "bench-smoke": "Run benchmark smoke test",
};
export const JOBS = Object.keys(WORK);
/** The most items the API returns at once. */
const PAGE = 100;

export interface Run {
  id: number;
  run_number: number;
  run_attempt: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  head_branch: string | null;
  head_sha: string;
  head_repository: { full_name: string } | null;
}
export interface Job {
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
}
interface Side {
  ref: string;
  sha: string;
  repo: { full_name: string } | null;
}
export interface Pull {
  number: number;
  merged_at: string | null;
  merge_commit_sha: string | null;
  base: Side;
  head: Side;
}

export interface Context {
  /** Reads a path of the REST API, or sends `body` to it. */
  api: (path: string, body?: object) => Promise<unknown>;
  cwd: string;
  /** owner/name */
  repo: string;
  event: string;
  attempt: string;
  runNumber: number;
  /** For a push, the commit the branch was at until then. */
  before: string;
  /** For a pull request, refs/pull/<number>/merge. */
  ref: string;
  /** For a pull request, its branch. */
  headRef: string;
}

export interface Reuse {
  jobs: string[];
  run: Run;
}

/**
 * Whether the browser tests' result can depend on a file. Everything can, except files on the
 * trivial list, unit tests and the contributor bot. Playwright would run a *.test.ts file in
 * e2e/, so those count.
 */
export function affectsBrowserTests(path: string): boolean {
  return !isTrivial([path]) && !/^(src|bench|scripts)\/.*\.test\.tsx?$|^\.github\/bot\//.test(path);
}

/** The job's name in the workflow, without its browser and shard. */
const jobId = ({ name }: Job) => name.split(" ")[0] ?? "";

/** Whether a job passed and really did its work. */
export const passed = (job: Job) =>
  job.conclusion === "success" &&
  job.steps?.some(({ name, conclusion }) => name === WORK[jobId(job)] && conclusion === "success");

/** The jobs in a run that didn't do their work, or of which some shard didn't. */
export function idleJobs(jobs: readonly Job[]): string[] {
  return JOBS.filter((id) => {
    const own = jobs.filter((job) => jobId(job) === id);
    return own.length === 0 || !own.every(passed);
  });
}

/** "passed" only if every shard of every browser really ran and passed. */
export function browserTests(jobs: readonly Job[]): "passed" | "failed" | "unknown" {
  const tests = jobs.filter((job) => jobId(job) === "e2e");
  if (tests.some(({ conclusion }) => conclusion === "failure" || conclusion === "timed_out")) {
    return "failed";
  }
  const names = new Set(tests.map(({ name }) => name));
  const complete = BROWSERS.every((browser) => {
    const shard = [...names].find((name) => name.startsWith(`e2e (${browser}) `));
    const count = Number(/ \d+\/(\d+)$/.exec(shard ?? "")?.[1] ?? 0);
    return (
      count > 0 &&
      Array.from({ length: count }, (_, i) => `e2e (${browser}) ${i + 1}/${count}`).every((name) =>
        names.has(name),
      )
    );
  });
  return complete && tests.every(passed) ? "passed" : "unknown";
}

/** Whether every job really ran and passed, so nothing in the run was itself reused or skipped. */
export function ranInFull(jobs: readonly Job[]): boolean {
  return (
    browserTests(jobs) === "passed" &&
    idleJobs(jobs).length === 0 &&
    jobs.some(({ name }) => name === "ci-ok") &&
    jobs.every(
      ({ name, conclusion }) =>
        conclusion === "success" ||
        (conclusion === "skipped" && ["plan", "bench-comparison"].includes(name)),
    )
  );
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 2 ** 26,
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Makes sure a commit is here. Throws if GitHub no longer has it. */
export function fetchCommit(cwd: string, sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Not a commit");
  try {
    git(cwd, "cat-file", "-e", `${sha}^{commit}`);
  } catch {
    git(cwd, "fetch", "--quiet", "--no-tags", "origin", sha);
  }
}

/**
 * The trees that a run for a pull request can have tested: its head merged into any commit of main
 * from where it branched off up to `main`. Throws if one of those merges has a conflict.
 */
export function testedTrees(cwd: string, head: string, main: string): string[] {
  fetchCommit(cwd, head);
  const base = git(cwd, "merge-base", head, main);
  const later = git(cwd, "rev-list", `${base}..${main}`).split("\n").filter(Boolean);
  if (later.length > PAGE) throw new Error("The pull request is too far behind main");
  // The head contains `base`, so merging it into that commit or an older one changes nothing.
  return [
    git(cwd, "rev-parse", `${head}^{tree}`),
    ...later.map((commit) => git(cwd, "merge-tree", "--write-tree", commit, head)),
  ];
}

/** A hash of the names, modes and contents of the files that the browser tests can depend on. */
export function browserInputs(cwd: string, tree: string): string {
  const files = git(cwd, "ls-tree", "-r", "-z", "--full-tree", tree).split("\0").filter(Boolean);
  const inputs = files.filter((file) => affectsBrowserTests(file.slice(file.indexOf("\t") + 1)));
  if (inputs.length === 0) throw new Error("No files to hash");
  return createHash("sha256").update(inputs.join("\0")).digest("hex");
}

/** A whole list. Throws if the answer might be cut short, since what's missing could matter. */
async function whole<T>({ api }: Context, path: string, key?: string): Promise<T[]> {
  const url = `${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE}`;
  const answer = (await api(url)) as T[] & Record<string, unknown>;
  const items = key ? answer[key] : answer;
  if (!Array.isArray(items) || items.length >= PAGE || (key && answer.total_count !== items.length))
    throw new Error(`The answer from ${path} is incomplete`);
  return items as T[];
}

export const jobsOf = (context: Context, run: Pick<Run, "id" | "run_attempt">) =>
  whole<Job>(context, `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, "jobs");

/** Whether GitHub recorded a finished run of this workflow, from a branch of this repository. */
const isOurs = ({ repo }: Context, run: Run) =>
  run.path === WORKFLOW &&
  run.head_repository?.full_name === repo &&
  run.status === "completed" &&
  Number.isInteger(run.id) &&
  Number.isInteger(run.run_attempt);

/**
 * The only pull request there has ever been from a branch of this repository, if its base has
 * always been main. With another base, or a second pull request, a run could have tested a merge
 * with something else.
 */
async function onlyPull(context: Context, branch: string): Promise<Pull | undefined> {
  const { api, repo } = context;
  const [owner, name] = repo.split("/");
  const head = encodeURIComponent(`${owner}:${branch}`);
  const [pull, ...others] = await whole<Pull>(context, `pulls?state=all&head=${head}`);
  if (!pull || others.length > 0) return;
  if (pull.base.ref !== "main" || pull.head.ref !== branch) return;
  if (pull.base.repo?.full_name !== repo || pull.head.repo?.full_name !== repo) return;
  // `totalCount` ignores the filter. `filteredCount` doesn't.
  const answer = (await api("/graphql", {
    query: `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { pullRequest(number: $number) { timelineItems(first: 1, itemTypes: [
        BASE_REF_CHANGED_EVENT, AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT, BASE_REF_FORCE_PUSHED_EVENT
      ]) { filteredCount } } } }`,
    variables: { owner, name, number: pull.number },
  })) as {
    data?: { repository?: { pullRequest?: { timelineItems?: { filteredCount?: number } } } };
  };
  const changes = answer.data?.repository?.pullRequest?.timelineItems?.filteredCount;
  return changes === 0 ? pull : undefined;
}

/** For a push to main: the merged pull request's last run, if it tested exactly these files. */
async function mergedRun(context: Context): Promise<Reuse | undefined> {
  const { cwd } = context;
  const commit = git(cwd, "rev-parse", "HEAD");
  const pulls = await whole<Pull>(context, `commits/${commit}/pulls`);
  const merged = pulls.filter((pull) => pull.merged_at && pull.merge_commit_sha === commit);
  const [found] = merged;
  if (!found || merged.length > 1) return;
  const pull = await onlyPull(context, found.head.ref);
  if (pull?.number !== found.number || pull.head.sha !== found.head.sha) return;

  const runs = await whole<Run>(
    context,
    `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pull.head.sha}`,
    "workflow_runs",
  );
  const last = runs.sort((a, b) => b.run_number - a.run_number)[0];
  if (!last || !isOurs(context, last) || last.event !== "pull_request") return;
  if (last.conclusion !== "success" || last.head_sha !== pull.head.sha) return;
  if (last.head_branch !== pull.head.ref) return;

  const tree = git(cwd, "rev-parse", "HEAD^{tree}");
  // Not HEAD^1: a rebase merge adds a commit for each of the pull request's.
  git(cwd, "merge-base", "--is-ancestor", context.before, "HEAD^1");
  const tested = testedTrees(cwd, last.head_sha, context.before);
  if (!tested.every((candidate) => candidate === tree)) return;
  return ranInFull(await jobsOf(context, last)) ? { jobs: JOBS, run: last } : undefined;
}

/**
 * For a pull request: the newest earlier run whose browser tests had the same inputs, if they
 * passed. The jobs of a run start at different times and must all get the same answer, so nothing
 * here depends on what reached main, or which runs started, after this run did.
 */
async function browserRun(context: Context): Promise<Reuse | undefined> {
  const { api, cwd, ref, headRef, runNumber } = context;
  // This run tests its head merged into some commit of main. No earlier run can have had a newer one.
  git(cwd, "rev-parse", "--verify", "HEAD^2");
  const main = "HEAD^1";
  const recent = async (query: string) => {
    const path = `actions/workflows/ci.yml/runs?${query}&per_page=20`;
    const { workflow_runs } = (await api(path)) as { workflow_runs: Run[] };
    return workflow_runs.filter((run) => isOurs(context, run) && run.run_number < runNumber);
  };
  const runs = (await recent("branch=main")).filter(
    (run) => run.head_branch === "main" && ["push", "schedule"].includes(run.event),
  );
  const pull = await onlyPull(context, headRef);
  if (pull && ref === `refs/pull/${pull.number}/merge`) {
    const own = await recent(`event=pull_request&branch=${encodeURIComponent(headRef)}`);
    runs.push(...own.filter((run) => run.event === "pull_request" && run.head_branch === headRef));
  }

  const wanted = browserInputs(cwd, "HEAD");
  for (const run of runs.sort((a, b) => b.run_number - a.run_number)) {
    let same: boolean;
    try {
      if (run.event === "pull_request") {
        same = testedTrees(cwd, run.head_sha, main).every(
          (tree) => browserInputs(cwd, tree) === wanted,
        );
      } else {
        git(cwd, "merge-base", "--is-ancestor", run.head_sha, main);
        same = browserInputs(cwd, run.head_sha) === wanted;
      }
    } catch {
      continue; // What it tested can't be proved.
    }
    if (!same) continue;
    const result = browserTests(await jobsOf(context, run));
    if (result === "passed") return { jobs: ["e2e"], run };
    if (result === "failed") return;
  }
}

export async function findReuse(context: Context): Promise<Reuse | undefined> {
  if (context.attempt !== "1") return;
  if (context.event === "push") return mergedRun(context);
  if (context.event === "pull_request") return browserRun(context);
}

/** The run this process is part of, as GitHub Actions describes it. */
export function currentRun(): Context {
  const { env } = process;
  const repo = env.GITHUB_REPOSITORY ?? "";
  return {
    repo,
    cwd: process.cwd(),
    event: env.GITHUB_EVENT_NAME ?? "",
    attempt: env.GITHUB_RUN_ATTEMPT ?? "",
    runNumber: Number(env.GITHUB_RUN_NUMBER),
    before: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8")).before ?? "",
    ref: env.GITHUB_REF ?? "",
    headRef: env.GITHUB_HEAD_REF ?? "",
    async api(path, body) {
      const url = path.startsWith("/") ? path : `/repos/${repo}/${path}`;
      const request = async () => {
        const response = await fetch(`${env.GITHUB_API_URL}${url}`, {
          method: body ? "POST" : "GET",
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${env.GITHUB_TOKEN}`,
            "x-github-api-version": "2022-11-28",
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`${response.status} from ${path}`);
        return response.json();
      };
      // Once more after a moment, so that one dropped request doesn't fail ci-ok.
      return request().catch(() => setTimeout(3000).then(request));
    },
  };
}

export const linkTo = ({ repo }: Context, { id, run_attempt }: Run) =>
  `https://github.com/${repo}/actions/runs/${id}/attempts/${run_attempt}`;

if (import.meta.main) {
  try {
    const context = currentRun();
    const reuse = await findReuse(context);
    if (reuse) {
      appendFileSync(process.env.GITHUB_OUTPUT ?? "", `reused=${reuse.jobs.join(" ")}\n`);
      process.stdout.write(`Reusing ${reuse.jobs.join(", ")} from ${linkTo(context, reuse.run)}\n`);
    } else {
      process.stdout.write("No earlier result to reuse.\n");
    }
  } catch (error) {
    process.stdout.write(
      `::warning::Couldn't look for earlier results, so none are reused. ${error}\n`,
    );
  }
}
