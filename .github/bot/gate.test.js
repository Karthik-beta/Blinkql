// Pull requests are named after the real ones they're based on. The people are made up.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { config } from "./config.js";
import { problems, summary, toFacts } from "./gate.js";

const settings = { ...config, team: ["owner"] };
const NOW = Date.parse("2026-12-24T00:00:00Z");
const BODY = `## Summary

<!-- Closes #999 is only a hint here. -->
Closes #320

## AI assistance

- [ ] None
- [x] Used: <!-- which tool --> a coding agent drafted the tests

## How I checked it

Ran the template on web_events and compared the counts by hand.

## Benchmark results

|  |  |

## Screenshots
`;
const user = (login) => ({ __typename: "User", login });
const issue = (number, comments = []) => ({
  number,
  comments: { nodes: comments.map((c, i) => ({ databaseId: i, ...c })) },
});
const claim = (login, createdAt) => ({ author: user(login), createdAt, body: "/claim" });

/** GitHub's answer for a pull request, with some of it changed. */
const answer = (pull = {}, others = []) => ({
  pullRequest: {
    ...{ number: 334, title: "feat: add new vs returning customers by month", body: BODY },
    ...{ headRefName: "feat/new-vs-returning-customers", isCrossRepository: true },
    author: user("newcomer"),
    labels: { nodes: (pull.labels ?? []).map((name) => ({ name })) },
    files: {
      nodes: (pull.files ?? ["src/features/templates/library/a.ts"]).map((path) => ({ path })),
    },
    closingIssuesReferences: { nodes: pull.issues ?? [issue(320)] },
    ...pull.set,
  },
  pullRequests: { nodes: others },
});
const check = (pull, others) => problems(toFacts(answer(pull, others)), NOW, settings);
const withBody = (from, to) => check({ set: { body: BODY.replace(from, to) } });

it("has nothing to say about a complete description (#334)", () => {
  expect(check()).toEqual([]);
});

it("reports everything at once", () => {
  const set = { title: "fix: a thing", body: "" };
  expect(check({ set, files: ["src/app/App.tsx"] })).toHaveLength(5);
});

