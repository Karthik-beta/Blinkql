// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BatchTools, type Item, landBatch, message, repoIn } from "./batch.ts";
import type { Gh } from "./gh.ts";
import type { CheckRun } from "./land.ts";

const ME = "Karthik-beta";
const REPO = "Karthik-beta/Blinkql";
/** A made-up commit for a name. */
const sha = (name: string) => Buffer.from(name).toString("hex").padEnd(40, "0").slice(0, 40);

interface Fake {
  title: string;
  author: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  head: string;
  ref: string;
  body: string;
  files: string[];
  changes: number;
  threads: boolean[];
  issues: number[];
  merged: string | null;
}

const check = (name: string, conclusion: string | null, id: number): CheckRun => ({
  ...{ id, name, conclusion, status: conclusion ? "completed" : "in_progress" },
  app: { id: 15368 },
});

/**
 * A GitHub and a repository that remember what was done to them, so a second run sees the first
 * one's work. `bad` says whether a batch of these pull requests fails.
 */
function fake(
  pulls: Record<number, Partial<Fake>>,
  {
    bad = (_numbers: number[]): boolean => false,
    blame = null as string | null,
    methods = ["squash", "rebase"],
    onChecks = (_number: number) => {},
    crash = (_args: readonly string[]): boolean => false,
  } = {},
) {
  const state = new Map<number, Fake>(
    Object.entries(pulls).map(([number, pull]) => [
      Number(number),
      {
        ...{ title: `fix: thing ${number}`, author: ME, state: "OPEN", head: sha(`pr${number}`) },
        ...{ ref: `fix/${number}`, body: "", files: [`src/${number}.ts`], changes: 10 },
        ...{ threads: [true], issues: [], merged: null, ...pull },
      },
    ]),
  );
  const world = { main: sha("main"), runs: 0, stopped: false };
  const calls: string[][] = [];
  const log: string[] = [];
  /** Which pull requests each built commit holds. */
  const built = new Map<string, number[]>();
  const branches = new Map<string, string>();
  const find = (number: number) => {
    const pull = state.get(number);
    if (!pull) throw new Error(`No #${number}`);
    return pull;
  };
  const rest = (number: number) => {
    const pull = find(number);
    return {
      ...{ number, body: pull.body, user: { login: pull.author } },
      state: pull.state === "OPEN" ? "open" : "closed",
      ...{ merged_at: pull.merged && "2026-12-28", merge_commit_sha: pull.merged },
      head: { ref: pull.ref, sha: pull.head, repo: { full_name: REPO } },
    };
  };
  const failing = (head: string) => built.has(head) && bad(built.get(head) ?? []);

  function read(path: string, input?: string): unknown {
    if (path === "rules/branches/main") {
      return [{ type: "deletion" }, { parameters: { allowed_merge_methods: methods } }];
    }
    const files = /^pulls\/(\d+)\/files/.exec(path)?.[1];
    if (files) {
      const { files: names, changes } = find(Number(files));
      return names.map((filename) => ({ filename, changes: changes / names.length }));
    }
    const one = /^pulls\/(\d+)$/.exec(path)?.[1];
    if (one) return rest(Number(one));
    const all = [...state.keys()].map(rest);
    if (path.startsWith("pulls?state=closed")) return all.filter((p) => p.state === "closed");
    const branch = /^pulls\?state=all&head=Karthik-beta:([^&]+)/.exec(path)?.[1];
    if (branch) return all.filter(({ head }) => head.ref === branch);
    if (path === "pulls") {
      const { title, head, body } = JSON.parse(input ?? "");
      const number = Math.max(100, ...state.keys()) + 1;
      state.set(number, {
        ...{ title, body, ref: head, head: branches.get(head) ?? "", author: ME, state: "OPEN" },
        ...{ files: [], changes: 0, threads: [], issues: [], merged: null },
      });
      return rest(number);
    }
    // What `explain` reads about a failed batch.
    if (path.startsWith("actions/runs?")) {
      const run = { id: 7, name: "CI", path: ".github/workflows/ci.yml", run_attempt: 1 };
      return { workflow_runs: [{ ...run, conclusion: "failure", html_url: "https://run" }] };
    }
    if (path.startsWith("actions/runs/7/")) {
      const step = blame === "runner" ? "Install dependencies" : "Typecheck";
      const steps = [{ name: step, conclusion: "failure" }];
      return { jobs: [{ id: 9, name: "checks", conclusion: "failure", steps }] };
    }
    if (path.startsWith("check-runs/9/")) {
      const error = { annotation_level: "failure", title: null, message: "TS2322: No" };
      if (!blame || blame === "runner") return [];
      return blame.split(" ").map((path) => ({ ...error, path, start_line: 3 }));
    }
    throw new Error(`Unexpected: ${path}`);
  }

  const gh: Gh = async (args, input) => {
    if (world.stopped || crash(args)) {
      world.stopped = true;
      throw new Error("stopped");
    }
    calls.push([...args]);
    const [group, command = "", third = ""] = args;
    if (command === "user") return ME;
    if (command === `repos/${REPO}`) return "true\n";
    if (command.includes("/compare/main...")) return "0\n";
    if (command === "graphql") {
      const { threads, issues } = find(JSON.parse(input ?? "").variables.number ?? 0);
      const reviewThreads = {
        totalCount: threads.length,
        nodes: threads.map((isResolved) => ({ isResolved })),
      };
      const repository = { nameWithOwner: REPO };
      const nodes = issues.map((number) => ({ number, repository }));
      const pullRequest = { reviewThreads, closingIssuesReferences: { nodes } };
      return JSON.stringify({ data: { repository: { pullRequest } } });
    }
    const commit = /\/commits\/(\w+)\/check-runs/.exec(command)?.[1];
    if (commit) {
      const number = [...state].find(([, pull]) => pull.head === commit)?.[0] ?? 0;
      if (built.has(commit)) onChecks(number);
      const ok = check("ci-ok", failing(commit) ? "failure" : "success", 1);
      return JSON.stringify({ check_runs: [ok, check("commitlint", "success", 2)] });
    }
    if (group === "api") {
      if (command.endsWith("/logs")) return "";
      return JSON.stringify(read(command.replace(`repos/${REPO}/`, ""), input));
    }
    const pull = find(Number(third));
    if (command === "view") {
      return JSON.stringify({
        ...{ title: pull.title, state: pull.state, isDraft: false, baseRefName: "main" },
        ...{ headRefOid: pull.head, mergeable: "MERGEABLE", author: { login: pull.author } },
      });
    }
    if (command === "edit") pull.body = input ?? "";
    else if (command === "close") pull.state = "CLOSED";
    else if (command === "merge") {
      if (args[args.indexOf("--match-head-commit") + 1] !== pull.head) throw new Error("moved");
      pull.state = "MERGED";
      pull.merged = world.main = sha(`on-main-${pull.head.slice(0, 20)}`);
    } else throw new Error(`Unexpected: gh ${args.join(" ")}`);
    return "";
  };

  const tools: BatchTools = {
    ...{ gh, wait: async () => {}, log: (line: string) => log.push(line) },
    repo: {
      main: () => world.main,
      build(base, items) {
        const head = createHash("sha1")
          .update(JSON.stringify([base, items]))
          .digest("hex");
        built.set(
          head,
          items.map(({ number }) => number),
        );
        return head;
      },
      push(branch, head) {
        if (branches.get(branch) !== head) world.runs++;
        branches.set(branch, head);
        for (const pull of state.values()) {
          if (pull.ref === branch && pull.state === "OPEN") pull.head = head;
        }
      },
      landed: () => true,
    },
  };
  return {
    ...{ tools, world, log, calls, find },
    states: () => Object.fromEntries([...state].map(([number, pull]) => [number, pull.state])),
    merges: () => calls.filter(([, command]) => command === "merge").map((args) => args.slice(2)),
    comments: () =>
      calls.filter(([, command]) => command === "close").map((args) => [args[2], args.at(-1)]),
  };
}

