// Lands several of the maintainer's own pull requests with one CI run (`pnpm land --batch`).
//
// It builds a branch from main with one commit per pull request, opens a pull request for it, waits
// for the checks on that exact commit and rebase-merges it. It works on git objects only, so your
// branch and your files stay as they are.
//
// Safe to stop and run again. The same pull requests on the same main always give the same commit,
// so a new run finds the batch it started. A batch that was merged but not tidied up is finished
// first.
import { execFileSync } from "node:child_process";
import { explain } from "./explain.ts";
import { apiWith, REPO } from "./gh.ts";
import { checksOn, land, landable, merge, settled, type Tools, verdict, whoLands } from "./land.ts";
import { fetchCommit, git } from "./reuse-results.ts";

const MOST = 5;
const MOST_LINES = 300;
const PREFIX = "batch/";

/** Changes that always get a run of their own, because a batch would hide what they did. */
const ALONE: [path: RegExp, why: string][] = [
  [/^(\.github|scripts)\/|^lefthook\.yml$/, "it changes workflows or the scripts they run"],
  [/^(package\.json|pnpm-(lock|workspace)\.yaml|\.npmrc|\.nvmrc)$/, "it changes dependencies"],
  [/^(CHANGELOG\.md|\.?release-please-[\w-]+\.json)$/, "it changes release files"],
  [
    /^(vercel\.json|SECURITY\.md|src\/engine\/(read-only|extensions|bundles)\.ts|src\/features\/share\/loaded-tables-only\.ts)$/,
    "it changes security settings",
  ],
  [/^src\/features\/share\/share-link\.ts$/, "it changes the public format of share links"],
];
/** Written by a script, so their length says nothing about the review. */
const GENERATED =
  /^(src\/features\/editor\/duckdb-words\.ts|src\/site\/contributors\.json|bench\/results\/.*)$/;

export interface Item {
  number: number;
  title: string;
  /** The commit whose checks passed. Nothing newer may land under this batch's result. */
  head: string;
  files: string[];
  /** The issues it closes. */
  issues: number[];
}

/** What the batch needs from git, so that tests can do without it. */
export interface Repo {
  /** The commit that main is at now. */
  main: () => string;
  /** One commit per pull request on top of `base`. Throws `Unfit` for one that can't be added. */
  build: (base: string, items: readonly Item[]) => string;
  push: (branch: string, head: string) => void;
  /** Whether the last `count` commits up to `merged` are on main and equal those up to `head`. */
  landed: (head: string, merged: string, count: number) => boolean;
}

/** A pull request that the batch has to do without. */
export class Unfit extends Error {
  number: number;
  constructor(number: number, why: string) {
    super(why);
    this.number = number;
  }
}

const SIGN_OFF = /^Signed-off-by: .+$/gim;

