// "Clean up": tidies one column of a result by adding a step to the query behind it. The steps are
// a chain of named subqueries, step_0 being the query as it was, so each can be read, changed or
// removed in the editor, and all of them run again with the query.
import type { StatsKind } from "@/features/catalog/column-stats";
import { nameKey, quoteString, sqlName } from "@/features/catalog/formats";
import { subqueryBody, withoutFinalSemicolon } from "@/features/charts/chart-sql";
import type { Sort } from "@/features/results/grid-view";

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

/** `column` as text. Also one of kind "text", which can be a UUID, JSON or an ENUM. */
const asText = ({ name }: CleanColumn) => `CAST(${sqlName(name)} AS VARCHAR)`;

/** The condition that `column` is blank: NULL, or for text also empty or only spaces. */
function isBlank(column: CleanColumn): string {
  return column.kind === "text"
    ? `coalesce(trim(${asText(column)}), '') = ''`
    : `${sqlName(column.name)} IS NULL`;
}

/** `column` as `to`, NULL where a value can't be converted. */
function converted(column: CleanColumn, to: TargetType, dateOrder: DateOrder): string {
  const text = asText(column);
  if (to === "VARCHAR") return text;
  if (column.kind !== "text") return `TRY_CAST(${sqlName(column.name)} AS ${to})`;
  if (to === "TIMESTAMP" || (to === "DATE" && dateOrder === "year")) {
    // DuckDB would read 1/2/26 as 26 February in the year 1.
    return `TRY_CAST(CASE WHEN regexp_matches(${text}, '^\\s*\\d{4}\\D') THEN ${text} END AS ${to})`;
  }
  if (to !== "DATE") return `TRY_CAST(${text} AS ${to})`;
  // Two-digit years come first, as %Y would read 26 as the year 26.
  const [year2, year4] = dateOrder === "day" ? ["%d/%m/%y", "%d/%m/%Y"] : ["%m/%d/%y", "%m/%d/%Y"];
  return `CAST(try_strptime(translate(${text}, '-.', '//'), ['${year2}', '${year4}']) AS DATE)`;
}

/**
 * The condition that a value of `column` converts to the number type `to`, but not as it's
 * written: leading zeros go, as in 00123, and a DOUBLE holds only about 16 digits. Null for
 * conversions that can't do that.
 */