describe("a batch", () => {
  it("lands two clean pull requests with one run, by rebase, and closes them", async () => {
    const { tools, world, states, merges, comments, find } = fake({ 1: { issues: [12] }, 2: {} });
    expect(await landBatch(tools, [1, 2])).toEqual([]);
    expect(world.runs).toBe(1);
    expect(merges()).toEqual([
      ["101", "--repo", REPO, "--match-head-commit", find(101).head, "--rebase"],
    ]);
    expect(states()).toEqual({ 1: "CLOSED", 2: "CLOSED", 101: "MERGED" });
    expect(comments()).toEqual([
      ["1", "Landed in #101."],
      ["2", "Landed in #101."],
    ]);
    expect(find(101).title).toBe("chore: land #1, #2 together");
    expect(find(101).body).toContain(`- #1 fix: thing 1, closes #12, at \`${sha("pr1")}\``);
  });

  it("only shows the plan in a dry run", async () => {
    const { tools, calls, world, log } = fake({ 1: {}, 2: {}, 3: { author: "someone" } });
    expect(await landBatch(tools, [1, 2, 3], true)).toHaveLength(1);
    expect(world.runs).toBe(0);
    expect(calls.filter(([group]) => group === "pr").every(([, name]) => name === "view")).toBe(
      true,
    );
    expect(log.at(-1)).toContain("1 run, not 2");
  });

  it.each<[string, Partial<Fake>, string]>([
    ["an outside pull request", { author: "someone" }, "someone wrote it"],
    ["overlapping files", { files: ["src/1.ts", "src/x.ts"] }, "a file that #1 changes too"],
    ["a workflow", { files: [".github/workflows/ci.yml"] }, "workflows"],
    ["a lockfile", { files: ["pnpm-lock.yaml"] }, "dependencies"],
    ["a release file", { files: [".release-please-manifest.json"] }, "release files"],
    ["the site's headers", { files: ["vercel.json"] }, "security settings"],
    ["the share link format", { files: ["src/features/share/share-link.ts"] }, "public format"],
    ["a breaking change", { title: "feat(share)!: new links" }, "breaking"],
    ["a long change", { changes: 301 }, "301 lines"],
    ["an open review thread", { threads: [true, false] }, "unresolved"],
    ["a closed pull request", { state: "CLOSED" }, "it's closed"],
  ])("leaves out %s, and says why", async (_, pull, why) => {
    const { tools, find } = fake({ 1: {}, 2: {}, 3: pull });
    const out = await landBatch(tools, [1, 2, 3]);
    expect(out).toEqual([{ number: 3, why: expect.stringContaining(why) }]);
    expect(find(3).state).toBe(pull.state ?? "OPEN");
    expect(find(101).body).not.toContain("#3");
  });

  it("leaves out one whose checks are red", async () => {
    const { tools, find } = fake({ 1: {}, 2: {}, 3: {} });
    const { gh } = tools;
    tools.gh = async (args, input) =>
      args[1]?.includes(`/commits/${find(3).head}/`)
        ? JSON.stringify({ check_runs: [check("ci-ok", "failure", 1)] })
        : gh(args, input);
    const [out] = await landBatch(tools, [1, 2, 3]);
    expect(out).toEqual({ number: 3, why: "its checks aren't green: ci-ok" });
  });

  it("drops the one at fault, and lands the rest", async () => {
    const has2 = (numbers: number[]) => numbers.includes(2);
    const { tools, world, states } = fake(
      { 1: {}, 2: {}, 3: {} },
      { bad: has2, blame: "src/2.ts" },
    );
    expect(await landBatch(tools, [1, 2, 3])).toEqual([
      { number: 2, why: expect.stringContaining("files that it changes") },
    ]);
    expect(states()).toEqual({ 1: "CLOSED", 2: "OPEN", 3: "CLOSED", 101: "CLOSED", 102: "MERGED" });
    expect(world.runs).toBe(2);
  });

  it("halves a batch that fails for no clear reason, then lands one by one", async () => {
    const { tools, merges, states } = fake(
      { 1: {}, 2: {}, 3: {}, 4: {} },
      { bad: (numbers) => numbers.includes(1), blame: "src/shared.ts" },
    );
    expect(await landBatch(tools, [1, 2, 3, 4])).toEqual([]);
    // 1-4 fail, then 1-2 fail. After two failures nothing is batched any more.
    expect(merges().map(([number]) => number)).toEqual(["1", "2", "3", "4"]);
    expect(states()).toMatchObject({ 101: "CLOSED", 102: "CLOSED" });
    expect(merges().every((args) => args.includes("--squash"))).toBe(true);
  });

  it("blames nobody when every change has a failure", async () => {
    const both = { bad: () => true, blame: "src/1.ts src/2.ts" };
    const { tools, states } = fake({ 1: {}, 2: {} }, both);
    expect(await landBatch(tools, [1, 2])).toEqual([]);
    expect(states()).toEqual({ 1: "MERGED", 2: "MERGED", 101: "CLOSED" });
  });

  it("doesn't test a batch again that failed before the run was stopped", async () => {
    let opened = 0;
    const here = fake(
      { 1: {}, 2: {}, 3: {} },
      {
        ...{ bad: (numbers) => numbers.includes(2), blame: "src/2.ts" },
        crash: (args) => (args[1]?.endsWith("/pulls") ?? false) && ++opened === 2,
      },
    );
    await expect(landBatch(here.tools, [1, 2, 3])).rejects.toThrow("stopped");
    here.world.stopped = false;
    expect(await landBatch(here.tools, [1, 2, 3])).toHaveLength(1);
    expect(here.states()).toMatchObject({ 2: "OPEN", 101: "CLOSED", 102: "MERGED" });
    expect(here.states()).not.toHaveProperty("103");
    expect(here.world.runs).toBe(2);
  });

  it("keeps the batch when the runner failed, since no change did", async () => {
    const { tools, states } = fake({ 1: {}, 2: {} }, { bad: () => true, blame: "runner" });
    await expect(landBatch(tools, [1, 2])).rejects.toThrow("Re-run its failed jobs");
    expect(states()).toEqual({ 1: "OPEN", 2: "OPEN", 101: "OPEN" });
  });

  it("builds and tests once more when main moves, but only once", async () => {
    let times = 0;
    const moving = (most: number) => {
      times = 0;
      const here = fake(
        { 1: {}, 2: {} },
        {
          onChecks: () => {
            if (times++ < most) here.world.main = sha(`${times}moved`);
          },
        },
      );
      return here;
    };
    const once = moving(1);
    expect(await landBatch(once.tools, [1, 2])).toEqual([]);
    expect(once.world.runs).toBe(2);
    expect(once.merges()).toHaveLength(1);
    expect(once.merges()[0]).toContain(once.find(101).head);

    const twice = moving(2);
    await expect(landBatch(twice.tools, [1, 2])).rejects.toThrow("main moved again");
    expect(twice.merges()).toEqual([]);
  });

  it("merges nothing if a pull request changes while the batch is tested", async () => {
    const here = fake(
      { 1: {}, 2: {} },
      { onChecks: () => Object.assign(here.find(2), { head: sha("newer") }) },
    );
    await expect(landBatch(here.tools, [1, 2])).rejects.toThrow("#2 changed while #101 was tested");
    expect(here.merges()).toEqual([]);
  });

  it.each([
    ["opening the batch", (args: readonly string[]) => args[1]?.endsWith("/pulls") ?? false],
    ["the merge", (args: readonly string[]) => args[1] === "merge"],
    ["closing the first one", (args: readonly string[]) => args[1] === "close"],
    ["closing the second one", (args: readonly string[]) => args[1] === "close" && args[2] === "2"],
  ])("carries on after being stopped at %s, without a second run", async (_, crash) => {
    let armed = true;
    const here = fake({ 1: {}, 2: {} }, { crash: (args) => armed && crash(args) });
    await expect(landBatch(here.tools, [1, 2])).rejects.toThrow("stopped");
    armed = false;
    here.world.stopped = false;
    expect(await landBatch(here.tools, [1, 2])).toEqual([]);
    expect(here.states()).toEqual({ 1: "CLOSED", 2: "CLOSED", 101: "MERGED" });
    expect(here.world.runs).toBe(1);
    expect(here.merges()).toHaveLength(1);
  });

  it("keeps one open that got new commits after the batch was merged", async () => {
    let armed = true;
    const here = fake({ 1: {}, 2: {} }, { crash: (args) => armed && args[1] === "close" });
    await expect(landBatch(here.tools, [1, 2])).rejects.toThrow("stopped");
    armed = false;
    here.world.stopped = false;
    here.find(2).head = sha("newer");
    expect(await landBatch(here.tools, [1, 2])).toHaveLength(1);
    expect(here.states()).toMatchObject({ 1: "CLOSED", 2: "OPEN" });
  });

  it("closes nothing if main doesn't match what was tested", async () => {
    const { tools, states } = fake({ 1: {}, 2: {} });
    tools.repo.landed = () => false;
    await expect(landBatch(tools, [1, 2])).rejects.toThrow("main doesn't match it");
    expect(states()).toMatchObject({ 1: "OPEN", 2: "OPEN" });
  });

  it("stops if main only allows squash merging, and takes 2 to 5", async () => {
    const { tools, calls } = fake({ 1: {}, 2: {} }, { methods: ["squash"] });
    await expect(landBatch(tools, [1, 2])).rejects.toThrow("doesn't allow rebase merging");
    await expect(landBatch(tools, [1])).rejects.toThrow("2 to 5");
    await expect(landBatch(tools, [1, 2, 3, 4, 5, 6])).rejects.toThrow("2 to 5");
    expect(calls.some(([group]) => group === "pr")).toBe(false);
  });
});

