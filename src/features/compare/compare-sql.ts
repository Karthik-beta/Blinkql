// "Compare": the SQL that lists what differs between two tables or query results, and the queries
// that count it first.
import type { TableColumn } from "@/features/catalog/catalog";
import { nameKey, quoteString, sqlName } from "@/features/catalog/formats";
import { subqueryBody, withoutFinalSemicolon } from "@/features/charts/chart-sql";
import { columnTypeOf } from "@/features/templates/template";

/** One of the two things compared: `sql` gives its rows. */
export type Side = { label: string; sql: string; columns: readonly TableColumn[] };

export type SharedColumn = { first: TableColumn; second: TableColumn };

/** Each side's columns, matched by name as DuckDB does, ignoring case. */
export function matchColumns(first: Side, second: Side) {
  const shared: SharedColumn[] = [];
  const onlyFirst: TableColumn[] = [];
  const rest = new Map(second.columns.map((column) => [nameKey(column.name), column]));
  for (const column of first.columns) {
    const match = rest.get(nameKey(column.name));
    if (match) shared.push({ first: column, second: match });
    else onlyFirst.push(column);
    rest.delete(nameKey(column.name));
  }
  return { shared, onlyFirst, onlySecond: [...rest.values()] };
}

/**
 * A shared column as each side reads it. Numbers of different types compare as numbers, and dates
 * as dates; anything else of different types compares as text.
 */
function read({ first, second }: SharedColumn, which: "first" | "second", prefix = ""): string {
  const name = `${prefix}${sqlName((which === "first" ? first : second).name)}`;
  const kind = columnTypeOf(first.type);
  const comparable =
    first.type === second.type ||
    ((kind === "number" || kind === "temporal") && kind === columnTypeOf(second.type));
  return comparable ? name : `CAST(${name} AS VARCHAR)`;
}

/** `base`, or `base` with the first number that isn't in `taken`, which it's added to. */
function freeName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  taken.add(name);
  return name;
}

/** What rows found on one side only are called. */
function onlyIn(first: Side, second: Side): { first: string; second: string } {
  const same = first.label === second.label;
  return {
    first: `Only in ${first.label}${same ? " (first)" : ""}`,
    second: `Only in ${second.label}${same ? " (second)" : ""}`,
  };
}

/** The two sides as named subqueries, under names that neither mentions. */
function sources(first: Side, second: Side) {
  const text = nameKey(`${first.sql}\n${second.sql}`);
  let suffix = "rows";
  for (let n = 2; text.includes(`first_${suffix}`) || text.includes(`second_${suffix}`); n++) {
    suffix = `rows_${n}`;
  }
  const [a, b] = [`first_${suffix}`, `second_${suffix}`];
  const ctes = `WITH ${a} AS (${subqueryBody(first.sql)}),
${b} AS (${subqueryBody(second.sql)})`;
  return { a, b, ctes };
}

type Split = { keys: SharedColumn[]; values: SharedColumn[] };

/** The shared columns, `keys` (names in the first side) apart from the rest. Throws a message. */
function splitColumns(first: Side, second: Side, keys: readonly string[]): Split {
  const { shared } = matchColumns(first, second);
  if (shared.length === 0) throw new Error("They have no columns with the same name.");
  return {
    keys: shared.filter((column) => keys.includes(column.first.name)),
    values: shared.filter((column) => !keys.includes(column.first.name)),
  };
}

/** The two sides joined on `keys`, only the pairs that differ and the rows without a pair. */
function differingPairs(first: Side, second: Side, { keys, values }: Split, a: string, b: string) {
  const taken = new Set([...first.columns, ...second.columns].map(({ name }) => nameKey(name)));
  const [inFirst, inSecond] = [freeName("in_first", taken), freeName("in_second", taken)];
  const differs = values.map(
    (column) => `${read(column, "first", "a.")} IS DISTINCT FROM ${read(column, "second", "b.")}`,
  );
  const missing = [`a.${inFirst} IS NULL`, `b.${inSecond} IS NULL`];
  return {
    noFirst: missing[0],
    noSecond: missing[1],
    differs,
    from: `  FROM (SELECT *, true AS ${inFirst} FROM ${a}) AS a
  FULL JOIN (SELECT *, true AS ${inSecond} FROM ${b}) AS b
    ON ${keys.map((key) => `${read(key, "first", "a.")} IS NOT DISTINCT FROM ${read(key, "second", "b.")}`).join("\n    AND ")}
  WHERE ${[...missing, ...differs].join("\n    OR ")}`,
  };
}

/** The rows of one side that the other doesn't have, one for each time they're missing. */
function wholeRows({ values }: Split, a: string, b: string) {
  const list = (which: "first" | "second") =>
    values
      .map((column) => {
        const value = read(column, which);
        const name = sqlName(column.first.name);
        return value === name ? name : `${value} AS ${name}`;
      })
      .join(", ");
  const [first, second] = [
    `SELECT ${list("first")} FROM ${a}`,
    `SELECT ${list("second")} FROM ${b}`,
  ];
  return {
    onlyFirst: `${first} EXCEPT ALL ${second}`,
    onlySecond: `${second} EXCEPT ALL ${first}`,
  };
}

