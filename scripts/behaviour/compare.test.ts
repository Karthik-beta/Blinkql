import { describe, expect, it } from "vitest";
import type { Case } from "./cases.ts";
import {
  type Answer,
  compare,
  csvRecords,
  headline,
  intended,
  isOrdered,
  markdown,
  problems,
} from "./compare.ts";

const answer = (changes: Partial<Answer> = {}): Answer => ({
  kind: "read",
  asks: false,
  sent: "SELECT a FROM t",
  columns: ["a"],
  types: ["Int64"],
  rowCount: 2,
  rows: [["1"], ["2"]],
  error: null,
  csv: "a\n1\n2\n",
  json: '[\n\t{"a":1},\n\t{"a":2}\n]\n',
  ...changes,
});
const reads: Case = { id: "types/a", tabs: [{ name: "a", sql: "SELECT a FROM t" }] };
const check = (base: Answer, head: Answer, one: Case = reads, body = "") => {
  const answers = { [one.id]: head };
  const result = compare([one], { [one.id]: base }, answers);
  return { result, failed: problems([one], answers, result, intended(body)) };
};
const meant = "## Summary\n\nIntended query changes (types/*): DuckDB update\n\n## AI assistance\n";

describe("isOrdered", () => {
  it.each([
    ["SELECT 1 ORDER BY 1", true],
    ["SELECT sum(a) OVER (ORDER BY b) FROM t", false],
    ["SELECT 'ORDER BY' -- ORDER BY\n", false],
    ["SELECT (1) AS a FROM (SELECT 1) ORDER\nBY ALL", true],
  ])("%s", (sql, ordered) => {
    expect(isOrdered(sql)).toBe(ordered);
  });
});

it("keeps a quoted line break inside its CSV record", () => {
  expect(csvRecords('a,b\n"x\ny",""\n,1\n')).toEqual(["a,b", '"x\ny",""', ",1"]);
});

describe("compare", () => {
  it("ignores the order of rows only when the query has no ORDER BY", () => {
    const turned = answer({
      rows: [["2"], ["1"]],
      csv: "a\n2\n1\n",
      json: '[\n\t{"a":2},\n\t{"a":1}\n]\n',
    });
    expect(check(answer(), turned).result.changes).toEqual([]);
    const ordered = { ...reads, tabs: [{ name: "a", sql: "SELECT a FROM t ORDER BY a" }] };
    expect(check(answer(), turned, ordered).failed).toHaveLength(1);
  });

  it.each([
    [null, ""],
    [null, "NULL"],
    ["0", "-0.0"],
    ["9007199254740992", "9007199254740993"],
  ])("tells %j from %j", (old, now) => {
    const one = (value: string | null) => answer({ rowCount: 1, rows: [[value]] });
    expect(check(one(old), one(now)).result.changes[0]?.differs).toMatchObject([{ field: "rows" }]);
  });

  it("fails a change unless the Summary says it was meant", () => {
    const head = answer({ types: ["Float64"] });
    expect(check(answer(), head).failed).toEqual([
      "types/a: changed, and the Summary doesn't say it was meant to",
    ]);
    expect(check(answer(), head, reads, meant).failed).toEqual([]);
  });

  it.each([
    ["moved to a write", answer(), answer({ kind: "write" })],
    ["stopped asking", answer({ asks: true }), answer()],
  ])("fails a query that %s, whatever the Summary says", (_, base, head) => {
    const { result, failed } = check(base, head, reads, meant);
    expect(result.changes[0]?.safety).toBe(true);
    expect(failed).toEqual(["types/a: a safety change that the query set doesn't expect"]);
  });

  it("passes a safety change that the query set expects, and fails one it contradicts", () => {
    const expects = { ...reads, expects: { asks: false, kind: "read" as const } };
    expect(check(answer({ asks: true }), answer(), expects).failed).toEqual([]);
    // Unchanged, but wrong: main's answer isn't taken as correct.
    const wrong = answer({ kind: "write" });
    expect(check(wrong, wrong, expects).failed).toEqual([
      "types/a: ran as a write, which the query set says is wrong",
    ]);
  });

  it("never reports a query that one build couldn't run as unchanged", () => {
    const result = compare([reads], { "types/a": { failed: "Timeout" } }, { "types/a": answer() });
    expect(headline(result)).toBe("Not comparable: none of 1 queries ran in both builds.");
    expect(problems([reads], {}, result, [])).toEqual(["types/a: not comparable (main: Timeout)"]);
  });
});

it("reads intended changes from the Summary only, and needs a reason", () => {
  expect(intended(meant)).toEqual([{ patterns: ["types/*"], reason: "DuckDB update" }]);
  expect(intended("## Summary\n\nIntended query changes (types/a):\n")).toEqual([]);
  expect(intended("## Summary\n<!-- Intended query changes (*): no -->\n")).toEqual([]);
  expect(intended("## Summary\n\n## Checklist\nIntended query changes (*): no\n")).toEqual([]);
});

it("keeps a value from closing its code span in the summary", () => {
  const { result, failed } = check(answer(), answer({ error: "`</details>\n## x" }));
  expect(markdown(result, failed)).toContain("'</details>");
  expect(markdown(result, failed)).not.toContain("\n## x");
});
