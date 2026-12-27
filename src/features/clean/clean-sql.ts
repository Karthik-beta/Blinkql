// "Clean up": tidies one column of a result by adding a step to the query behind it. The steps are
// a chain of named subqueries, step_0 being the query as it was, so each can be read, changed or
// removed in the editor, and all of them run again with the query.
import type { StatsKind } from "@/features/catalog/column-stats";
import { nameKey, quoteString, sqlName } from "@/features/catalog/formats";
import { withoutFinalSemicolon } from "@/features/charts/chart-sql";
import { sqlLiteral } from "@/features/editor/params";

export type LetterCase = "upper" | "lower" | "words";
/** How a date is written: 2026-12-31, 31/12/2026 or 12/31/2026. */
export type DateOrder = "year" | "day" | "month";
export type TargetType = "DOUBLE" | "BIGINT" | "DATE" | "TIMESTAMP" | "BOOLEAN" | "VARCHAR";

export type CleanUp =
  | { kind: "trim" }
  | { kind: "case"; to: LetterCase }
  | { kind: "fill"; value: string }
  | { kind: "split"; at: string; parts: number }
  | { kind: "type"; to: TargetType; dateOrder: DateOrder }
  | { kind: "duplicates"; same: "column" | "row" };

export type CleanUpKind = CleanUp["kind"];

/** A column of the result, `kind` being what its type holds. */
export type CleanColumn = { name: string; kind: StatsKind };

export const cleanUps: readonly {
  kind: CleanUpKind;
  label: string;
  /** The columns it works on; every kind if left out. */
  columns?: readonly StatsKind[];
}[] = [
  { kind: "trim", label: "Trim spaces", columns: ["text"] },
  { kind: "case", label: "Change case", columns: ["text"] },
  { kind: "fill", label: "Fill blanks", columns: ["text", "number", "temporal", "boolean"] },
  { kind: "split", label: "Split into columns", columns: ["text"] },
  { kind: "type", label: "Change type" },
  { kind: "duplicates", label: "Remove duplicate rows" },
];

export const targetTypes: readonly { type: TargetType; label: string }[] = [
  { type: "DOUBLE", label: "Number" },
  { type: "BIGINT", label: "Whole number (rounds decimals)" },
  { type: "DATE", label: "Date" },
  { type: "TIMESTAMP", label: "Date and time" },
  { type: "BOOLEAN", label: "True or false" },
  { type: "VARCHAR", label: "Text" },
];

export const MAX_PARTS = 20;

/** The condition that `column` is blank: NULL, or for text also empty or only spaces. */
function isBlank({ name, kind }: CleanColumn): string {
  return kind === "text" ? `coalesce(trim(${sqlName(name)}), '') = ''` : `${sqlName(name)} IS NULL`;
}

/** `column` as `to`, NULL where a value can't be converted. */
function converted(column: CleanColumn, to: TargetType, dateOrder: DateOrder): string {
  const name = sqlName(column.name);
  if (to === "VARCHAR") return `CAST(${name} AS VARCHAR)`;
  if (to !== "DATE" || column.kind !== "text" || dateOrder === "year") {
    return `TRY_CAST(${name} AS ${to})`;
  }
  // Two-digit years come first, as %Y would read 26 as the year 26.
  const [year2, year4] = dateOrder === "day" ? ["%d/%m/%y", "%d/%m/%Y"] : ["%m/%d/%y", "%m/%d/%Y"];
  return `CAST(try_strptime(translate(${name}, '-.', '//'), ['${year2}', '${year4}']) AS DATE)`;
}

function fillValue(column: CleanColumn, value: string): string {
  if (!value.trim()) throw new Error("Type a value to fill the blanks with.");
  switch (column.kind) {
    case "number": {
      const literal = sqlLiteral(value);
      if (literal.startsWith("'")) throw new Error(`${column.name} needs a number.`);
      return literal;
    }
    case "temporal":
      return `DATE ${quoteString(value)}`;
    case "boolean":
      return value === "true" ? "true" : "false";
    default:
      return quoteString(value);
  }
}

