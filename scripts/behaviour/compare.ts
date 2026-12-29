// Compares what two builds answered for the same queries, and decides whether that passes.
import { cleanLine } from "../ci-report.ts";
import type { Case, Kind } from "./cases.ts";

/** What a build did with a query. Values are the app's own text, never JavaScript numbers. */
export interface Answer {
  kind: Kind;
  /** Whether it asked before running. */
  asks: boolean;
  /** The SQL it sent to the engine. */
  sent: string;
  columns: string[];
  types: string[];
  rowCount: number;
  /** As the results table holds them: null is NULL. Only the rows it rendered. */
  rows: (string | null)[][];
  error: string | null;
  csv: string | null;
  json: string | null;
}

/** `failed` says why the harness got no answer, which is never the same as no change. */
export type Answers = Record<string, Answer | { failed: string }>;

export interface Difference {
  field: keyof Answer;
  old: string;
  new: string;
}

export interface Change {
  id: string;
  /** Moved between read and write, or stopped asking. */
  safety: boolean;
  differs: Difference[];
  sql: string;
}

export interface Result {
  queries: number;
  changes: Change[];
  notComparable: { id: string; why: string }[];
  /** Answers that contradict what the query set expects, changed or not. */
  unexpected: { id: string; why: string }[];
}

/** Whether the query itself puts its rows in order: an ORDER BY outside brackets and text. */
export function isOrdered(sql: string): boolean {
  let code = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  for (let before = ""; before !== code; ) {
    before = code;
    code = code.replace(/\([^()]*\)/g, " ");
  }
  return /\border\s+by\b/i.test(code);
}

/** The records of a CSV file. A quoted field can hold line breaks. */
export const csvRecords = (csv: string): string[] => csv.match(/(?:"(?:[^"]|"")*"|[^"\n])+/g) ?? [];

/** An answer whose unordered rows are sorted, so their order can't count as a change. */
export function normalise(answer: Answer, ordered: boolean): Answer {
  if (ordered) return answer;
  const [header, ...records] = csvRecords(answer.csv ?? "");
  const lines = (answer.json ?? "").split("\n").map((line) => line.trim().replace(/,$/, ""));
  return {
    ...answer,
    // Part of an unordered result could be any part of it.
    rows:
      answer.rows.length === answer.rowCount
        ? [...answer.rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
        : [],
    csv: answer.csv === null ? null : [header, ...records.sort()].join("\n"),
    json: answer.json === null ? null : lines.sort().join("\n"),
  };
}

const CLIP = 200;

/** The part of two values where they first differ. JSON keeps NULL, "NULL" and "" apart. */
function excerpt(old: unknown, now: unknown): [string, string] {
  const [a, b] = [JSON.stringify(old), JSON.stringify(now)];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 40);
  const cut = (text: string) =>
    `${from > 0 ? "…" : ""}${text.slice(from, from + CLIP)}${text.length > from + CLIP ? "…" : ""}`;
  return [cut(a), cut(b)];
}

const FIELDS = [
  ...["kind", "asks", "sent", "columns", "types"],
  ...["rowCount", "rows", "error", "csv", "json"],
] as (keyof Answer)[];

export function compare(cases: readonly Case[], base: Answers, head: Answers): Result {
  const result: Result = { queries: cases.length, changes: [], notComparable: [], unexpected: [] };
  for (const { id, tabs, expects } of cases) {
    const sql = tabs.at(-1)?.sql ?? "";
    const [old, now] = [base[id], head[id]];
    if (now && !("failed" in now)) {
      const contradicted = [
        ...(expects?.kind && expects.kind !== now.kind ? [`ran as a ${now.kind}`] : []),
        ...(expects?.asks !== undefined && expects.asks !== now.asks
          ? [now.asks ? "asked first" : "ran without asking"]
          : []),
      ];
      if (contradicted.length > 0) {
        result.unexpected.push({ id, why: contradicted.join(" and ") });
      }
    }
    if (!old || !now || "failed" in old || "failed" in now) {
      const why = (answer: Answers[string] | undefined, build: string) =>
        answer && !("failed" in answer)
          ? []
          : [`${build}: ${answer ? answer.failed : "didn't run"}`];
      result.notComparable.push({ id, why: [...why(old, "main"), ...why(now, "PR")].join("; ") });
      continue;
    }
    const ordered = isOrdered(sql);
    const [before, after] = [normalise(old, ordered), normalise(now, ordered)];
    const differs = FIELDS.flatMap((field): Difference[] => {
      if (JSON.stringify(before[field]) === JSON.stringify(after[field])) return [];
      const [was, is] = excerpt(before[field], after[field]);
      return [{ field, old: was, new: is }];
    });
    if (differs.length === 0) continue;
    const safety = old.kind !== now.kind || (old.asks && !now.asks);
    result.changes.push({ id, safety, differs, sql });
  }
  result.changes.sort((a, b) => Number(b.safety) - Number(a.safety));
  return result;
}