/** The message GitHub's squash would write, with the sign-offs and issue links at its end. */
export function message(item: Item, commits: readonly string[]): string {
  const strip = (text: string) => text.replace(SIGN_OFF, "").trim();
  const [only = ""] = commits;
  const body =
    commits.length === 1
      ? strip(only).split("\n").slice(1).join("\n").trim()
      : commits.map((text) => `* ${strip(text)}`).join("\n\n");
  const links = item.issues
    .filter((issue) => !new RegExp(`(close|fix|resolve)[sd]?(es|ed)? #${issue}\\b`, "i").test(body))
    .map((issue) => `Closes #${issue}`);
  const signOffs = new Set(commits.flatMap((text) => text.match(SIGN_OFF) ?? []));
  return `${[`${item.title} (#${item.number})`, body, links.join("\n"), [...signOffs].join("\n")]
    .filter(Boolean)
    .join("\n\n")}\n`;
}

export const repoIn = (cwd: string): Repo => ({
  main() {
    git(cwd, "fetch", "--quiet", "--no-tags", "origin", "main");
    return git(cwd, "rev-parse", "FETCH_HEAD");
  },

  build(base, items) {
    let tip = base;
    for (const item of items) {
      const { number, head } = item;
      fetchCommit(cwd, head);
      const format = "--format=%an%x00%ae%x00%aI%x00%cI%x00%B%x01";
      const commits = git(cwd, "log", "--reverse", "--no-merges", format, `${base}..${head}`)
        .split("\x01")
        .map((commit) => commit.trim().split("\0"))
        .filter((fields) => fields.length === 5);
      const [name = "", email = "", written = ""] = commits[0] ?? [];
      const committed = commits.at(-1)?.[3] ?? "";
      const messages = commits.map((fields) => fields[4] ?? "");
      if (commits.length === 0) throw new Unfit(number, "main has all of its commits already");
      if (commits.some((fields) => fields[1] !== email)) {
        throw new Unfit(number, "several people wrote its commits, and one commit credits one");
      }
      if (messages.some((text) => !text.match(SIGN_OFF))) {
        throw new Unfit(number, "a commit has no sign-off");
      }
      if (messages.some((text) => /^BREAKING[ -]CHANGE/m.test(text))) {
        throw new Unfit(number, "it's a breaking change");
      }

      let tree: string;
      try {
        tree = git(cwd, "merge-tree", "--write-tree", tip, head);
      } catch {
        throw new Unfit(number, "it conflicts with main or with another one in the batch");
      }
      if (tree === git(cwd, "rev-parse", `${tip}^{tree}`)) {
        throw new Unfit(number, "it changes nothing that main lacks");
      }
      // Dates from the pull request, so that building it again gives the same commit.
      tip = execFileSync("git", ["commit-tree", tree, "-p", tip, "-F", "-"], {
        cwd,
        encoding: "utf8",
        input: message(item, messages),
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: name,
          GIT_AUTHOR_EMAIL: email,
          GIT_AUTHOR_DATE: written,
          GIT_COMMITTER_NAME: name,
          GIT_COMMITTER_EMAIL: email,
          GIT_COMMITTER_DATE: committed,
        },
      }).trim();
    }
    return tip;
  },

  push(branch, head) {
    const ref = `refs/heads/${branch}`;
    const there = git(cwd, "ls-remote", "origin", ref).split("\t")[0] ?? "";
    if (there === head) return;
    git(
      ...([cwd, "push", "--quiet", `--force-with-lease=${ref}:${there}`] as const),
      ...["origin", `${head}:${ref}`],
    );
  },

  landed(head, merged, count) {
    const main = this.main();
    fetchCommit(cwd, head);
    git(cwd, "merge-base", "--is-ancestor", merged, main);
    const changes = (commit: string) =>
      git(cwd, "log", `--max-count=${count}`, "--format=%T %ae %s", commit);
    return changes(head) === changes(merged);
  },
});

export interface BatchTools extends Tools {
  repo: Repo;
}

const because = (error: unknown) => (error instanceof Error ? error.message : `${error}`);
const list = (items: readonly { number: number }[]) =>
  items.map(({ number }) => `#${number}`).join(", ");

/** Stops unless GitHub would keep the separate commits. A squash would hide them. */
async function requireRebase({ gh }: Tools): Promise<void> {
  const rules = (await apiWith(gh)("rules/branches/main")) as {
    parameters?: { allowed_merge_methods?: string[] };
  }[];
  const allowed = await gh(["api", `repos/${REPO}`, "--jq", ".allow_rebase_merge"]);
  const ruled = rules.every(
    ({ parameters }) => parameters?.allowed_merge_methods?.includes("rebase") ?? true,
  );
  if (allowed.trim() !== "true" || !ruled) {
    throw new Error("main doesn't allow rebase merging, and a squash would hide the changes.");
  }
}

/** Reads one pull request, or throws why it can't be in a batch. */
async function candidate(tools: Tools, number: number, maintainer: string): Promise<Item> {
  const api = apiWith(tools.gh);
  const pull = await landable(tools, number, maintainer);
  if (/^\w+(\([^)]*\))?!:/.test(pull.title)) throw new Error("it's a breaking change");

  const [owner, name] = REPO.split("/");
  const answer = (await api("/graphql", {
    query: `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { pullRequest(number: $number) {
        reviewThreads(first: 100) { totalCount nodes { isResolved } }
        closingIssuesReferences(first: 50) { nodes { number repository { nameWithOwner } } }
      } } }`,
    variables: { owner, name, number },
  })) as {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: { totalCount: number; nodes: { isResolved: boolean }[] };
          closingIssuesReferences: {
            nodes: { number: number; repository: { nameWithOwner: string } }[];
          };
        };
      };
    };
  };
  const { reviewThreads, closingIssuesReferences } = answer.data.repository.pullRequest;
  if (reviewThreads.totalCount > 100 || reviewThreads.nodes.some((one) => !one.isResolved)) {
    throw new Error("it has unresolved review threads");
  }

  const files = (await api(`pulls/${number}/files?per_page=100`)) as {
    filename: string;
    previous_filename?: string;
    changes: number;
  }[];
  if (files.length === 0 || files.length === 100) throw new Error("it changes too many files");
  const paths = files.flatMap((file) => [file.filename, file.previous_filename ?? []].flat());
  for (const [path, why] of ALONE) if (paths.some((file) => path.test(file))) throw new Error(why);
  const lines = files
    .filter(({ filename }) => !GENERATED.test(filename))
    .reduce((sum, { changes }) => sum + changes, 0);
  if (lines > MOST_LINES) throw new Error(`it changes ${lines} lines, more than ${MOST_LINES}`);

  const { state, why } = verdict(await checksOn(tools, pull.headRefOid));
  if (state !== "green") throw new Error(`its checks aren't green: ${why}`);
  return {
    ...{ number, title: pull.title, head: pull.headRefOid, files: paths },
    issues: closingIssuesReferences.nodes
      .filter(({ repository }) => repository.nameWithOwner === REPO)
      .map((issue) => issue.number),
  };
}

