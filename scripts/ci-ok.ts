// The last job of CI. Passes only if every other job did its work and passed, or needn't do it. A
// job can skip its steps and still pass, and GitHub counts a skipped check as passed, so this looks
// at the steps that ran and works out again whether the rest were needed. It takes no job's word.
//
// Runs in GitHub Actions, with the `needs` context in NEEDS.
import { appendFileSync } from "node:fs";
import { affectsQueryResults, changedPaths, isTrivial } from "./change-scope.ts";
import {
  type Context,
  currentRun,
  findReuse,
  idleJobs,
  JOBS,
  type Job,
  jobsOf,
  linkTo,
} from "./reuse-results.ts";

/** The workflow's `needs` context: each job's result. */
type Needs = Record<string, { result: string }>;

/** The jobs that needn't do their work, and the run that did it for the reused ones. */
export interface Unneeded {
  skipped: string[];
  reused: string[];
  link?: string;
}

/** The jobs that were skipped, or passed without doing their work. */
const undone = (needs: Needs, idle: readonly string[]) =>
  Object.keys(needs).filter(
    (job) =>
      needs[job]?.result === "skipped" || (needs[job]?.result === "success" && idle.includes(job)),
  );

/** Whether the behaviour job really compared something. */
export const compared = (jobs: readonly Job[]) =>
  jobs.some(
    ({ name, steps }) =>
      name === "behaviour" &&
      steps?.some((step) => step.name === "Compare query results" && step.conclusion === "success"),
  );

export async function unneeded(
  context: Context,
  needs: Needs,
  idle: readonly string[],
  compare: boolean,
  proof = false,
): Promise<Unneeded> {
  // Worked out here again, not taken from the job. A diff that can't be read fails the run.
  const behaviour =
    context.event === "pull_request" ? changedPaths(context.cwd).some(affectsQueryResults) : proof;
  const skipped = [
    ...(context.event === "push" ? [] : ["plan"]),
    ...(compare ? [] : ["bench-comparison"]),
    ...(behaviour ? [] : ["behaviour"]),
  ];
  if (undone(needs, idle).every((job) => skipped.includes(job))) return { skipped, reused: [] };
  if (context.event === "pull_request" && isTrivial(changedPaths(context.cwd))) {
    return { skipped: [...skipped, ...JOBS], reused: [] };
  }
  // The job that reused a result may have run in the first attempt, and this in a later one.
  const reuse = await findReuse({ ...context, attempt: "1" });
  return { skipped, reused: reuse?.jobs ?? [], link: reuse && linkTo(context, reuse.run) };
}

/** What stops the run from passing, one line for each job. */
export function problems(needs: Needs, idle: readonly string[], allowed: Unneeded): string[] {
  if (Object.keys(needs).length === 0) return ["There are no results"];
  return [
    ...Object.entries(needs)
      .filter(([, { result }]) => result !== "success" && result !== "skipped")
      .map(([job, { result }]) => `${job}: ${result}`),
    ...undone(needs, idle)
      .filter((job) => ![...allowed.skipped, ...allowed.reused].includes(job))
      .map((job) => `${job} didn't do its work, and there's no reason to skip it`),
  ];
}

/** The jobs that didn't do their work, as Markdown: those with an earlier result on their own. */
export function summary(needs: Needs, idle: readonly string[], allowed: Unneeded): string {
  const jobs = undone(needs, idle);
  const reused = jobs.filter((job) => allowed.reused.includes(job));
  const skipped = jobs.filter((job) => allowed.skipped.includes(job));
  return [
    `- Reused: ${reused.map((job) => `[${job}](${allowed.link})`).join(", ") || "none"}`,
    `- Skipped: ${skipped.join(", ") || "none"}`,
    "",
  ].join("\n");
}

if (import.meta.main) {
  const { env } = process;
  const needs = JSON.parse(env.NEEDS ?? "{}") as Needs;
  const context = currentRun();
  const run = { id: Number(env.GITHUB_RUN_ID), run_attempt: Number(context.attempt) };
  const jobs = await jobsOf(context, run);
  const idle = [...idleJobs(jobs), ...(compared(jobs) ? [] : ["behaviour"])];
  const allowed = await unneeded(
    context,
    needs,
    idle,
    env.COMPARE === "true",
    env.PROOF === "true",
  );
  const text = summary(needs, idle, allowed);
  process.stdout.write(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  const found = problems(needs, idle, allowed);
  for (const problem of found) process.stdout.write(`::error::${problem}\n`);
  if (found.length > 0) process.exit(1);
  process.stdout.write("Every job did its work and passed, or didn't need to.\n");
}