/**
 * A query listing the differences between `first` and `second` in the columns both have. With
 * `keys`, which must identify a row, it has one row per changed value, and one for each row found
 * on one side only. Without, it lists the whole rows found on one side only.
 */
export function compareSql(first: Side, second: Side, keys: readonly string[]): string {
  const split = splitColumns(first, second, keys);
  const { a, b, ctes } = sources(first, second);
  const only = onlyIn(first, second);
  const title = `-- What differs between ${first.label} and ${second.label}`.replace(/\s+/g, " ");
  const taken = new Set(
    (split.keys.length > 0 ? split.keys : split.values).map((column) => nameKey(column.first.name)),
  );
  const difference = freeName("difference", taken);
  if (split.keys.length === 0) {
    const rows = wholeRows(split, a, b);
    return `${title}
${ctes}
SELECT ${quoteString(only.first)} AS ${difference}, *
FROM (${rows.onlyFirst})
UNION ALL
SELECT ${quoteString(only.second)}, *
FROM (${rows.onlySecond})
ORDER BY 2, 1`;
  }
  const pairs = differingPairs(first, second, split, a, b);
  const names = split.keys.map((key) => sqlName(key.first.name));
  const found = split.keys.map(
    (key, index) =>
      `    coalesce(${read(key, "first", "a.")}, ${read(key, "second", "b.")}) AS ${names[index]},\n`,
  );
  const compared = freeName("compared", new Set([a, b]));
  const [column, before, after] = ["column_name", "first_value", "second_value"].map((name) =>
    freeName(name, taken),
  );
  const changes = freeName("changes", taken);
  // A lambda's parameter can't have the name of a column on either side.
  const change = freeName(
    "change",
    new Set([...first.columns, ...second.columns].map(({ name }) => nameKey(name))),
  );
  const values = split.values.map(
    (value, index) =>
      `      {'${column}': ${quoteString(value.first.name)}, '${before}': CAST(a.${sqlName(value.first.name)} AS VARCHAR), '${after}': CAST(b.${sqlName(value.second.name)} AS VARCHAR), 'changed': ${pairs.differs[index]}}`,
  );
  const list =
    values.length === 0
      ? ""
      : `,
    CASE WHEN ${pairs.noFirst} OR ${pairs.noSecond} THEN [NULL] ELSE list_filter([
${values.join(",\n")}
    ], lambda ${change}: ${change}.changed) END AS ${changes}`;
  const expanded = values.length === 0 ? "" : `, unnest(${changes}, recursive := true)`;
  const shown = [...names, difference, ...(values.length === 0 ? [] : [column, before, after])];
  return `${title}
${ctes},
${compared} AS (
  SELECT
${found.join("")}    CASE
      WHEN ${pairs.noSecond} THEN ${quoteString(only.first)}
      WHEN ${pairs.noFirst} THEN ${quoteString(only.second)}
      ELSE 'Changed'
    END AS ${difference}${list}
${pairs.from}
)
SELECT ${shown.join(", ")}
FROM (SELECT *${expanded} FROM ${compared})
ORDER BY ${[difference, ...names, ...(values.length === 0 ? [] : [column])].join(", ")}`;
}

/**
 * A query with one row: how many rows each side has (first_total, second_total), and how many
 * different values of `keys` more than one of its rows have (first_repeated, second_repeated).
 */
export function countsSql(first: Side, second: Side, keys: readonly string[]): string {
  const split = splitColumns(first, second, keys);
  // Only the keys: each side is read twice, so DuckDB would hold every column of it in memory.
  const keysOf = (side: Side, which: "first" | "second") => {
    const names = split.keys.map((key) => sqlName(key[which].name)).join(", ") || "1";
    return { ...side, sql: `SELECT ${names} FROM (\n${withoutFinalSemicolon(side.sql)}\n)` };
  };
  const { a, b, ctes } = sources(keysOf(first, "first"), keysOf(second, "second"));
  const repeated = (which: "first" | "second", from: string) =>
    split.keys.length === 0
      ? "0"
      : `(SELECT count(*) FROM (SELECT 1 FROM ${from} GROUP BY ${split.keys.map((key) => read(key, which)).join(", ")} HAVING count(*) > 1))`;
  return `${ctes}
SELECT
  (SELECT count(*) FROM ${a}) AS first_total,
  (SELECT count(*) FROM ${b}) AS second_total,
  ${repeated("first", a)} AS first_repeated,
  ${repeated("second", b)} AS second_repeated`;
}

/**
 * A query with one row counting the rows that differ: only_first, only_second and changed. Only
 * for `keys` that don't repeat: repeated ones would pair up row by row.
 */
export function differencesSql(first: Side, second: Side, keys: readonly string[]): string {
  const split = splitColumns(first, second, keys);
  const { a, b, ctes } = sources(first, second);
  const { noFirst, noSecond, from } = differingPairs(first, second, split, a, b);
  return `${ctes}
SELECT
  count(*) FILTER (WHERE ${noSecond}) AS only_first,
  count(*) FILTER (WHERE ${noFirst}) AS only_second,
  count(*) FILTER (WHERE NOT (${noFirst} OR ${noSecond})) AS changed
${from}`;
}
