// @vitest-environment node
// Runs the comparison in Node's DuckDB, to show that it finds the right differences.
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isSingleRead } from "@/engine/read-only";
import { withoutFinalSemicolon } from "@/features/charts/chart-sql";
import { compareSql, countsSql, differencesSql, matchColumns, type Side } from "./compare-sql";

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
});

afterAll(() => connection.closeSync());

async function rows(sql: string) {
  return (await connection.runAndReadAll(sql)).getRowObjectsJson();
}

async function side(label: string, sql: string): Promise<Side> {
  const described = await rows(`DESCRIBE SELECT * FROM (\n${withoutFinalSemicolon(sql)}\n)`);
  const columns = described.map((row) => ({
    name: String(row.column_name),
    type: String(row.column_type),
  }));
  return { label, sql, columns };
}

const january = () =>
  side(
    "jan",
    `SELECT * FROM (VALUES (1, 'Leeds', 5, 1.5), (2, 'York', NULL, 2.0), (3, 'Hull', 7, 3.0),
      (NULL, 'none', 1, 1.0)) AS t(id, "City Name", qty, price); -- done`,
  );
const february = () =>
  side(
    "Bob's feb",
    `SELECT * FROM (VALUES (1::BIGINT, 'Leeds', '5', 1.5::DOUBLE, true), (2, 'york', '4', 2, true),
      (4, 'Bath', '8', 4, false), (NULL, 'none', '1', 1, true)) AS t(ID, "city name", qty, price, paid)`,
  );

describe("comparing two sides", () => {
  it("matches columns by name, ignoring case", async () => {
    const { shared, onlyFirst, onlySecond } = matchColumns(await january(), await february());
    expect(shared.map(({ first, second }) => [first.name, second.name])).toEqual([
      ["id", "ID"],
      ["City Name", "city name"],
      ["qty", "qty"],
      ["price", "price"],
    ]);
    expect(onlyFirst).toEqual([]);
    expect(onlySecond).toEqual([{ name: "paid", type: "BOOLEAN" }]);
  });

  it("lists each changed value and the rows on one side only, NULL keys included", async () => {
    const sides = [await january(), await february()] as const;
    const sql = compareSql(...sides, ["id"]);
    expect(isSingleRead(sql)).toBe(true);
    const change = (id: string | null, name: string, before: string | null, after: string) => ({
      id,
      difference: "Changed",
      column_name: name,
      first_value: before,
      second_value: after,
    });
    const alone = { column_name: null, first_value: null, second_value: null };
    expect(await rows(sql)).toEqual([
      change("2", "City Name", "York", "york"),
      change("2", "qty", null, "4"),
      { id: "4", difference: "Only in Bob's feb", ...alone },
      { id: "3", difference: "Only in jan", ...alone },
    ]);
    expect(await rows(differencesSql(...sides, ["id"]))).toEqual([
      { only_first: "1", only_second: "1", changed: "1" },
    ]);
    expect(await rows(countsSql(...sides, ["id"]))).toEqual([
      { first_total: "4", second_total: "4", first_repeated: "0", second_repeated: "0" },
    ]);
  });

  it("compares whole rows without keys, counting repeats", async () => {
    const first = await side("a", "SELECT * FROM (VALUES (1, 'x'), (1, 'x'), (2, 'y')) t(n, v)");
    const second = await side("a", "SELECT * FROM (VALUES ('x', 1), ('z', 2)) t(v, n)");
    expect(await rows(compareSql(first, second, []))).toEqual([
      { difference: "Only in a (first)", n: 1, v: "x" },
      { difference: "Only in a (first)", n: 2, v: "y" },
      { difference: "Only in a (second)", n: 2, v: "z" },
    ]);
  });

  it("counts keys that repeat, which can't match rows one to one", async () => {
    const first = await side("a", "SELECT * FROM (VALUES (1), (1), (NULL), (NULL), (2)) t(id)");
    const second = await side("b", "SELECT 1 AS id");
    expect(await rows(countsSql(first, second, ["id"]))).toEqual([
      { first_total: "5", second_total: "1", first_repeated: "2", second_repeated: "0" },
    ]);
  });

  it("works when every shared column is a key, and with names it uses itself", async () => {
    await connection.run("CREATE TABLE first_rows AS SELECT 1 AS difference, 2 AS in_first");
    const first = await side("a", "SELECT * FROM first_rows");
    const second = await side("b", "SELECT 1 AS difference, 3 AS in_first");
    expect(await rows(compareSql(first, second, ["difference", "in_first"]))).toEqual([
      { difference: 1, in_first: 2, difference_2: "Only in a" },
      { difference: 1, in_first: 3, difference_2: "Only in b" },
    ]);
    expect(await rows(compareSql(first, second, ["difference"]))).toEqual([
      {
        difference: 1,
        difference_2: "Changed",
        column_name: "in_first",
        first_value: "2",
        second_value: "3",
      },
    ]);
  });

  it("lists changes in columns with the names the query uses itself", async () => {
    const names = `"Value", change, changed, a, b`;
    const first = await side("a", `SELECT 1 AS id, * FROM (VALUES (1, 2, 3, 4, 5)) t(${names})`);
    const second = await side("b", `SELECT 1 AS id, * FROM (VALUES (9, 2, 3, 4, 5)) t(${names})`);
    expect(await rows(compareSql(first, second, ["id"]))).toMatchObject([
      { column_name: "Value", first_value: "1", second_value: "9" },
    ]);
  });

  it.each(["SUMMARIZE", "DESCRIBE"])("compares what %s gives", async (keyword) => {
    await connection.run("CREATE OR REPLACE TABLE one AS SELECT 1 AS n");
    await connection.run("CREATE OR REPLACE TABLE two AS SELECT 'x' AS n");
    const sides = [
      await side("one", `${keyword} one;`),
      await side("two", `${keyword} two`),
    ] as const;
    expect(await rows(countsSql(...sides, ["column_name"]))).toMatchObject([{ first_total: "1" }]);
    expect(await rows(differencesSql(...sides, ["column_name"]))).toMatchObject([{ changed: "1" }]);
    expect(await rows(compareSql(...sides, ["column_name"]))).toContainEqual(
      expect.objectContaining({ column_name: "n", column_name_2: "column_type" }),
    );
  });

  it("counts rows and keys without reading the other columns", async () => {
    const [first, second] = [await january(), await february()];
    const counts = countsSql(first, second, ["City Name"]);
    expect(counts).toContain('SELECT "City Name" FROM (');
    expect(await rows(counts)).toMatchObject([{ first_total: "4", second_total: "4" }]);
    expect(await rows(countsSql(first, second, []))).toMatchObject([
      { first_total: "4", second_total: "4", first_repeated: 0 },
    ]);
  });

  it("says when there's nothing to compare", async () => {
    const [first, second] = [await side("a", "SELECT 1 AS x"), await side("b", "SELECT 1 AS y")];
    expect(() => compareSql(first, second, [])).toThrow("no columns with the same name");
  });
});