/** What `cleanUp` puts in place of each value, for one that changes the column itself. */
function replacement(cleanUp: CleanUp, column: CleanColumn): string | null {
  const name = sqlName(column.name);
  switch (cleanUp.kind) {
    case "trim":
      return `trim(${name})`;
    case "case":
      if (cleanUp.to !== "words") return `${cleanUp.to}(${name})`;
      return `array_to_string(list_transform(string_split(lower(${name}), ' '), lambda word: upper(word[1]) || word[2:]), ' ')`;
    case "fill": {
      const value = fillValue(column, cleanUp.value);
      return column.kind === "text"
        ? `if(${isBlank(column)}, ${value}, ${name})`
        : `coalesce(${name}, ${value})`;
    }
    case "type":
      return converted(column, cleanUp.to, cleanUp.dateOrder);
    default:
      return null;
  }
}

/** `base`, or `base` with the first number that isn't in `taken` (compared as DuckDB does). */
function freeName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(nameKey(name)); n++) name = `${base}_${n}`;
  taken.add(nameKey(name));
  return name;
}

/** The SELECT for one step, reading `from`, on indented lines. */
function stepBody(
  cleanUp: CleanUp,
  column: CleanColumn,
  columns: readonly { name: string }[],
  from: string,
): string {
  const taken = new Set(columns.map(({ name }) => nameKey(name)));
  const name = sqlName(column.name);
  if (cleanUp.kind === "split") {
    const { at, parts } = cleanUp;
    if (!at) throw new Error("Type the character to split at.");
    if (!Number.isInteger(parts) || parts < 2 || parts > MAX_PARTS) {
      throw new Error(`Split into 2 to ${MAX_PARTS} columns.`);
    }
    const added = Array.from({ length: parts }, (_, index) => {
      const part = sqlName(freeName(`${column.name}_${index + 1}`, taken));
      return `    nullif(trim(split_part(${name}, ${quoteString(at)}, ${index + 1})), '') AS ${part}`;
    });
    return `  SELECT\n    *,\n${added.join(",\n")}\n  FROM ${from}`;
  }
  if (cleanUp.kind === "duplicates") {
    // Numbered first, to keep the first of each and leave the rest in the order they were in.
    const row = freeName("row_no", taken);
    if (cleanUp.same === "row") {
      const whole = freeName("whole_row", taken);
      return `  SELECT DISTINCT ON (${whole}) * EXCLUDE (${whole}, ${row})
  FROM (SELECT *, ${from} AS ${whole}, row_number() OVER () AS ${row} FROM ${from})
  ORDER BY ${row}`;
    }
    // Blanks aren't duplicates of each other.
    return `  SELECT DISTINCT ON (${name}, CASE WHEN ${isBlank(column)} THEN ${row} END) * EXCLUDE (${row})
  FROM (SELECT *, row_number() OVER () AS ${row} FROM ${from})
  ORDER BY ${row}`;
  }
  return `  SELECT * REPLACE (${replacement(cleanUp, column)} AS ${name})\n  FROM ${from}`;
}

/** What a step does, for the comment above it. */
function stepTitle(cleanUp: CleanUp, column: CleanColumn): string {
  const label = cleanUps.find(({ kind }) => kind === cleanUp.kind)?.label ?? "";
  const about =
    cleanUp.kind === "duplicates" && cleanUp.same === "row" ? "every column" : column.name;
  // On one line: the rest of a name with a line break in it would be read as SQL.
  return `-- ${label}: ${about}`.replace(/\s+/g, " ");
}

/** `base`, or `base` with the first number after it that makes it a name `sql` doesn't mention. */
function unmentioned(base: string, sql: string): string {
  const text = nameKey(sql);
  let name = base;
  for (let n = 2; text.includes(`${name}_`); n++) name = `${base}${n}`;
  return name;
}