interface Plan {
  items: Item[];
  out: { number: number; why: string }[];
  base: string;
  head: string;
}

/** Which pull requests fit together on today's main, and why the others don't. */
export async function plan(
  tools: BatchTools,
  numbers: readonly number[],
  maintainer: string,
): Promise<Plan> {
  const items: Item[] = [];
  const out: Plan["out"] = [];
  for (const number of numbers) {
    try {
      const item = await candidate(tools, number, maintainer);
      const other = items.find(({ files }) => files.some((file) => item.files.includes(file)));
      if (other) throw new Error(`it changes a file that #${other.number} changes too`);
      items.push(item);
    } catch (error) {
      out.push({ number, why: because(error) });
    }
  }
  const base = tools.repo.main();
  for (;;) {
    try {
      return { items, out, base, head: items.length > 0 ? tools.repo.build(base, items) : base };
    } catch (error) {
      if (!(error instanceof Unfit)) throw error;
      out.push({ number: error.number, why: error.message });
      items.splice(
        items.findIndex(({ number }) => number === error.number),
        1,
      );
    }
  }
}

interface Batch {
  number: number;
  state: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  body: string | null;
  user: { login: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}

const title = (items: readonly Item[]) => `chore: land ${list(items)} together`;
const body = (items: readonly Item[]) => `## Summary

Lands these pull requests with one run of the checks. Each has a commit of its own, so this must be rebase-merged.

${items
  .map(
    ({ number, title: text, head, issues }) =>
      `- #${number} ${text}${issues.map((issue) => `, closes #${issue}`).join("")}, at \`${head}\``,
  )
  .join("\n")}

\`pnpm land --batch\` made this from the commits above, and closes those pull requests once it's merged.

## AI assistance

This adds nothing to the changes. Each pull request above says how its change was made.
`;
/** The pull requests in a batch and the commits it took them at, from its description. */
const contents = (text: string | null) =>
  [...(text ?? "").matchAll(/^- #(\d+) .* at `([0-9a-f]{40})`$/gm)].map(([, number, head]) => ({
    ...{ number: Number(number), head },
  }));

