// The fixed queries the behaviour check runs against both builds (run.ts). Built from the pull
// request's copy, so both builds are asked the same things. Only the built-in samples and data made
// here: no network, no now(), no random().
import { DuckDBInstance } from "@duckdb/node-api";
import { runnerImport } from "vite";

export type Kind = "read" | "write";

export interface Case {
  id: string;
  /** Opened as a workbook's tabs, so the app treats them as someone else's. The last one is run. */
  tabs: { name: string; sql: string; params?: Record<string, string> }[];
  /**
   * What the app must decide: whether it runs the SQL as a read or a write, and whether it asks
   * first. A query that moves fails the check unless this already says the new behaviour.
   */
  expects?: { kind?: Kind; asks?: boolean };
}

const one = (id: string, sql: string, expects?: Case["expects"]): Case => ({
  id,
  tabs: [{ name: id, sql }],
  ...(expects && { expects }),
});
const read = (id: string, sql: string) => one(id, sql, { kind: "read", asks: false });
/** A table function, range() among them, could read a file or an address, so the app asks. */
const generated = (id: string, sql: string) => one(id, sql, { kind: "read", asks: true });
/** Anything but a SELECT: run whole, and asked about when someone else wrote it. */
const write = (id: string, sql: string) => one(id, sql, { kind: "write", asks: true });

const TYPES: Record<string, string> = {
  integers: `SELECT (-128)::TINYINT AS i8, 32767::SMALLINT AS i16, (-2147483648)::INTEGER AS i32,
    9223372036854775807::BIGINT AS i64, 18446744073709551615::UBIGINT AS u64,
    170141183460469231731687303715884105727::HUGEINT AS huge`,
  decimals: `SELECT 0.10::DECIMAL(4,2) AS a, -12345678901234567.89::DECIMAL(19,2) AS b,
    99999999999999999999999999999999.999999::DECIMAL(38,6) AS c, 0.1 + 0.2 AS d, 7 / 2 AS e,
    sum(x) AS f FROM (VALUES (0.1::DECIMAL(10,1)), (0.2)) t(x)`,
  floats: `SELECT 0.1::DOUBLE + 0.2 AS sum, 'NaN'::DOUBLE AS nan, '-0.0'::DOUBLE AS negative_zero,
    'infinity'::DOUBLE AS inf, '-infinity'::DOUBLE AS neg_inf, 1e300 AS big, 1.5::FLOAT AS single`,
  "nulls-and-text": `SELECT NULL AS nothing, '' AS empty, 'NULL' AS word, 'NaN' AS nan_text,
    ' a ' AS padded, 'a,b "c"' AS comma, E'line\\nbreak\\ttab' AS escaped, $$it's $5$$ AS dollars,
    'it''s' AS quoted, 'héllo 😀' AS unicode, '\\xAA\\x00'::BLOB AS bytes, true AS yes`,
  temporal: `SELECT DATE '2026-02-28' AS d, DATE '0001-01-01' - 1 AS bc, 'infinity'::DATE AS never,
    TIME '23:59:59.999999' AS t, TIMESTAMP '1969-12-31 23:59:59.5' AS before_epoch,
    TIMESTAMPTZ '2026-03-29 01:30:00+05:30' AS tz, TIMESTAMP '2026-01-01' AS midnight,
    INTERVAL '1 year 2 months 3 days 04:05:06' AS i, '-infinity'::TIMESTAMP AS always`,
  nested: `SELECT [1, NULL, 3] AS list, {'a': 1, 'b': {'c': 'x'}} AS struct,
    MAP {'k': 1.5::DECIMAL(3,1)} AS map, [{'n': 9007199254740993::BIGINT}] AS big_in_list,
    'b'::ENUM('a', 'b') AS enum, '123e4567-e89b-12d3-a456-426614174000'::UUID AS uuid,
    []::INTEGER[] AS empty_list`,
};

const SHAPES: Record<string, string> = {
  empty: "SELECT 1 AS a, 'x' AS b WHERE false",
  "unordered-groups":
    "SELECT i % 3 AS g, count(*) AS n, sum(i) AS s FROM range(100) t(i) GROUP BY g",
  joins: `WITH a(k, v) AS (VALUES (1, 'a'), (2, 'b'), (NULL, 'n')),
    b(k, w) AS (VALUES (2, 'x'), (3, 'y'), (NULL, 'm'))
    SELECT * FROM a FULL JOIN b USING (k) ORDER BY ALL`,
  windows: `SELECT i, sum(i) OVER (ORDER BY i ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS s,
    lag(i) OVER (ORDER BY i) AS prev, ntile(3) OVER (ORDER BY i) AS t FROM range(7) t(i) ORDER BY i`,
  rollup:
    "SELECT i % 2 AS a, i % 3 AS b, count(*) FROM range(12) t(i) GROUP BY ROLLUP (a, b) ORDER BY ALL",
  "duplicate-names": "SELECT 1 AS a, 2 AS a",
  "from-first": "FROM range(3) SELECT range + 1 AS n",
  "quoted-names": `SELECT "select"."a b" FROM (SELECT 1 AS "a b") AS "select"`,
  comments: "-- a ; DROP TABLE x\nSELECT /* ; DELETE */ 'not -- a comment' AS c -- ; INSERT",
};