/** A query made of steps, up to the closing SELECT, which names the last of them. */
const STEPS = /^WITH\s+(\w+)_0\s+AS\s*\([\s\S]*\)(\s*SELECT\s+\*\s+FROM\s+\1_(\d+))$/;

/**
 * `sql` with a step that does `cleanUp` to `column` of its result, whose columns are `columns`.
 * The step follows any steps `sql` already ends with; otherwise `sql` becomes step_0. Throws a
 * message for the user when something is missing or doesn't fit.
 */
export function addStep(
  sql: string,
  cleanUp: CleanUp,
  column: CleanColumn,
  columns: readonly { name: string }[],
): string {
  if (columns.filter(({ name }) => nameKey(name) === nameKey(column.name)).length > 1) {
    throw new Error(
      `The result has more than one column named ${column.name}. Give each its own name in the SQL first.`,
    );
  }
  const source = withoutFinalSemicolon(sql);
  const [, own = "", ending = "", last = ""] = STEPS.exec(source) ?? [];
  const follows = own !== "" && !source.includes(`${own}_${Number(last) + 1}`);
  const prefix = follows ? own : unmentioned("step", source);
  const number = follows ? Number(last) + 1 : 1;
  // On lines of its own, so a comment on the query's last line doesn't swallow the parenthesis.
  const before = follows ? source.slice(0, -ending.length) : `WITH ${prefix}_0 AS (\n${source}\n)`;
  const name = `${prefix}_${number}`;
  return `${before},
${stepTitle(cleanUp, column)}
${name} AS (
${stepBody(cleanUp, column, columns, `${prefix}_${number - 1}`)}
)
SELECT * FROM ${name}`;
}

/** How many example values a preview gives. */
const EXAMPLES = 3;

/**
 * A query with one row that says what `cleanUp` will do to `column` of the result of `sql`:
 * `total` rows, `affected` of them, and for a split the `most_parts` in a value or for a new type
 * some `examples` of values it can't hold. It doesn't depend on the value blanks are filled with.
 */
export function previewSql(sql: string, cleanUp: CleanUp, column: CleanColumn): string {
  const name = sqlName(column.name);
  const text = `CAST(${name} AS VARCHAR)`;
  const from = `${unmentioned("result", sql)}_rows`;
  let affected: string;
  let more = "";
  switch (cleanUp.kind) {
    case "trim":
    case "case":
      affected = `${replacement(cleanUp, column)} IS DISTINCT FROM ${name}`;
      break;
    case "fill":
      affected = isBlank(column);
      break;
    case "split": {
      if (!cleanUp.at) throw new Error("Type the character to split at.");
      const at = quoteString(cleanUp.at);
      affected = `contains(${name}, ${at})`;
      more = `,\n  coalesce(max(len(string_split(${name}, ${at}))), 0) AS most_parts`;
      break;
    }
    case "type":
      affected = `${converted(column, cleanUp.to, cleanUp.dateOrder)} IS NULL AND trim(${text}) <> ''`;
      more = `,
  (SELECT list(value) FROM (
    SELECT DISTINCT ${text} AS value FROM ${from} WHERE ${affected} LIMIT ${EXAMPLES}
  )) AS examples`;
      break;
    case "duplicates": {
      const kept =
        cleanUp.same === "row"
          ? `SELECT DISTINCT * FROM ${from}`
          : `SELECT DISTINCT ${name} FROM ${from} WHERE NOT (${isBlank(column)}) UNION ALL SELECT ${name} FROM ${from} WHERE ${isBlank(column)}`;
      return `WITH ${from} AS (\n${withoutFinalSemicolon(sql)}\n)
SELECT count(*) AS total, count(*) - (SELECT count(*) FROM (${kept})) AS affected
FROM ${from}`;
    }
  }
  return `WITH ${from} AS (\n${withoutFinalSemicolon(sql)}\n)
SELECT
  count(*) AS total,
  count(*) FILTER (WHERE ${affected}) AS affected${more}
FROM ${from}`;
}