function losesDigits(column: CleanColumn, to: TargetType): string | null {
  if (to !== "DOUBLE" && to !== "BIGINT") return null;
  if (column.kind !== "text" && column.kind !== "number") return null;
  const text = asText(column);
  const number = converted(column, to, "year");
  const lost = [`regexp_matches(${text}, '^\\s*[+-]?0\\d')`];
  if (to === "DOUBLE") {
    // Without the exponent, the point and the zeros at either end, which don't count.
    const digits = (value: string) =>
      `trim(regexp_replace(regexp_replace(${value}, '[eE].*', ''), '\\D', '', 'g'), '0')`;
    lost.push(`${digits(text)} <> ${digits(`CAST(${number} AS VARCHAR)`)}`);
  }
  return `${number} IS NOT NULL AND (${lost.join(" OR ")})`;
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

function fillValue(column: CleanColumn, value: string): string {
  if (!value.trim()) throw new Error("Type a value to fill the blanks with.");
  switch (column.kind) {
    case "number": {
      if (!NUMBER.test(value.trim())) throw new Error(`${column.name} needs a number.`);
      return value.trim();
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
  const text = asText(column);
  switch (cleanUp.kind) {
    case "trim":
      return `trim(${text})`;
    case "case":
      if (cleanUp.to !== "words") return `${cleanUp.to}(${text})`;
      return `array_to_string(list_transform(string_split(lower(${text}), ' '), lambda word: upper(word[1]) || word[2:]), ' ')`;
    case "fill": {
      const value = fillValue(column, cleanUp.value);
      return column.kind === "text"
        ? `if(${isBlank(column)}, ${value}, ${text})`
        : `coalesce(${sqlName(column.name)}, ${value})`;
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
  sort: Sort | null,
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
      return `    nullif(trim(split_part(${asText(column)}, ${quoteString(at)}, ${index + 1})), '') AS ${part}`;
    });
    return `  SELECT\n    *,\n${added.join(",\n")}\n  FROM ${from}`;
  }
  if (cleanUp.kind === "duplicates") {
    // Numbered first, to keep the first of each and leave the rest in the order they were in.
    const row = freeName("row_no", taken);
    if (cleanUp.same === "row") {
      const whole = freeName("whole_row", taken);
      // Read by a name no column has: with a column called step_0, that would be only its value.
      const source = freeName("source", taken);
      return `  SELECT DISTINCT ON (${whole}) * EXCLUDE (${whole}, ${row})
  FROM (SELECT *, ${source} AS ${whole}, row_number() OVER () AS ${row} FROM ${from} AS ${source})
  ORDER BY ${row}`;
    }
    const order = sort ? `ORDER BY ${sqlName(sort.column)} ${sort.direction.toUpperCase()}` : "";
    // Blanks aren't duplicates of each other.
    return `  SELECT DISTINCT ON (${name}, CASE WHEN ${isBlank(column)} THEN ${row} END) * EXCLUDE (${row})
  FROM (SELECT *, row_number() OVER (${order}) AS ${row} FROM ${from})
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

/**
 * A query made of steps, up to the closing SELECT, which names the last of them. The parenthesis
 * before it starts its line, so it can't be the end of a comment.
 */
const STEPS = /^WITH\s+(\w+)_0\s+AS\s*\([\s\S]*\n[ \t]*\)(\s*SELECT\s+\*\s+FROM\s+\1_(\d+))$/;

/**
 * `sql` with a step that does `cleanUp` to `column` of its result, whose columns are `columns`.
 * The step follows any steps `sql` already ends with; otherwise `sql` becomes step_0. Throws a
 * message for the user when something is missing or doesn't fit. `sort` is how the grid shows the
 * result, which decides the first of the duplicates.
 */
export function addStep(
  sql: string,
  cleanUp: CleanUp,
  column: CleanColumn,
  columns: readonly { name: string }[],
  sort: Sort | null = null,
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
  const before = follows
    ? source.slice(0, -ending.length)
    : `WITH ${prefix}_0 AS (${subqueryBody(source)})`;
  const name = `${prefix}_${number}`;
  return `${before},
${stepTitle(cleanUp, column)}
${name} AS (
${stepBody(cleanUp, column, columns, `${prefix}_${number - 1}`, sort)}
)
SELECT * FROM ${name}`;
}

/** How many example values a preview gives. */
const EXAMPLES = 3;

/**
 * A query with one row that says what `cleanUp` will do to `column` of the result of `sql`:
 * `total` rows, `affected` of them, for a split the `most_parts` in a value, and for a new type
 * some `examples` of values it can't hold. For a number it also counts those that would lose
 * digits (`lossy`), with `lossy_examples`. It doesn't depend on the value blanks are filled with.
 */
export function previewSql(sql: string, cleanUp: CleanUp, column: CleanColumn): string {
  const name = sqlName(column.name);
  const text = asText(column);
  const from = `${unmentioned("result", sql)}_rows`;
  const source = `WITH ${from} AS (${subqueryBody(sql)})`;
  const examples = (condition: string) => `(SELECT list(value) FROM (
    SELECT DISTINCT ${text} AS value FROM ${from} WHERE ${condition} LIMIT ${EXAMPLES}
  ))`;
  let affected: string;
  let more = "";
  switch (cleanUp.kind) {
    case "trim":
    case "case":
      affected = `${replacement(cleanUp, column)} IS DISTINCT FROM ${text}`;
      break;
    case "fill":
      affected = isBlank(column);
      break;
    case "split": {
      if (!cleanUp.at) throw new Error("Type the character to split at.");
      const at = quoteString(cleanUp.at);
      affected = `contains(${text}, ${at})`;
      more = `,\n  coalesce(max(len(string_split(${text}, ${at}))), 0) AS most_parts`;
      break;
    }
    case "type": {
      affected = `${converted(column, cleanUp.to, cleanUp.dateOrder)} IS NULL AND trim(${text}) <> ''`;
      more = `,\n  ${examples(affected)} AS examples`;
      const lossy = losesDigits(column, cleanUp.to);
      if (lossy) {
        more += `,\n  count(*) FILTER (WHERE ${lossy}) AS lossy,\n  ${examples(lossy)} AS lossy_examples`;
      }
      break;
    }
    case "duplicates": {
      const kept =
        cleanUp.same === "row"
          ? `SELECT DISTINCT * FROM ${from}`
          : `SELECT DISTINCT ${name} FROM ${from} WHERE NOT (${isBlank(column)}) UNION ALL SELECT ${name} FROM ${from} WHERE ${isBlank(column)}`;
      return `${source}
SELECT count(*) AS total, count(*) - (SELECT count(*) FROM (${kept})) AS affected
FROM ${from}`;
    }
  }
  return `${source}
SELECT
  count(*) AS total,
  count(*) FILTER (WHERE ${affected}) AS affected${more}
FROM ${from}`;
}
