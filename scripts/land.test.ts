import { describe, expect, it } from "vitest";
import type { Gh } from "./gh.ts";
import { type CheckRun, land, refusal, type Tools, verdict } from "./land.ts";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const ME = "Karthik-beta";

const check = (name: string, conclusion: string | null = "success", id = 1): CheckRun => ({
  id,
  name,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  app: { id: 15368 },
});
const GREEN = [check("ci-ok"), check("commitlint")];

const open = {
  title: "fix: a thing",
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefOid: OLD,
  mergeable: "MERGEABLE" as "MERGEABLE" | "CONFLICTING" | "UNKNOWN",
  author: { login: ME },
};

/**
 * A GitHub with pull requests that `gh` can read, update and merge. `checks` gives each commit's
 * check runs, one list per time they're read, and the last list from then on.
 */
function fake({
  login = ME,
  pulls = { 1: open } as Record<number, Partial<typeof open>>,
  behind = 0,
  checks = { [OLD]: [GREEN], [NEW]: [GREEN] } as Record<string, CheckRun[][]>,
  onChecks = (_pulls: Record<string, typeof open>) => {},
} = {}) {
  const state = Object.fromEntries(
    Object.entries(pulls).map(([number, pull]) => [number, { ...open, ...pull }]),
  );
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push([...args]);
    const [group, command, number = ""] = args;
    const pull = state[number];
    if (group === "api" && command === "user") return `${login}\n`;
    if (group === "api" && command?.includes("/compare/main...")) return `${behind}\n`;
    if (group === "api" && command?.includes("/check-runs")) {
      onChecks(state);
      const lists = checks[/commits\/(\w+)\//.exec(command)?.[1] ?? ""] ?? [[]];
      return JSON.stringify({ check_runs: lists.length > 1 ? lists.shift() : lists[0] });
    }
    if (group !== "pr" || !pull) throw new Error(`Unexpected: gh ${args.join(" ")}`);
    if (command === "view") return JSON.stringify(pull);
    if (command === "update-branch") pull.headRefOid = NEW;
    else if (command === "merge") {
      if (args[args.indexOf("--match-head-commit") + 1] !== pull.headRefOid) {
        throw new Error("Head branch was modified");
      }
      pull.state = "MERGED";
    } else throw new Error(`Unexpected: gh ${args.join(" ")}`);
    return "";
  };
  const tools: Tools = { gh, wait: async () => {}, log: () => {} };
  return { tools, calls, merges: () => calls.filter(([, command]) => command === "merge") };
}

