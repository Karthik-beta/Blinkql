import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  affectsBrowserTests,
  browserTests,
  type Context,
  findReuse,
  idleJobs,
  type Job,
  type Pull,
  type Run,
  ranInFull,
} from "./reuse-results.ts";

const REPO = "owner/name";
const JOBS = ["checks", "e2e", "size", "lighthouse", "bench-smoke"];

const WORK: Record<string, string> = {
  checks: "Build",
  e2e: "Run Playwright",
  size: "Check bundle budgets",
  lighthouse: "Run Lighthouse CI",
  "bench-smoke": "Run benchmark smoke test",
};
/** A job as the API lists it, with the step that does its work. */
const job = (name: string, conclusion: string | null = "success", work = conclusion): Job => ({
  name,
  conclusion,
  steps: [
    { name: "Set up job", conclusion: "success" },
    { name: WORK[name.split(" ")[0] ?? ""] ?? "Other", conclusion: work },
  ],
});
const shards = (count = 2, conclusion?: string) =>
  ["chromium", "firefox", "webkit"].flatMap((browser) =>
    Array.from({ length: count }, (_, i) => job(`e2e (${browser}) ${i + 1}/${count}`, conclusion)),
  );
const others = ["checks", "size", "lighthouse", "bench-smoke", "ci-ok"].map((name) => job(name));
const neverRan = [job("plan", "skipped"), job("bench-comparison", "skipped")];
const fullRun = [...others, ...shards(), ...neverRan];
/** Every shard passes without running Playwright, as in a run that reused or didn't need them. */
const idleShards = shards().map(({ name }) => job(name, "success", "skipped"));
const reusedRun = [...others, ...idleShards, ...neverRan];

describe("affectsBrowserTests", () => {
  it.each([
    "src/main.tsx",
    "app/index.html",
    "public/llms.txt",
    "index.html",
    "docs/templates/index.html",
    "e2e/keyboard.spec.ts",
    "e2e/landing.tests.ts",
    "e2e/new.test.ts",
    "bench/datasets/generate.ts",
    "vite.config.ts",
    "playwright.config.ts",
    "package.json",
    "pnpm-lock.yaml",
    ".nvmrc",
    ".github/workflows/ci.yml",
    ".github/workflows/nightly-issue.yml",
    ".github/workflows/gate.yml",
    "scripts/reuse-results.ts",
    "something/unknown",
  ])("%s does", (path) => expect(affectsBrowserTests(path)).toBe(true));

  it.each([
    "README.md",
    "src/lib/cn.test.ts",
    "src/app/App.test.tsx",
    "scripts/ci-ok.test.ts",
    ".github/bot/config.js",
  ])("%s doesn't", (path) => expect(affectsBrowserTests(path)).toBe(false));
});

describe("browserTests", () => {
  it.each([1, 2, 3, 4])("passes when all %i shards of each browser passed", (count) => {
    expect(browserTests([...others, ...shards(count)])).toBe("passed");
  });

  it.each([
    ["a shard is missing", shards().slice(1)],
    ["a browser is missing", shards().filter(({ name }) => !name.includes("webkit"))],
    ["a shard was cancelled", [...shards().slice(1), job("e2e (chromium) 1/2", "cancelled")]],
    ["a shard hasn't finished", [...shards().slice(1), job("e2e (chromium) 1/2", null)]],
    ["the tests were reused or not needed", reusedRun],
    ["one shard didn't run its tests", [...shards().slice(1), ...idleShards.slice(0, 1)]],
    ["the job was skipped", [...others, job("e2e", "skipped")]],
    ["the steps are missing", shards().map(({ name, conclusion }) => ({ name, conclusion }))],
    ["there are no jobs", []],
  ])("is unknown when %s", (_, jobs) => expect(browserTests(jobs)).toBe("unknown"));

  it.each(["failure", "timed_out"])("fails when a shard ends as %s", (conclusion) => {
    const jobs = [...shards().slice(1), job("e2e (chromium) 1/2", conclusion)];
    expect(browserTests(jobs)).toBe("failed");
  });
});

describe("ranInFull", () => {
  it("accepts a run where only plan and bench-comparison were skipped", () => {
    expect(ranInFull(fullRun)).toBe(true);
  });

  it.each([
    ["reused its browser tests", reusedRun],
    [
      "passed a job that did nothing",
      fullRun.map((j) => (j.name === "size" ? job("size", "success", "skipped") : j)),
    ],
    ["skipped another job", fullRun.map((j) => (j.name === "size" ? job("size", "skipped") : j))],
    ["has no ci-ok", fullRun.filter(({ name }) => name !== "ci-ok")],
  ])("rejects a run that %s", (_, jobs) => expect(ranInFull(jobs)).toBe(false));
});