/**
 * Checks that a merged batch is on main as it was tested, then closes the pull requests in it.
 * Returns those that have nothing left to land.
 */
async function finish(tools: BatchTools, number: number): Promise<number[]> {
  const batch = (await apiWith(tools.gh)(`pulls/${number}`)) as Batch;
  const items = contents(batch.body);
  const { head, merge_commit_sha: merged } = batch;
  if (items.length < 2 || !merged || !tools.repo.landed(head.sha, merged, items.length)) {
    throw new Error(
      `#${number} was merged, but main doesn't match it. No pull request was closed.`,
    );
  }
  const done: number[] = [];
  for (const item of items) {
    const { state, head: now } = (await apiWith(tools.gh)(`pulls/${item.number}`)) as Batch;
    if (state === "open" && now.sha !== item.head) {
      tools.log(`#${item.number}: stays open, because it has changes that aren't in #${number}`);
      continue;
    }
    done.push(item.number);
    if (state !== "open") continue;
    await tools.gh([
      ...["pr", "close", `${item.number}`, "--repo", REPO],
      ...["--comment", `Landed in #${number}.`],
    ]);
    tools.log(`#${item.number}: landed in #${number}`);
  }
  return done;
}

/** Finishes batches that were merged before a run that was stopped could close what's in them. */
async function finishEarlier(
  tools: BatchTools,
  numbers: readonly number[],
  maintainer: string,
): Promise<number[]> {
  const recent = (await apiWith(tools.gh)(
    "pulls?state=closed&base=main&sort=updated&direction=desc&per_page=50",
  )) as Batch[];
  const landed = new Set<number>();
  for (const batch of recent) {
    const ours = batch.user.login === maintainer && batch.head.repo?.full_name === REPO;
    if (!ours || !batch.merged_at || !batch.head.ref.startsWith(PREFIX)) continue;
    if (!contents(batch.body).some(({ number }) => numbers.includes(number))) continue;
    for (const number of await finish(tools, batch.number)) landed.add(number);
  }
  return numbers.filter((number) => !landed.has(number));
}

/** The pull request for a batch: the one from an earlier run, brought up to date, or a new one. */
async function open(tools: BatchTools, items: readonly Item[], head: string): Promise<Batch> {
  const api = apiWith(tools.gh);
  const branch = PREFIX + items.map(({ number }) => number).join("-");
  const owner = REPO.split("/")[0];
  const earlier = (await api(`pulls?state=all&head=${owner}:${branch}&per_page=100`)) as Batch[];
  // One that failed on exactly this commit has its answer already.
  const failed = earlier.find((batch) => batch.state === "closed" && batch.head.sha === head);
  if (failed && verdict(await checksOn(tools, head)).state === "red") return failed;

  const current = earlier.find(({ state }) => state === "open");
  const text = body(items);
  // Before the push, or it would cancel the title check that the push starts.
  if (current && current.body?.trim() !== text.trim()) {
    const edit = ["pr", "edit", `${current.number}`, "--repo", REPO, "--body-file", "-"];
    await tools.gh(edit, text);
  }
  tools.repo.push(branch, head);
  if (current) return current;
  const request = { title: title(items), head: branch, base: "main", body: text };
  return (await api("pulls", request)) as Batch;
}

/** The pull requests that changed a file in which something failed, if that tells them apart. */
async function suspects(tools: BatchTools, number: number, items: readonly Item[], why: string) {
  const { result } = await explain(number, tools.gh);
  const real = result.failures.filter(({ kind }) => !["infrastructure", "flaky"].includes(kind));
  if (real.length === 0) {
    throw new Error(
      `#${number} failed (${why}), but not because of the changes in it. Re-run its failed jobs, then run this again.`,
    );
  }
  const files = new Set(real.map(({ where }) => where?.replace(/:\d+$/, "")));
  const found = items.filter((item) => item.files.some((file) => files.has(file)));
  return found.length < items.length ? found : [];
}

