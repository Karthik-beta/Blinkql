// Merges the maintainer's own pull requests, one at a time, with the maintainer's GitHub login:
// brings the branch up to date, waits for the checks on that exact commit, then squash-merges that
// commit. It stops at the first conflict, failure or surprise, and leaves every branch in place.
//
//   pnpm land 123 124
//   pnpm land --batch 123 124 125      together, with one CI run (batch.ts). --dry-run shows the plan
import { setTimeout as sleep } from "node:timers/promises";
import { landBatch, repoIn } from "./batch.ts";
import { type Gh, gh, REPO } from "./gh.ts";

/** The checks that the ruleset requires, and GitHub Actions' app, which must be who reports them. */
const REQUIRED = ["ci-ok", "commitlint"];
const ACTIONS_APP = 15368;

export interface Tools {
  gh: Gh;
  wait: (ms: number) => Promise<unknown>;
  log: (line: string) => void;
}

interface Pull {
  title: string;
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefOid: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  author: { login: string };
}

export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  app: { id: number };
}

const view = async ({ gh }: Tools, number: number): Promise<Pull> =>
  JSON.parse(
    await gh([
      ...["pr", "view", `${number}`, "--repo", REPO, "--json"],
      "title,state,isDraft,baseRefName,headRefOid,mergeable,author",
    ]),
  );

/** Reads until `ready` returns something, or gives up after `minutes`. */
async function until<T>(
  { wait }: Tools,
  minutes: number,
  seconds: number,
  what: string,
  ready: () => Promise<T | undefined>,
): Promise<T> {
  for (let left = (minutes * 60) / seconds; left > 0; left--) {
    const value = await ready();
    if (value !== undefined) return value;
    await wait(seconds * 1000);
  }
  throw new Error(`Gave up after ${minutes} minutes: ${what}`);
}

/** Only the repository's owner may land, and only their own work. */
export async function whoLands({ gh }: Tools): Promise<string> {
  const login = (await gh(["api", "user", "--jq", ".login"])).trim();
  const owner = REPO.split("/")[0] ?? "";
  if (login !== owner) throw new Error(`Only ${owner} can land pull requests, not ${login}.`);
  return login;
}

/** Why a pull request can't be landed, or undefined. */
export function refusal(pull: Pull, maintainer: string): string | undefined {
  if (pull.author.login !== maintainer) return `${pull.author.login} wrote it, not ${maintainer}`;
  if (pull.state !== "OPEN") return `it's ${pull.state.toLowerCase()}`;
  if (pull.isDraft) return "it's a draft";
  if (pull.baseRefName !== "main") return `it goes into ${pull.baseRefName}, not main`;
  if (pull.mergeable === "CONFLICTING") return "it conflicts with main";
  return undefined;
}

/** The pull request, once GitHub knows whether it conflicts. */
export async function landable(tools: Tools, number: number, maintainer: string): Promise<Pull> {
  return until(tools, 5, 5, "GitHub hasn't said whether it conflicts", async () => {
    const pull = await view(tools, number);
    const reason = refusal(pull, maintainer);
    if (reason) throw new Error(reason);
    return pull.mergeable === "MERGEABLE" ? pull : undefined;
  });
}

/** Merges main into the branch if it's behind, and returns the commit to test. */
export async function updateBranch(
  tools: Tools,
  number: number,
  maintainer: string,
): Promise<string> {
  const { headRefOid: head } = await landable(tools, number, maintainer);
  const compare = `repos/${REPO}/compare/main...${head}?per_page=1`;
  const behind = Number(await tools.gh(["api", compare, "--jq", ".behind_by"]));
  // Not a number if the answer was unexpected.
  if (behind === 0) return head;
  tools.log(`#${number}: merging main into the branch, which is ${behind} commit(s) behind`);
  await tools.gh(["pr", "update-branch", `${number}`, "--repo", REPO]);
  return until(tools, 5, 5, "the branch didn't change after its update", async () => {
    const { headRefOid } = await landable(tools, number, maintainer);
    return headRefOid === head ? undefined : headRefOid;
  });
}

/**
 * What a commit's checks say. Each check counts once, by its newest run. Any failed one is a no,
 * and the required ones must have passed.
 */
