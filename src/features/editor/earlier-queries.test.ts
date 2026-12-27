// The complete SQL also runs in Node's DuckDB, to show that every kind of query can be read.
import { DuckDBInstance } from "@duckdb/node-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { completeQuery, tableNames } from "./earlier-queries";
import { addTabs, getTabs, resetTabs } from "./tabs";

const catalog = vi.hoisted(() => ({
  tables: [] as { name: string }[],
  created: [] as { name: string }[],
}));
vi.mock("@/features/catalog/catalog", () => ({ getCatalog: () => catalog }));

/** Opens a tab for each [name, SQL] and completes the last one's query. */
function complete(...queries: [name: string, sql: string, params?: Record<string, string>][]) {
  addTabs(queries.map(([name, sql, params = {}]) => ({ name, sql, params })));
  const last = getTabs().tabs.at(-1);
  if (!last) throw new Error("No tabs");
  return completeQuery(last.sql, last.params, last.id);
}

async function rows(sql: string) {
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run(
      "CREATE TABLE sales AS SELECT i % 2 AS shop, i AS total FROM range(4) t(i)",
    );
    return (await connection.runAndReadAll(sql)).getRowsJson();
  } finally {
    connection.closeSync();
  }
}

const TOTALS =
  "SELECT shop, sum(total)::INT AS total FROM sales GROUP BY shop ORDER BY shop -- end";

describe("completeQuery", () => {
  afterEach(() => {
    resetTabs();
    catalog.tables = [];
    catalog.created = [];
  });

  it("leaves a query that reads no earlier tab as it is", () => {
    expect(complete(["Totals", TOTALS], ["Next", "SELECT total FROM sales; -- Totals"])).toEqual({
      sql: "SELECT total FROM sales; -- Totals",
      earlier: [],
    });
  });

  it.each([
    ["a quoted name in any case", 'SELECT total FROM "monthly TOTALS"', [[2], [4]]],
    ["its own WITH", 'WITH x AS (FROM "Monthly totals") SELECT total FROM x;', [[2], [4]]],
    ["a comma join", 'SELECT count(*)::INT FROM sales s, "Monthly totals"', [[8]]],
    ["PIVOT", 'PIVOT "Monthly totals" ON shop USING sum(total)::INT', [[2, 4]]],
    ["a subquery", 'SELECT (SELECT max(total) FROM "Monthly totals")', [[4]]],
  ])("reads an earlier tab through %s", async (_, sql, expected) => {
    const { sql: whole, own } = complete(["Monthly totals", TOTALS], ["Next", sql]);
    expect(whole.slice(own?.start, own?.end)).toBe(sql.replace(";", ""));
    expect(await rows(whole)).toEqual(expected);
  });

  it("follows a chain of tabs, with each one's parameters, whatever kind of query they are", async () => {
    const { sql, earlier } = complete(
      ["Big", "SELECT * FROM sales WHERE total >= $least;", { least: "1" }],
      ["Unrelated", "SELECT * FROM missing"],
      ["Wide", "PIVOT Big ON shop USING sum(total)::INT"],
      ["Facts", "SUMMARIZE Wide"],
      ["Next", "SELECT count(*)::INT FROM Facts"],
    );
    expect(earlier.map(({ name }) => name)).toEqual(["Big", "Wide", "Facts"]);
    expect(await rows(sql)).toEqual([[expect.any(Number)]]);
  });

  it("reads the loaded table, not a tab with its name", () => {
    catalog.tables = [{ name: "sales" }];
    catalog.created = [{ name: "Notes" }];
    const { earlier } = complete(
      ["Sales", "SELECT 1"],
      ["notes", "SELECT 2"],
      ["Next", "SELECT * FROM sales, notes"],
    );
    expect(earlier).toEqual([]);
  });

  it("reads only tabs before it, the nearest of those with one name, that only read", () => {
    const { earlier } = complete(
      ["A", "SELECT 1"],
      ["A", "SELECT 2"],
      ["B", "CREATE TABLE t AS SELECT 1"],
      ["Next", "SELECT * FROM A, B, Next"],
    );
    expect(earlier.map(({ sql }) => sql)).toEqual(["SELECT 2"]);
  });

  it("leaves a statement that doesn't only read as it is", () => {
    const sql = "CREATE TABLE t AS SELECT * FROM Totals";
    expect(complete(["Totals", TOTALS], ["Next", sql]).sql).toBe(sql);
  });

  it("doesn't add a query again to SQL that already holds it, such as from the history", () => {
    const { sql } = complete(["Totals", TOTALS], ["Next", "SELECT * FROM Totals"]);
    const { activeId } = getTabs();
    const next = getTabs().tabs.at(-1)?.id ?? activeId;
    expect(completeQuery(sql, {}, next).sql).toBe(sql);
  });
});

describe("tableNames", () => {
  it.each([
    ["SELECT a, total FROM t WHERE x IS DISTINCT FROM y", ["t"]],
    [
      'SELECT * FROM (a JOIN "b""c" USING (d, e)) LEFT JOIN f ON a.g = f.h, i ORDER BY j, k',
      ["a", 'b"c', "f", "i"],
    ],
    ["SELECT 'FROM a', $$ FROM b $$ /* FROM c */ FROM main.d, read_csv('e'), g", ["g"]],
    ["WITH a AS (SELECT 1), b AS MATERIALIZED (FROM c) SELECT * FROM a, b", ["c"]],
    ["TABLE a", ["a"]],
    ["PIVOT a ON b, c USING sum(d)", ["a"]],
    ["SELECT extract(year FROM a), trim(both ' ' FROM b) FROM c, d", ["c", "d"]],
    ["SELECT * FROM a UNION ALL SELECT b, c FROM (SELECT d, e FROM f)", ["a", "f"]],
  ])("finds the tables %s reads", (sql, expected) => {
    expect([...tableNames(sql)]).toEqual(expected);
  });

  it("reads hostile text in linear time", () => {
    for (const piece of ["'", '"', "/*", "$a$", "(", "a.", 'FROM"']) {
      const startedAt = performance.now();
      tableNames(piece.repeat(256_000 / piece.length));
      expect(performance.now() - startedAt).toBeLessThan(1500);
    }
  });
});