export interface Intent {
  patterns: string[];
  reason: string;
}

/** The changes a pull request's Summary says are meant: `Intended query changes (ids): reason`. */
export function intended(body: string): Intent[] {
  const text = body.replace(/\r/g, "").replace(/<!--[\s\S]*?(-->|$)/g, "");
  const summary = /^## Summary$([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(text)?.[1] ?? "";
  return [
    ...summary.matchAll(/^[ \t]*(?:[-*] )?Intended query changes \(([^)\n]+)\):[ \t]*(\S.*)$/gim),
  ].map(([, ids = "", reason = ""]) => ({
    patterns: ids.split(",").map((id) => id.trim()),
    reason: reason.trim(),
  }));
}

const listed = (id: string, intents: readonly Intent[]) =>
  intents.some(({ patterns }) =>
    patterns.some((pattern) =>
      pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : id === pattern,
    ),
  );

/** Why the check fails, one line each. */
export function problems(
  cases: readonly Case[],
  head: Answers,
  result: Result,
  intents: readonly Intent[],
): string[] {
  const covered = ({ id, differs }: Change) => {
    const expects = cases.find((one) => one.id === id)?.expects;
    const now = head[id];
    if (!now || "failed" in now) return false;
    return differs.every(({ field }) => {
      if (field === "kind") return expects?.kind === now.kind;
      if (field === "asks") return now.asks || expects?.asks === false;
      return true;
    });
  };
  return [
    ...result.changes
      .filter((change) => change.safety && !covered(change))
      .map(({ id }) => `${id}: a safety change that the query set doesn't expect`),
    ...result.unexpected.map(({ id, why }) => `${id}: ${why}, which the query set says is wrong`),
    ...result.changes
      // A covered safety change is stated in the query set, so it needs no line in the Summary.
      .filter((change) => !listed(change.id, intents))
      .filter((change) => change.differs.some(({ field }) => field !== "kind" && field !== "asks"))
      .map(({ id }) => `${id}: changed, and the Summary doesn't say it was meant to`),
    ...result.notComparable
      .filter(({ id }) => !listed(id, intents))
      .map(({ id, why }) => `${id}: not comparable (${why})`),
  ];
}

export const MAX_SHOWN = 30;
const command = (id: string) => `pnpm behaviour --only ${id}`;
/** One line of untrusted text as Markdown code. */
const code = (text: string) => `\`${cleanLine(text).replaceAll("`", "'")}\``;

export function headline({ queries, changes, notComparable }: Result): string {
  const compared = queries - notComparable.length;
  if (compared === 0) return `Not comparable: none of ${queries} queries ran in both builds.`;
  return `${queries} queries: ${compared} compared, ${changes.length} changed, ${notComparable.length} not comparable.`;
}

export function markdown(result: Result, failed: readonly string[]): string {
  const lines = ["## Query behaviour", "", headline(result), ""];
  if (failed.length > 0) {
    lines.push("Fails because:", "", ...failed.slice(0, MAX_SHOWN).map((f) => `- ${code(f)}`), "");
  }
  for (const { id, safety, differs, sql } of result.changes.slice(0, MAX_SHOWN)) {
    lines.push(`### ${safety ? "SAFETY: " : ""}${code(id)}`, "", `- query: ${code(sql)}`);
    for (const { field, old, new: now } of differs) {
      lines.push(`- ${field}: ${code(old)} is now ${code(now)}`);
    }
    lines.push(`- reproduce: ${code(command(id))}`, "");
  }
  const left = result.changes.length - MAX_SHOWN;
  if (left > 0) lines.push(`${left} more changes are in the artifact.`, "");
  return `${lines.join("\n")}\n`;
}

/** The `behaviour` section of the report for agents: short enough to pass between jobs. */
export function section(result: Result, failed: readonly string[]) {
  return {
    summary: headline(result),
    failed: failed.slice(0, 10).map(cleanLine),
    changes: result.changes.slice(0, 10).map(({ id, safety, differs }) => ({
      id,
      safety,
      differs: differs
        .slice(0, 4)
        .map(({ field, old, new: now }) => ({ field, old: cleanLine(old), new: cleanLine(now) })),
      reproduce: command(id),
    })),
  };
}
