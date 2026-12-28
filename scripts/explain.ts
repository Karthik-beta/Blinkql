// Prints what failed in a pull request's latest checks, as report.json does (ci-report.ts), read
// with your own GitHub CLI login. It covers the title and commit checks too, which CI's own report
// can't see.
//
//   pnpm explain 123          --json prints the JSON
import {
  type Failure,
  failedJobs,
  failures,
  markdown,
  markFlaky,
  noJobFailed,
  type ReadLog,
  type Report,
  report,
  standing,
} from "./ci-report.ts";
import { apiWith, type Gh, gh, REPO } from "./gh.ts";

const WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/pr-title.yml"];

interface WorkflowRun {
  id: number;
  name: string;
  path: string;
  run_attempt: number;
  conclusion: string | null;
  html_url: string;
}

/** The latest run of each required workflow on a commit, and those that have none. */
export function latest(runs: readonly WorkflowRun[]) {
  return WORKFLOWS.map((path) => ({
    path,
    run: runs.filter((run) => run.path === path).sort((a, b) => b.id - a.id)[0],
  }));
}

/** The report on a pull request's latest commit, and notes on checks that haven't finished. */
export async function explain(
  number: number,
  run: Gh,
): Promise<{ result: Report; notes: string[] }> {
  const api = apiWith(run);
  const { head } = (await api(`pulls/${number}`)) as { head: { sha: string } };
  const { workflow_runs } = (await api(
    `actions/runs?head_sha=${head.sha}&event=pull_request&per_page=100`,
  )) as { workflow_runs: WorkflowRun[] };
  const readLog: ReadLog = async (id) =>
    (await run(["api", `repos/${REPO}/actions/jobs/${id}/logs`])).slice(-(2 ** 21));

  const found: Failure[] = [];
  const notes: string[] = [];
  let link: string | null = null;
  for (const { path, run: last } of latest(workflow_runs)) {
    if (!last) notes.push(`${path} hasn't run on this commit. A conflict with main stops it.`);
    else if (last.conclusion === null) notes.push(`${path} is still running.`);
    else if (last.conclusion === "action_required") {
      notes.push(`${path} waits for the maintainer to approve it.`);
    } else if (last.conclusion !== "success") {
      const jobs = await failedJobs(
        api,
        readLog,
        `actions/runs/${last.id}/attempts/${last.run_attempt}`,
      );
      found.push(...(jobs.length > 0 ? failures(jobs) : [noJobFailed(path)]));
      link ??= last.html_url;
    }
  }
  const facts = await standing(api, REPO, number, head.sha);
  const failed = await markFlaky(api, found);
  return { result: report({ head: head.sha, run: link, ...facts }, failed), notes };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const number = Number(args.find((arg) => /^#?\d+$/.test(arg))?.replace("#", ""));
  if (!number) {
    console.error("Usage: pnpm explain <PR> [--json]");
    process.exit(2);
  }
  const { result, notes } = await explain(number, gh);
  for (const note of notes) console.error(note);
  process.stdout.write(
    args.includes("--json") ? `${JSON.stringify(result, null, 2)}\n` : markdown(result),
  );
}