describe("idleJobs", () => {
  it("lists the jobs that passed without doing their work, or aren't there", () => {
    expect(idleJobs(fullRun)).toEqual([]);
    expect(idleJobs(reusedRun)).toEqual(["e2e"]);
    expect(idleJobs([...shards(), ...idleShards])).toEqual(JOBS);
    expect(idleJobs(fullRun.slice(1))).toEqual(["checks"]);
  });

  it("goes by steps that the workflow has", () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    for (const [id, step] of Object.entries(WORK)) {
      const start = workflow.indexOf(`\n  ${id}:\n`);
      const end = workflow.slice(start + 1).search(/\n {2}[\w-]+:\n/);
      expect(workflow.slice(start, start + 1 + end)).toContain(`- name: ${step}\n`);
    }
  });
});

describe("findReuse", () => {
  let cwd: string;
  /** A repository with one commit on main and feature, which each test copies. */
  let template: string;
  let base: string;
  let time = 1_700_000_000;
  /** Where main was before the push. */
  let before: string;
  let runs: Run[];
  let jobs: Record<number, unknown>;
  let pulls: Pull[];
  let baseChanges: number;
  /** Answers that replace the usual ones, by the start of the path. */
  let answers: Record<string, unknown>;

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  /**
   * Commits to a branch and returns the commit. One process does it all, without the files on disk:
   * starting one for each step takes seconds on Windows.
   */
  const commit = (files: Record<string, string>, branches = ["feature"], from = branches[0]) => {
    const lines = [
      ...[`commit refs/heads/${branches[0]}`, "mark :1"],
      ...[`committer t <t@example.com> ${time++} +0000`, "data 0"],
      ...(from ? [`from refs/heads/${from}^0`] : []),
      ...Object.entries(files).flatMap(([path, text]) => [
        ...[`M 100644 inline ${path}`, `data ${text.length}`, text],
      ]),
      ...branches.slice(1).flatMap((name) => [`reset refs/heads/${name}`, "from :1"]),
      ...(branches.includes("main") ? ["reset refs/remotes/origin/main", "from :1"] : []),
      ...["get-mark :1", ""],
    ];
    return execFileSync("git", ["fast-import", "--quiet"], {
      cwd,
      encoding: "utf8",
      input: lines.join("\n"),
    }).trim();
  };
  /** Moves origin/main on, as a merge of someone else's pull request does. */
  const commitToMain = (files: Record<string, string>) => commit(files, ["main"]);
  /** Updates the pull request's branch from main. */
  const updateBranch = (...options: string[]) => {
    git("checkout", "-qf", "feature");
    git("merge", "-q", ...options, "-m", "update", "main");
  };
  /** Checks out what GitHub does for a pull request: its head merged into main. */
  const checkOutMerge = () => {
    git("checkout", "-qf", "--detach", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "feature");
  };
  /** Squash-merges the pull request, and checks out main as a push does. */
  const squash = () => {
    const head = git("rev-parse", "feature");
    git("checkout", "-qf", "main");
    before = git("rev-parse", "HEAD");
    git("merge", "-q", "--squash", "feature");
    git("commit", "-qm", "squashed");
    pulls = [pull(head, { merged_at: "2026-12-28", merge_commit_sha: git("rev-parse", "HEAD") })];
    return head;
  };

  const addRun = (head_sha: string, change: Partial<Run> = {}, result: unknown = fullRun) => {
    const id = runs.length + 1;
    jobs[id] = result;
    runs.push({
      id,
      run_number: id,
      run_attempt: 1,
      path: ".github/workflows/ci.yml",
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      head_branch: change.event && change.event !== "pull_request" ? "main" : "feature",
      head_sha,
      head_repository: { full_name: REPO },
      ...change,
    });
    return id;
  };
  const pull = (sha: string, change: Partial<Pull> = {}): Pull => ({
    number: 7,
    merged_at: null,
    merge_commit_sha: null,
    base: { ref: "main", sha: "", repo: { full_name: REPO } },
    head: { ref: "feature", sha, repo: { full_name: REPO } },
    ...change,
  });

  const api: Context["api"] = async (path) => {
    const replaced = Object.keys(answers).find((start) => path.startsWith(start));
    if (replaced) {
      if (answers[replaced] instanceof Error) throw answers[replaced];
      return answers[replaced];
    }
    const { pathname, searchParams } = new URL(path, "https://api.test/");
    if (pathname === "/graphql") {
      const timelineItems = { filteredCount: baseChanges };
      return { data: { repository: { pullRequest: { timelineItems } } } };
    }
    if (pathname === "/pulls" || pathname.startsWith("/commits/")) return pulls;
    const id = /^\/actions\/runs\/(\d+)\/attempts\/\d+\/jobs$/.exec(pathname)?.[1];
    if (id) {
      const list = jobs[Number(id)] as Job[];
      return { total_count: list.length, jobs: list };
    }
    // As GitHub does, except that a run which the filters should have left out is up to the script.
    const sha = searchParams.get("head_sha");
    const branch = searchParams.get("branch");
    const workflow_runs = runs.filter(
      (run) => (!sha || run.head_sha === sha) && (!branch || run.head_branch === branch),
    );
    return { total_count: workflow_runs.length, workflow_runs };
  };
  const find = async (event: string, change: Partial<Context> = {}) => {
    const reuse = await findReuse({
      api,
      cwd,
      repo: REPO,
      event,
      attempt: "1",
      runNumber: 100,
      ref: "refs/pull/7/merge",
      headRef: "feature",
      before,
      ...change,
    });
    return reuse && { jobs: reuse.jobs, run: reuse.run.id };
  };

  const folders: string[] = [];
  /** The repositories that several tests only read, each built once. */
  const scenes = new Map<string, { cwd: string; pulls: Pull[]; head: string }>();
  const scene = (name: string, build: () => string) => {
    const scene = scenes.get(name) ?? { head: build(), cwd, pulls };
    scenes.set(name, scene);
    ({ cwd, pulls } = scene);
    return scene.head;
  };
  /** A pull request whose head was tested, and then got a change the tests don't use. */
  const unrelatedChange = () =>
    scene("unrelated", () => {
      start();
      const head = commit({ "src/a.ts": "2" });
      commit({ "src/a.test.ts": "2", "README.md": "2" });
      checkOutMerge();
      return head;
    });
  /** Main, just after a pull request was merged. */
  const merged = () =>
    scene("merged", () => {
      start();
      commit({ "src/a.ts": "2" });
      return squash();
    });

  beforeAll(() => {
    template = mkdtempSync(join(tmpdir(), "reuse-results-"));
    folders.push(template);
    cwd = template;
    git("init", "-q", "-b", "main");
    const files = { "src/a.ts": "1", "src/a.test.ts": "1", "README.md": "1" };
    base = commit(files, ["main", "feature"], "");
  });
  beforeEach(() => {
    runs = [];
    jobs = {};
    baseChanges = 0;
    answers = {};
  });
  const start = () => {
    cwd = mkdtempSync(join(tmpdir(), "reuse-results-"));
    folders.push(cwd);
    cpSync(template, cwd, { recursive: true });
    pulls = [pull("")];
  };
  afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  describe("for a pull request", () => {
    it("reuses the browser tests after an unrelated change", async () => {
      const run = addRun(unrelatedChange());
      expect(await find("pull_request")).toEqual({ jobs: ["e2e"], run });
    });

    it("reuses nothing after a change to an input", async () => {
      start();
      addRun(commit({ "src/a.ts": "2" }));
      commit({ "src/a.ts": "3" });
      checkOutMerge();
      expect(await find("pull_request")).toBeUndefined();
    });

    it("reuses them after an update from main that changed nothing they use", async () => {
      start();
      const run = addRun(commit({ "src/a.ts": "2" }));
      commitToMain({ "README.md": "2" });
      updateBranch();
      checkOutMerge();
      expect(await find("pull_request")).toEqual({ jobs: ["e2e"], run });
    });

    it("reuses nothing if the run may have tested a merge with other inputs", async () => {
      start();
      // main changes an input, then changes it back. The run may have been in between.
      addRun(commit({ "src/b.ts": "1" }));
      commitToMain({ "src/a.ts": "2" });
      commitToMain({ "src/a.ts": "1" });
      checkOutMerge();
      expect(await find("pull_request")).toBeUndefined();
    });

    it("gives every job of a run the same answer, whatever happens meanwhile", async () => {
      start();
      const run = addRun(commit({ "src/a.ts": "2" }));
      commit({ "README.md": "2" });
      checkOutMerge();
      commitToMain({ "src/b.ts": "someone else's" });
      runs.push({ ...(runs[0] as Run), id: 101, run_number: 101 });
      jobs[101] = fullRun.map(({ name }) => job(name, "failure"));
      expect(await find("pull_request")).toEqual({ jobs: ["e2e"], run });
    });

    it("reuses nothing if what was checked out isn't a merge", async () => {
      start();
      addRun(commit({ "src/a.ts": "2" }));
      git("checkout", "-qf", "feature");
      expect(await find("pull_request").catch(() => undefined)).toBeUndefined();
    });

    it("reuses nothing if the earlier head conflicts with main", async () => {
      start();
      addRun(commit({ "README.md": "mine" }));
      commitToMain({ "README.md": "theirs" });
      updateBranch("-s", "ours");
      checkOutMerge();
      expect(await find("pull_request")).toBeUndefined();
    });

    it("accepts nothing from an edited workflow once the edit is undone", async () => {
      start();
      const workflow = ".github/workflows/ci.yml";
      commitToMain({ [workflow]: "real" });
      updateBranch();
      addRun(commit({ [workflow]: "always passes" }));
      commit({ [workflow]: "real" });
      checkOutMerge();
      expect(await find("pull_request")).toBeUndefined();
    });

    it.each(["push", "schedule"])("reuses a %s run on main with the same inputs", async (event) => {
      start();
      const run = addRun(base, { event });
      commit({ "src/a.test.ts": "2" });
      checkOutMerge();
      expect(await find("pull_request")).toEqual({ jobs: ["e2e"], run });
    });

    it("reuses a run whose other jobs failed", async () => {
      const failed = fullRun.map((j) => (j.name === "checks" ? job("checks", "failure") : j));
      const run = addRun(unrelatedChange(), { conclusion: "failure" }, failed);
      expect(await find("pull_request")).toEqual({ jobs: ["e2e"], run });
    });

    it("looks past a run that reused its own result, to the one that did the work", async () => {
      start();
      const run = addRun(commit({ "src/a.ts": "2" }));
      addRun(commit({ "README.md": "2" }), {}, reusedRun);
      commit({ "README.md": "3" });
      checkOutMerge();
      expect(await find("pull_request")).toEqual({ jobs: ["e2e"], run });
    });

    it("reuses nothing if the newest run with the same inputs failed", async () => {
      start();
      const head = commit({ "src/a.ts": "2" });
      addRun(head);
      addRun(head, { conclusion: "failure" }, [...others, ...shards(2, "failure")]);
      commit({ "README.md": "2" });
      checkOutMerge();
      expect(await find("pull_request")).toBeUndefined();
    });

    it.each<[string, Partial<Run>]>([
      ["a fork", { head_repository: { full_name: "someone/name" } }],
      ["a deleted fork", { head_repository: null }],
      ["another branch", { head_branch: "other" }],
      ["another workflow", { path: ".github/workflows/other.yml" }],
      ["a manual run", { event: "workflow_dispatch" }],
      ["an unfinished run", { status: "in_progress", conclusion: null }],
    ])("ignores %s", async (_, change) => {
      addRun(unrelatedChange(), change);
      expect(await find("pull_request")).toBeUndefined();
    });

    it("ignores another pull request's run, even from a fork's branch of the same name", async () => {
      addRun(unrelatedChange());
      expect(await find("pull_request", { ref: "refs/pull/8/merge" })).toBeUndefined();
    });

    it("ignores a run on a commit that isn't on main", async () => {
      addRun(unrelatedChange(), { event: "push" });
      expect(await find("pull_request")).toBeUndefined();
    });

    it("ignores its own runs if the base wasn't always main", async () => {
      addRun(unrelatedChange());
      baseChanges = 1;
      expect(await find("pull_request")).toBeUndefined();
    });
  });

  describe("for a push to main", () => {
    it("reuses every job if the pull request's run tested the same files", async () => {
      const run = addRun(merged());
      expect(await find("push")).toEqual({ jobs: JOBS, run });
    });

    it("reuses every job after a rebase merge of commits that change the same lines", async () => {
      start();
      commit({ "src/a.ts": "2" });
      const run = addRun(commit({ "src/a.ts": "3" }));
      const commits = git("rev-list", "--reverse", "main..feature").split("\n");
      git("checkout", "-qf", "main");
      before = git("rev-parse", "HEAD");
      git("cherry-pick", "--no-ff", ...commits);
      const merge_commit_sha = git("rev-parse", "HEAD");
      pulls = [pull(commits[1] as string, { merged_at: "2026-12-28", merge_commit_sha })];
      expect(await find("push")).toEqual({ jobs: JOBS, run });
    });

    it("reuses nothing if the pull request was behind main", async () => {
      start();
      addRun(commit({ "src/a.ts": "2" }));
      commitToMain({ "README.md": "2" });
      squash();
      expect(await find("push")).toBeUndefined();
    });

    it("reuses nothing if the squashed commit has other files", async () => {
      start();
      addRun(commit({ "src/a.ts": "2" }));
      squash();
      writeFileSync(join(cwd, "README.md"), "2");
      git("commit", "-qa", "--amend", "--no-edit");
      pulls = pulls.map((p) => ({ ...p, merge_commit_sha: git("rev-parse", "HEAD") }));
      expect(await find("push")).toBeUndefined();
    });

    it("accepts a re-run that passed after a failed attempt", async () => {
      const run = addRun(merged(), { run_attempt: 2 });
      answers[`actions/runs/${run}/attempts/1/`] = new Error("The first attempt was read");
      expect(await find("push")).toEqual({ jobs: JOBS, run });
    });

    it.each<[string, Partial<Run>, Job[]?]>([
      ["failed", { conclusion: "failure" }],
      ["was cancelled", { conclusion: "cancelled" }],
      ["is being re-run", { status: "in_progress", conclusion: null }],
      ["reused its browser tests", {}, reusedRun],
      ["came from a fork", { head_repository: { full_name: "someone/name" } }],
      ["came from another workflow", { path: ".github/workflows/other.yml" }],
      ["came from another event", { event: "workflow_dispatch", head_branch: "feature" }],
      ["came from another branch at the same commit", { head_branch: "other" }],
    ])("reuses nothing if the last run %s", async (_, change, result) => {
      const head = merged();
      addRun(head); // An older run that passed doesn't count.
      addRun(head, change, result);
      expect(await find("push")).toBeUndefined();
    });

    it.each<[string, (pull: Pull) => Pull[]]>([
      ["there's no pull request", () => []],
      ["the pull request isn't merged", (p) => [{ ...p, merged_at: null }]],
      ["it was merged as another commit", (p) => [{ ...p, merge_commit_sha: p.head.sha }]],
      ["its branch had another pull request", (p) => [p, { ...p, number: 8, merged_at: null }]],
      ["it's from a fork", (p) => [{ ...p, head: { ...p.head, repo: { full_name: "x/name" } } }]],
      ["its base is another branch", (p) => [{ ...p, base: { ...p.base, ref: "next" } }]],
    ])("reuses nothing if %s", async (_, change) => {
      addRun(merged());
      pulls = pulls.flatMap(change);
      expect(await find("push")).toBeUndefined();
    });

    it("reuses nothing if the base changed, or that can't be read", async () => {
      addRun(merged());
      baseChanges = 1;
      expect(await find("push")).toBeUndefined();
      answers["/graphql"] = { errors: [{ message: "Something went wrong" }] };
      expect(await find("push")).toBeUndefined();
    });

    it.each<[string, string, unknown]>([
      ["the API fails", "commits/", new Error("502")],
      ["the jobs can't be read", "actions/runs/", new Error("403")],
      ["the jobs are cut short", "actions/runs/", { total_count: 30, jobs: fullRun }],
      ["the jobs have the wrong shape", "actions/runs/", { total_count: 1, jobs: "success" }],
      ["the runs have no total", "actions/workflows/", { workflow_runs: [] }],
      ["a list fills the page", "pulls", Array.from({ length: 100 }, () => ({}))],
      ["the answer is empty", "pulls", null],
    ])("throws, so nothing is reused, if %s", async (_, path, answer) => {
      addRun(merged());
      answers[path] = answer;
      await expect(find("push")).rejects.toThrow();
    });
  });

  it.each(["schedule", "workflow_dispatch"])("never reuses anything for %s", async (event) => {
    addRun(merged());
    expect(await find(event)).toBeUndefined();
  });

  it("never reuses anything when all jobs are re-run", async () => {
    addRun(merged());
    expect(await find("push", { attempt: "2" })).toBeUndefined();
  });
});