describe("checking your own work", () => {
  const duck = `> ${config.gate.duck}\n\n`;

  it("waits for the author to send the duck away", () => {
    expect(check({ set: { body: duck + BODY } })).toEqual([expect.stringContaining("duck")]);
  });

  it("needs a few words on what was tried", () => {
    const words = "Ran the template on web_events and compared the counts by hand.";
    for (const instead of ["", "<!-- What did you try? -->", "works"]) {
      expect(withBody(words, instead)).toEqual([expect.stringContaining("How I checked it")]);
    }
  });

  it("asks nothing of the team, or about notes alone", () => {
    const body = duck + BODY.replace(/## How I checked it[^#]*/, "");
    expect(check({ set: { body, author: user("owner") } })).toEqual([]);
    expect(check({ set: { body }, files: ["README.md"] })).toEqual([
      expect.stringContaining("duck"),
    ]);
  });

  it("asks for no promise to have read every line", () => {
    expect(readFileSync(".github/pull_request_template.md", "utf8")).not.toMatch(/every line/i);
    expect(check({ set: { body: "" } }).join()).not.toMatch(/every line/i);
  });

  it("puts the duck and the question in the template", () => {
    const template = readFileSync(".github/pull_request_template.md", "utf8");
    expect(template).toContain(config.gate.duck);
    expect(template).toContain("## How I checked it");
  });
});

describe("the description", () => {
  it("needs an issue or a reason", () => {
    expect(withBody("Closes #320", "Closes #")).toEqual([
      expect.stringContaining("Link the issue"),
    ]);
    expect(withBody("Closes #320", "No issue: found while reading the code")).toEqual([]);
    expect(withBody("Closes #320", "No issue: n/a")).toHaveLength(1);
  });

  it("needs the AI assistance section filled in", () => {
    expect(withBody("a coding agent drafted the tests", "")).toEqual([
      expect.stringContaining("tick `None`"),
    ]);
    expect(withBody("- [ ] None", "- [x] None")).toEqual([]);
  });
});

describe("the type of change", () => {
  const typed = (title, files, body = BODY) => check({ set: { title, body }, files });

  it("needs a test for a fix", () => {
    expect(typed("fix: x", ["src/a.ts"])).toEqual([expect.stringContaining("A fix needs a test")]);
    expect(typed("fix(app)!: x", ["src/a.ts", "src/a.test.ts"])).toEqual([]);
    expect(typed("fix: x", ["e2e/landing.tests.ts"])).toEqual([]);
    expect(typed("fix: x", ["src/a.ts"], `${BODY}\nNo test: only a comment changed`)).toEqual([]);
  });

  it("needs numbers for a perf change", () => {
    expect(typed("perf: x", ["src/a.ts"])).toHaveLength(1);
    const measured = BODY.replace("|  |  |", "| 120 ms | 80 ms |");
    expect(typed("perf: x", ["src/a.ts"], measured)).toEqual([]);
  });

  it("needs a picture when something may look different", () => {
    expect(typed("feat: x", ["src/app/App.tsx"])).toHaveLength(1);
    expect(typed("feat: x", ["src/app/App.test.tsx"])).toEqual([]);
    expect(typed("refactor: x", ["src/app/App.tsx"])).toEqual([]);
    const shown = `${BODY}\n![after](https://example.com/a.png)`;
    expect(typed("feat: x", ["src/app/App.tsx"], shown)).toEqual([]);
  });
});

describe("the maintainer's own pull request", () => {
  const mine = { set: { author: user("owner") } };
  const theirs = {
    ...{ number: 335, author: user("newcomer") },
    closingIssuesReferences: { nodes: [{ number: 320 }] },
  };

  it("mustn't overtake someone's open pull request for the same issue (#335)", () => {
    expect(check(mine, [theirs])).toEqual([expect.stringContaining("#335 by `newcomer`")]);
    expect(check({}, [theirs])).toEqual([]);
    expect(check(mine, [{ ...theirs, author: user("owner") }])).toEqual([]);
    const bot = { __typename: "Bot", login: "dependabot" };
    expect(check(mine, [{ ...theirs, author: bot }])).toEqual([]);
  });

  it("mustn't overtake a claim, until it runs out", () => {
    const claimed = (date) => check({ ...mine, issues: [issue(320, [claim("newcomer", date)])] });
    expect(claimed("2026-12-20T00:00:00Z")).toEqual([
      expect.stringContaining("`newcomer` has claimed #320 until 2026-12-27"),
    ]);
    expect(claimed("2026-12-16T00:00:00Z")).toEqual([]);
  });
});

it("leaves Dependabot and release-please alone, but not a fork that copies the branch name", () => {
  const empty = { body: "" };
  const dependabot = { ...empty, author: { __typename: "Bot", login: "dependabot" } };
  expect(check({ set: dependabot })).toEqual([]);
  const headRefName = "release-please--branches--main--components--blinkql";
  const release = { ...empty, author: user("owner"), headRefName };
  expect(check({ set: { ...release, isCrossRepository: false } })).toEqual([]);
  expect(check({ set: release })).not.toEqual([]);
  const batch = { ...empty, author: user("owner"), headRefName: "batch/1-2" };
  expect(check({ set: { ...batch, isCrossRepository: false } })).toEqual([]);
  expect(check({ set: batch })).not.toEqual([]);
});

it("can be skipped by a label, with a written reason", () => {
  const labels = ["gate:skip"];
  expect(check({ labels, set: { body: "" } })).toEqual([expect.stringContaining("Gate skipped:")]);
  const body = "Gate skipped: this only restores yesterday's file";
  expect(check({ labels, set: { body } })).toEqual([]);
});

it("puts nothing from the pull request in the summary", () => {
  const title = "fix: `$(id)` <img src=x onerror=alert(1)> @everyone ::error::x";
  const text = summary(check({ set: { title, body: "", headRefName: title } }), true);
  for (const part of ["$(id)", "<img", "@everyone", "::error"]) expect(text).not.toContain(part);
  expect(text).toContain("Before a review");
  expect(summary([], true)).toContain("everything a reviewer needs");
});