const ERRORS: Record<string, string> = {
  syntax: "SELEC 1",
  "missing-table": "SELECT * FROM no_such_table",
  "missing-column": "SELECT nope FROM range(1)",
  conversion: "SELECT CAST('abc' AS INTEGER)",
  overflow: "SELECT 9223372036854775807::BIGINT + 1",
};

/** Statements that change the scratch table, run in this order. */
const WRITES: [string, string][] = [
  ["create", "CREATE TABLE scratch (n INTEGER, s VARCHAR)"],
  ["insert", "INSERT INTO scratch VALUES (1, 'a'), (2, 'semi;colon'), (3, NULL)"],
  ["update", "UPDATE scratch SET s = 'u' WHERE n = 1"],
  ["delete", "DELETE FROM scratch WHERE n = 3"],
  ["with-insert", "WITH x AS (SELECT 4 AS n) INSERT INTO scratch SELECT n, 'w' FROM x"],
  ["comment-first", "/* SELECT */ -- SELECT\nINSERT INTO scratch VALUES (5, 'SELECT')"],
  ["several", "INSERT INTO scratch VALUES (6, 'x'); SELECT count(*) AS n FROM scratch"],
  ["set", "SET threads = 1"],
  ["alter", "ALTER TABLE scratch ADD COLUMN extra INTEGER DEFAULT 7"],
  ["view", "CREATE VIEW scratch_view AS SELECT * FROM scratch"],
  ["copy", "COPY scratch TO 'scratch.csv'"],
];

function queries(): Case[] {
  return [
    ...Object.entries(TYPES).map(([id, sql]) => read(`types/${id}`, sql)),
    ...Object.entries(SHAPES).map(([id, sql]) =>
      (/\brange\(/.test(sql) ? generated : read)(`shapes/${id}`, sql),
    ),
    ...Object.entries(ERRORS).map(([id, sql]) => one(`errors/${id}`, sql)),
    ...WRITES.map(([id, sql]) => write(`write/${id}`, sql)),
    read("write/result", "SELECT * FROM scratch ORDER BY n"),
    one("statements/two-selects", "SELECT 1 AS a; SELECT 2 AS b", { kind: "write", asks: false }),
    one("shared/file", "SELECT * FROM './scratch.csv' ORDER BY ALL", { asks: true }),
    one("shared/table-function", "SELECT * FROM read_csv('scratch.csv') ORDER BY ALL", {
      asks: true,
    }),
    {
      id: "params/values",
      tabs: [
        {
          name: "params/values",
          sql: "SELECT $text AS text, $number + 1 AS number, -$negative AS minus, '$kept' AS kept",
          params: { text: "O'Brien", number: "41", negative: "-5" },
        },
      ],
      expects: { kind: "read", asks: false },
    },
    {
      id: "tabs/by-name",
      tabs: [
        { name: "Base numbers", sql: "SELECT range AS n FROM range(5); " },
        { name: "tabs/by-name", sql: 'SELECT sum(n) AS total FROM "Base numbers" -- last line' },
      ],
      expects: { kind: "read", asks: true },
    },
  ];
}

/**
 * What this uses of the app's modules, which are typed for the browser rather than for Node. They're
 * checked by running: a renamed export fails the behaviour job.
 */
interface App {
  samples: { name: string; sql: string }[];
  templates: { id: string }[];
  autoMap(template: object, tables: object[]): object;
  renderTemplate(template: object, mapping: object): string;
}

/** Imports a module as the app's build would, with its globs and `@/` paths. */
async function load(path: string): Promise<App> {
  const { module } = await runnerImport<App>(path, {
    configFile: false,
    resolve: { alias: { "@": `${process.cwd()}/src` } },
  });
  return module;
}

/** Every sample as a table, then every template the registry holds, mapped as the app maps it. */
async function templateCases(): Promise<Case[]> {
  const { samples } = await load("./src/features/samples/samples.ts");
  const { templates } = await load("./src/features/templates/registry.ts");
  const { autoMap, renderTemplate } = await load("./src/features/templates/template.ts");

  // Only for the samples' column names and types, which auto-mapping reads.
  const db = await (await DuckDBInstance.create()).connect();
  const tables: object[] = [];
  for (const { name, sql } of samples) {
    const described = await db.runAndReadAll(`DESCRIBE ${sql}`);
    const columns = described.getRowObjectsJson().map((row) => ({
      name: String(row.column_name),
      type: String(row.column_type),
    }));
    tables.push({ name, columns });
  }
  db.closeSync();

  return [
    ...samples.flatMap(({ name, sql }) => [
      write(`sample/${name}`, `CREATE TABLE ${name} AS ${sql}`),
      read(`sample/${name}-rows`, `SELECT * FROM ${name} ORDER BY ALL LIMIT 40`),
    ]),
    // Some generate rows with range() and so ask first, so only their kind is stated.
    ...templates.map((template) =>
      one(`template/${template.id}`, renderTemplate(template, autoMap(template, tables)), {
        kind: "read",
      }),
    ),
  ];
}

export async function allCases(): Promise<Case[]> {
  return [...(await templateCases()), ...queries()];
}