describe("land", () => {
  it("squash-merges the exact commit that was tested, with the linted title", async () => {
    const { tools, merges } = fake();
    await land(tools, [1]);
    expect(merges()).toEqual([
      [
        ...["pr", "merge", "1", "--repo", "Karthik-beta/Blinkql", "--squash"],
        ...["--match-head-commit", OLD, "--subject", "fix: a thing (#1)"],
      ],
    ]);
  });

  it("updates a branch that is behind, and waits for the checks on the new commit", async () => {
    const waiting = [check("ci-ok", null), check("commitlint")];
    const { tools, calls, merges } = fake({
      behind: 2,
      checks: { [OLD]: [GREEN], [NEW]: [[], waiting, GREEN] },
    });
    await land(tools, [1]);
    expect(calls.filter(([, path]) => path?.includes(`${OLD}/check-runs`))).toEqual([]);
    expect(calls.filter(([, path]) => path?.includes(`${NEW}/check-runs`))).toHaveLength(3);
    expect(merges()[0]).toContain(NEW);
  });

  it("never merges a red pull request, and stops there", async () => {
    const red = [check("ci-ok", "failure"), check("commitlint")];
    const { tools, merges } = fake({ pulls: { 1: {}, 2: {} }, checks: { [OLD]: [red] } });
    await expect(land(tools, [1, 2])).rejects.toThrow(
      "#1 wasn't merged: ci-ok failed. Run: pnpm explain 1\nNot tried: #2",
    );
    expect(merges()).toEqual([]);
  });

  it("stops at a conflict, but keeps what it already merged", async () => {
    const { tools, merges } = fake({ pulls: { 1: {}, 2: { mergeable: "CONFLICTING" }, 3: {} } });
    await expect(land(tools, [1, 2, 3])).rejects.toThrow(/#2 .*conflicts with main\nNot tried: #3/);
    expect(merges().map(([, , number]) => number)).toEqual(["1"]);
  });

  it("doesn't merge if someone pushes while the checks run", async () => {
    const { tools, merges } = fake({
      onChecks: (pulls) => {
        if (pulls[1]) pulls[1].headRefOid = NEW;
      },
    });
    await expect(land(tools, [1])).rejects.toThrow("someone pushed to it");
    expect(merges()).toEqual([]);
  });

  it("gives up when the checks never finish or GitHub can't say if it conflicts", async () => {
    const never = fake({ checks: {} });
    await expect(land(never.tools, [1])).rejects.toThrow("the checks haven't finished");
    const unknown = fake({ pulls: { 1: { mergeable: "UNKNOWN" } } });
    await expect(land(unknown.tools, [1])).rejects.toThrow("whether it conflicts");
    expect([...never.merges(), ...unknown.merges()]).toEqual([]);
  });

  it("only works for the maintainer, on their own pull requests", async () => {
    const stranger = fake({ login: "someone" });
    await expect(land(stranger.tools, [1])).rejects.toThrow("Only Karthik-beta can land");
    const theirs = fake({ pulls: { 1: { author: { login: "someone" } } } });
    await expect(land(theirs.tools, [1])).rejects.toThrow("someone wrote it");
    expect([...stranger.merges(), ...theirs.merges()]).toEqual([]);
  });

  it("never asks for auto-merge, admin rights or a branch's deletion", async () => {
    const { tools, calls } = fake({ behind: 1 });
    await land(tools, [1]);
    for (const flag of ["--auto", "--admin", "--delete-branch", "-d"]) {
      expect(calls.flat()).not.toContain(flag);
    }
  });
});

describe("refusal", () => {
  it("refuses anything that isn't an open, ready pull request into main", () => {
    expect(refusal(open, ME)).toBeUndefined();
    expect(refusal({ ...open, state: "MERGED" }, ME)).toBe("it's merged");
    expect(refusal({ ...open, isDraft: true }, ME)).toBe("it's a draft");
    expect(refusal({ ...open, baseRefName: "ci/x" }, ME)).toContain("ci/x");
  });
});

describe("verdict", () => {
  const state = (...checks: CheckRun[]) => verdict(checks).state;

  it("needs both required checks to pass", () => {
    expect(state(...GREEN)).toBe("green");
    expect(state(check("ci-ok"))).toBe("waiting");
    expect(state(check("ci-ok"), check("commitlint", null))).toBe("waiting");
    expect(state(check("ci-ok", "skipped"), check("commitlint"))).toBe("red");
    expect(state(check("ci-ok"), check("commitlint", "cancelled"))).toBe("red");
  });

  it("goes by the newest run of each check", () => {
    expect(state(check("commitlint", "success", 3), ...GREEN, check("ci-ok", "failure", 2))).toBe(
      "red",
    );
    expect(state(check("ci-ok", "failure", 1), check("ci-ok", null, 2))).toBe("waiting");
  });

  it("stops at any failed check, required or not", () => {
    expect(verdict([...GREEN, check("analyze", "failure")])).toEqual({
      state: "red",
      why: "analyze",
    });
    expect(state(...GREEN, check("preview", "cancelled"))).toBe("green");
  });

  it("believes only GitHub Actions", () => {
    expect(state({ ...check("ci-ok"), app: { id: 1 } }, check("commitlint"))).toBe("waiting");
  });
});
