import { describe, expect, it } from "vitest";
import { verdict } from "./await-shards.ts";

const shard = (index: number, conclusion: string | null = "success", browser = "chromium") => ({
  name: `e2e (${browser}) ${index}/4`,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
});
const check = (...jobs: ReturnType<typeof shard>[]) => verdict(jobs, "e2e (chromium)", 4);

describe("verdict", () => {
  it("passes once every other shard has passed", () => {
    expect(check(shard(2), shard(3), shard(4))).toBe("passed");
  });

  it.each(["failure", "cancelled", "skipped", "timed_out", "neutral"])(
    "fails when a shard ends as %s, even while others still run",
    (conclusion) => {
      expect(check(shard(2), shard(3, conclusion), shard(4, null))).toBe("failed");
    },
  );

  it("waits for a shard that's running or missing", () => {
    expect(check(shard(2), shard(3), shard(4, null))).toBe("waiting");
    expect(check(shard(2), shard(3))).toBe("waiting");
    expect(check()).toBe("waiting");
  });

  it("ignores other browsers' shards", () => {
    expect(check(shard(2), shard(3), shard(4), shard(2, "failure", "webkit"))).toBe("passed");
    expect(check(shard(2), shard(3), shard(4, "success", "webkit"))).toBe("waiting");
  });
});
