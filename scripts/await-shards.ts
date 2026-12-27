// Waits for the other end-to-end shards of one browser, and fails unless every one of them passes.
// The first shard runs it last, so its job, which has the required check's name, stands for all of
// them. A job with `needs:` would do the same, but only after queueing for a runner a second time.
//
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo GITHUB_RUN_ID=1 \
//     node scripts/await-shards.ts "e2e (chromium)" 4
import { setTimeout as sleep } from "node:timers/promises";

type Job = { name: string; status: string; conclusion: string | null };

/** Whether shards 2 to `count` of `check` all passed, or one didn't, or it's too early to say. */
export function verdict(jobs: readonly Job[], check: string, count: number) {
  const shards = Array.from({ length: count - 1 }, (_, i) =>
    jobs.find(({ name }) => name === `${check} ${i + 2}/${count}`),
  );
  if (shards.some((job) => job?.status === "completed" && job.conclusion !== "success"))
    return "failed";
  return shards.every((job) => job?.status === "completed") ? "passed" : "waiting";
}

if (import.meta.main) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const [check, total] = process.argv.slice(2);
  const count = Number(total);
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !GITHUB_RUN_ID || !check || !(count > 1)) {
    console.error("Needs GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, a check and a count.");
    process.exit(2);
  }
  const url = `https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100`;
  // The job's own timeout ends the wait, and a job that times out doesn't pass.
  while (true) {
    let state = "waiting";
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      state = verdict(((await response.json()) as { jobs: Job[] }).jobs, check, count);
    } catch (error) {
      process.stdout.write(`Trying again: ${error}\n`);
    }
    if (state === "failed") {
      console.error(`Another shard of ${check} didn't pass. Its own job shows why.`);
      process.exit(1);
    }
    if (state === "passed") break;
    await sleep(10_000);
  }
  process.stdout.write(`Every shard of ${check} passed.\n`);
}
