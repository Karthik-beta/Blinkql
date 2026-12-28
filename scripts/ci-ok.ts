// The last job of CI. Passes only if every other job passed, or was skipped because the plan job
// said it may be. GitHub counts a skipped check as passed, so a skip has to be explained here.
//
//   NEEDS='{"plan":{"result":"success","outputs":{"skip":""}}}' node scripts/ci-ok.ts

/** The workflow's `needs` context: each job's result, and the plan job's outputs. */
type Needs = Record<string, { result: string; outputs: Record<string, string> }>;

/** What stops the run from passing, one line for each job. */
export function problems(needs: Needs): string[] {
  const plan = needs.plan;
  // A failed plan explains nothing, whatever it wrote before it failed.
  const skippable = plan?.result === "success" ? (plan.outputs.skip ?? "").split(" ") : [];
  const found = Object.entries(needs)
    .filter(([job, { result }]) =>
      result === "skipped" ? !skippable.includes(job) : result !== "success",
    )
    .map(([job, { result }]) =>
      result === "skipped" ? `${job} was skipped, but the plan didn't say so` : `${job}: ${result}`,
    );
  return plan ? found : ["The plan job is missing", ...found];
}

if (import.meta.main) {
  const found = problems(JSON.parse(process.env.NEEDS ?? "{}") as Needs);
  for (const problem of found) process.stdout.write(`::error::${problem}\n`);
  if (found.length > 0) process.exit(1);
  process.stdout.write("Every job passed, or was skipped as planned.\n");
}