/** Tests a batch and merges it if it passes. Otherwise says which ones look at fault, if any. */
async function attempt(
  tools: BatchTools,
  items: readonly Item[],
  maintainer: string,
): Promise<{ landed: true } | { landed: false; suspects: Item[] }> {
  const { repo, log } = tools;
  for (let updates = 0; ; updates++) {
    const base = repo.main();
    const head = repo.build(base, items);
    const { number, state } = await open(tools, items, head);
    log(`#${number}: ${list(items)}, one commit each, as ${head.slice(0, 9)}`);
    const result = await settled(tools, number, head);
    if (result.state === "red") {
      const found = await suspects(tools, number, items, result.why);
      if (state === "open") {
        await tools.gh([
          ...["pr", "close", `${number}`, "--repo", REPO, "--comment"],
          `Not merged: ${result.why} failed. ${found.length > 0 ? `The failures are in files of ${list(found)}.` : "It isn't clear which change did it."}`,
        ]);
      }
      return { landed: false, suspects: found };
    }

    for (const item of items) {
      const pull = await landable(tools, item.number, maintainer);
      if (pull.headRefOid !== item.head) {
        throw new Error(`#${item.number} changed while #${number} was tested. Run this again.`);
      }
    }
    if (repo.main() !== base) {
      if (updates > 0) throw new Error("main moved again during the checks. Run this again.");
      log(`#${number}: main moved, so the batch is built and tested once more`);
      continue;
    }
    await merge(tools, number, maintainer, head, ["--rebase"]);
    await finish(tools, number);
    return { landed: true };
  }
}

/** Lands pull requests in as few runs as it can. Returns those that it left open, and why. */
export async function landBatch(
  tools: BatchTools,
  numbers: readonly number[],
  dryRun = false,
): Promise<Plan["out"]> {
  if (numbers.length < 2 || numbers.length > MOST) {
    throw new Error(`A batch takes 2 to ${MOST} pull requests.`);
  }
  const { log } = tools;
  const maintainer = await whoLands(tools);
  await requireRebase(tools);
  const left = dryRun ? numbers : await finishEarlier(tools, numbers, maintainer);
  if (left.length === 0) return [];
  const { items, out, base, head } = await plan(tools, left, maintainer);

  for (const { number, title: text, files } of items) {
    log(`#${number}: in the batch, ${files.length} file(s): ${text}`);
  }
  for (const { number, why } of out) log(`#${number}: left out, ${why}`);
  if (items.length < 2) {
    return [
      ...out,
      ...items.map(({ number }) => ({
        number,
        why: `nothing is left to batch it with. Use pnpm land ${number}`,
      })),
    ];
  }
  if (dryRun) {
    log(
      `Would test ${head.slice(0, 9)} on main at ${base.slice(0, 9)}: 1 run, not ${items.length}.`,
    );
    return out;
  }

  const queue: Item[][] = [items];
  let failures = 0;
  for (let group = queue.shift(); group; group = queue.shift()) {
    if (group.length > 1 && failures < 2) {
      const result = await attempt(tools, group, maintainer);
      if (result.landed) continue;
      failures++;
      const { suspects: found } = result;
      if (found.length > 0) {
        for (const { number } of found) {
          out.push({ number, why: "a batch with it failed in files that it changes" });
        }
        const rest = group.filter((item) => !found.includes(item));
        if (rest.length > 0) queue.unshift(rest);
      } else {
        const half = Math.ceil(group.length / 2);
        queue.unshift(group.slice(0, half), group.slice(half));
      }
      continue;
    }
    // One at a time, each with its own run. One that fails doesn't hold up the others.
    for (const { number } of group) {
      await land(tools, [number]).catch((error) => out.push({ number, why: because(error) }));
    }
  }
  return out;
}