export function verdict(checks: readonly CheckRun[]): {
  state: "green" | "red" | "waiting";
  why: string;
} {
  const newest = new Map<string, CheckRun>();
  for (const check of [...checks].sort((a, b) => a.id - b.id)) {
    if (check.app.id === ACTIONS_APP) newest.set(check.name, check);
  }
  const failed = [...newest.values()].filter(
    ({ name, status, conclusion }) =>
      status === "completed" &&
      (REQUIRED.includes(name)
        ? conclusion !== "success"
        : ["failure", "timed_out", "startup_failure"].includes(conclusion ?? "")),
  );
  if (failed.length > 0) {
    return { state: "red", why: failed.map(({ name }) => name).join(", ") };
  }
  const missing = REQUIRED.filter((name) => newest.get(name)?.conclusion !== "success");
  return missing.length > 0
    ? { state: "waiting", why: missing.join(", ") }
    : { state: "green", why: "" };
}

export async function checksOn({ gh }: Tools, head: string): Promise<CheckRun[]> {
  return JSON.parse(await gh(["api", `repos/${REPO}/commits/${head}/check-runs?per_page=100`]))
    .check_runs;
}

/** Waits until a commit's checks say yes or no. */
export function settled(tools: Tools, number: number, head: string) {
  tools.log(`#${number}: waiting for the checks on ${head.slice(0, 9)}`);
  return until(tools, 90, 30, "the checks haven't finished", async () => {
    const result = verdict(await checksOn(tools, head));
    return result.state === "waiting" ? undefined : result;
  });
}

export async function waitForGreen(tools: Tools, number: number, head: string): Promise<void> {
  const { state, why } = await settled(tools, number, head);
  if (state === "red") throw new Error(`${why} failed. Run: pnpm explain ${number}`);
}

/**
 * Merges the tested commit and no other, by squashing unless `how` says otherwise. The subject is
 * the pull request's title, which is what commitlint checked: for a single commit GitHub would use
 * that commit's own message.
 */
export async function merge(
  tools: Tools,
  number: number,
  maintainer: string,
  head: string,
  how?: readonly string[],
): Promise<void> {
  const pull = await landable(tools, number, maintainer);
  if (pull.headRefOid !== head) throw new Error("someone pushed to it while the checks ran");
  await tools.gh([
    ...["pr", "merge", `${number}`, "--repo", REPO, "--match-head-commit", head],
    ...(how ?? ["--squash", "--subject", `${pull.title} (#${number})`]),
  ]);
  const { state } = await view(tools, number);
  if (state !== "MERGED") throw new Error("GitHub took the merge but hasn't merged it");
  tools.log(`#${number}: merged`);
}

/** Lands the pull requests in order, and stops at the first that can't be. */
export async function land(tools: Tools, numbers: readonly number[]): Promise<void> {
  const maintainer = await whoLands(tools);
  for (const number of numbers) {
    try {
      const head = await updateBranch(tools, number, maintainer);
      await waitForGreen(tools, number, head);
      await merge(tools, number, maintainer, head);
    } catch (error) {
      const rest = numbers.slice(numbers.indexOf(number) + 1);
      throw new Error(
        `#${number} wasn't merged: ${error instanceof Error ? error.message : error}` +
          (rest.length > 0 ? `\nNot tried: ${rest.map((n) => `#${n}`).join(", ")}` : ""),
      );
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flags = args.filter((arg) => arg.startsWith("--"));
  const pulls = args.filter((arg) => !arg.startsWith("--"));
  const batch = flags.includes("--batch");
  const known = flags.every((flag) => flag === "--batch" || (batch && flag === "--dry-run"));
  if (!known || pulls.length === 0 || !pulls.every((arg) => /^#?[1-9]\d*$/.test(arg))) {
    console.error("Usage: pnpm land <PR...>\n       pnpm land --batch [--dry-run] <PR...>");
    process.exit(2);
  }
  const numbers = [...new Set(pulls.map((arg) => Number(arg.replace("#", ""))))];
  const tools = { gh, wait: sleep, log: (line: string) => process.stdout.write(`${line}\n`) };
  try {
    if (batch) {
      const out = await landBatch(
        { ...tools, repo: repoIn(process.cwd()) },
        numbers,
        flags.includes("--dry-run"),
      );
      if (out.length > 0) {
        const lines = out.map(({ number, why }) => `#${number}: ${why}`);
        console.error(`\nStill open:\n${lines.join("\n")}`);
        process.exit(1);
      }
    } else await land(tools, numbers);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
