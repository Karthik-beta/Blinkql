// The last job of CI. Passes only if every other job passed, or was skipped and is listed in SKIP.
// GitHub counts a skipped check as passed, so a skip that nobody planned has to fail here.
//
//   NEEDS='{"checks":{"result":"success"}}' SKIP=bench-comparison node scripts/ci-ok.ts

/** The workflow's `needs` context: each job's result. */
type Needs = Record<string, { result: string }>;

/** What stops the run from passing, one line for each job. */
export function problems(needs: Needs, skippable: readonly string[]): string[] {
  const jobs = Object.entries(needs);
  if (jobs.length === 0) return ["There are no results"];
  return jobs
    .filter(([job, { result }]) =>
      result === "skipped" ? !skippable.includes(job) : result !== "success",
    )
    .map(([job, { result }]) => `${job}: ${result}`);
}

if (import.meta.main) {
  const { NEEDS = "{}", SKIP = "" } = process.env;
  const found = problems(JSON.parse(NEEDS) as Needs, SKIP.split(" "));
  for (const problem of found) process.stdout.write(`::error::${problem}\n`);
  if (found.length > 0) process.exit(1);
  process.stdout.write("Every job passed, or was skipped as planned.\n");
}
