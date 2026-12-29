import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

/** What `pr-title.yml` runs. */
const passes = (title: string, author: string) =>
  spawnSync(process.execPath, ["node_modules/@commitlint/cli/cli.js"], {
    input: title,
    env: { ...process.env, PR_AUTHOR: author },
  }).status === 0;

// The title of #312, 119 characters.
const long =
  "ci(deps): bump googleapis/release-please-action from 5.0.3 to 5.0.4 in the actions-minor-patch group across 1 directory";

it("lets Dependabot's own titles be long, and nobody else's", () => {
  expect(passes(long, "dependabot[bot]")).toBe(true);
  expect(passes(long, "someone")).toBe(false);
  expect(passes("Bump things", "dependabot[bot]")).toBe(false);
}, 30_000);