describe("message", () => {
  const item = { number: 7, title: "feat: x", head: "", files: [], issues: [12, 13] };
  const sign = "Signed-off-by: A <a@example.com>";

  it("keeps the title, the text, the issue links and one of each sign-off", () => {
    expect(message(item, [`wip\n\nWhy it matters. Closes #12\n\n${sign}`])).toBe(
      `feat: x (#7)\n\nWhy it matters. Closes #12\n\nCloses #13\n\n${sign}\n`,
    );
    expect(message({ ...item, issues: [] }, [`one\n\n${sign}`, `two\n\n${sign}`])).toBe(
      `feat: x (#7)\n\n* one\n\n* two\n\n${sign}\n`,
    );
  });
});

describe("the branch", () => {
  let cwd: string;
  let base: string;
  let heads: Record<string, string>;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const item = (number: number, name: string): Item => ({
    ...{ number, title: `fix: ${name}`, head: heads[name] ?? "", files: [], issues: [] },
  });

  beforeAll(() => {
    // Without a working tree, which shows that building a batch needs none.
    cwd = mkdtempSync(join(tmpdir(), "batch-"));
    git("init", "-q", "--bare", "-b", "main");
    let time = 1_700_000_000;
    const marks: string[] = [];
    /** One commit for `git fast-import`, so that all of them take a single process. */
    const commit = (branch: string, from: string, who: string, file: string, text: string) => {
      const person = `${who} <${who}@example.com> ${time++} +0000`;
      const sign = branch === "unsigned" ? "" : `\n\nSigned-off-by: ${who} <${who}@example.com>\n`;
      const words = `fix: ${file}${sign}`;
      marks.push(
        ...[`commit refs/heads/${branch}`, `author ${person}`, `committer ${person}`],
        ...[`data ${words.length}`, words],
        ...(from ? [`from refs/heads/${from}`] : []),
        ...[`M 100644 inline ${file}`, `data ${text.length}`, text, ""],
      );
    };
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join("");
    commit("main", "", "ann", "a.txt", lines);
    commit("a", "main", "ann", "a.txt", `new\n${lines}`);
    commit("b", "main", "ann", "b.txt", "b");
    commit("conflict", "main", "ann", "a.txt", `other\n${lines}`);
    commit("unsigned", "main", "ann", "c.txt", "c");
    commit("two", "main", "ann", "d.txt", "d");
    commit("two", "", "ben", "d.txt", "dd");
    execFileSync("git", ["fast-import", "--quiet"], { cwd, input: marks.join("\n") });
    const refs = git("for-each-ref", "--format=%(refname:short) %(objectname)").split("\n");
    heads = Object.fromEntries(refs.map((line) => line.split(" ")));
    base = heads.main ?? "";
  }, 60_000);
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  it("has a commit for each, with its title and author, and is the same every time", () => {
    const repo = repoIn(cwd);
    const items = [item(1, "a"), item(2, "b")];
    const head = repo.build(base, items);
    expect(
      git("log", "--format=%s|%an|%ae|%(trailers:key=Signed-off-by)", `${base}..${head}`),
    ).toBe(
      [
        "fix: b (#2)|ann|ann@example.com|Signed-off-by: ann <ann@example.com>\n",
        "fix: a (#1)|ann|ann@example.com|Signed-off-by: ann <ann@example.com>",
      ].join("\n"),
    );
    expect(git("diff", "--name-only", base, head)).toBe("a.txt\nb.txt");
    expect(repo.build(base, items)).toBe(head);
  }, 30_000);

  it.each([
    ["conflict", "conflicts", ["a"]],
    ["unsigned", "no sign-off", []],
    ["two", "several people", []],
  ])(
    "can't take one that is %s",
    (name, why, before: string[]) => {
      const items = [...before.map((other) => item(1, other)), item(3, name)];
      expect(() => repoIn(cwd).build(base, items)).toThrow(
        expect.objectContaining({ number: 3, message: expect.stringContaining(why) }),
      );
    },
    30_000,
  );
});
