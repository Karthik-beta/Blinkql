// @vitest-environment node
// Runs the steps in Node's DuckDB, to show that they work and give the right values.
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isSingleRead } from "@/engine/read-only";
import { addStep, type CleanColumn, type CleanUp, previewSql } from "./clean-sql";

const PEOPLE = `SELECT * FROM (VALUES
  (1, ' ann LEE ', '5', '31/12/2026', DATE '2026-01-01', 1.5),
  (2, 'bob', 'n/a', '1-2-26', NULL, NULL),
  (3, NULL, '', 'soon', NULL, 2.5),
  (4, '  ', '7.6', NULL, NULL, NULL),
  (5, 'bob', 'n/a', '1.2.2026', NULL, NULL)
) AS t(id, "Full Name", qty, day, paid, price) -- a comment`;
const columns = ["id", "Full Name", "qty", "day", "paid", "price"].map((name) => ({ name }));
const text = (name: string): CleanColumn => ({ name, kind: "text" });

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
});

afterAll(() => connection.closeSync());

async function rows(sql: string) {
  return (await connection.runAndReadAll(sql)).getRowObjectsJson();
}

/** The column's values after `cleanUp`, and what the preview said about it. */
async function clean(cleanUp: CleanUp, column: CleanColumn) {
  const sql = addStep(PEOPLE, cleanUp, column, columns);
  expect(isSingleRead(sql)).toBe(true);
  const result = await rows(sql);
  const [preview] = await rows(previewSql(PEOPLE, cleanUp, column));
  return { result, values: result.map((row) => row[column.name]), preview };
}

describe("clean-up steps", () => {
  it("trims spaces", async () => {
    const { values, preview } = await clean({ kind: "trim" }, text("Full Name"));
    expect(values).toEqual(["ann LEE", "bob", null, "", "bob"]);
    expect(preview).toEqual({ total: "5", affected: "2" });
  });

  it("changes case", async () => {
    const words = await clean({ kind: "case", to: "words" }, text("Full Name"));
    expect(words.values).toEqual([" Ann Lee ", "Bob", null, "  ", "Bob"]);
    expect(words.preview).toEqual({ total: "5", affected: "3" });
    const upper = await clean({ kind: "case", to: "upper" }, text("Full Name"));
    expect(upper.values[1]).toBe("BOB");
  });

  it("fills blanks: NULL, empty and only spaces in text, NULL in other columns", async () => {
    const name = await clean({ kind: "fill", value: "it's $x" }, text("Full Name"));
    expect(name.values).toEqual([" ann LEE ", "bob", "it's $x", "it's $x", "bob"]);
    expect(name.preview).toEqual({ total: "5", affected: "2" });
    const price = await clean({ kind: "fill", value: "0" }, { name: "price", kind: "number" });
    expect(price.values.map(Number)).toEqual([1.5, 0, 2.5, 0, 0]);
    const paid = await clean(
      { kind: "fill", value: "2026-02-03" },
      { name: "paid", kind: "temporal" },
    );
    expect(paid.values.slice(0, 2)).toEqual(["2026-01-01", "2026-02-03"]);
  });

  it("splits into new columns at the end, keeping the original", async () => {
    const taken = [...columns, { name: "FULL NAME_1" }];
    const cleanUp: CleanUp = { kind: "split", at: " ", parts: 3 };
    const [first] = await rows(addStep(PEOPLE, cleanUp, text("Full Name"), taken));
    expect(Object.entries(first ?? {}).slice(-3)).toEqual([
      ["Full Name_1_2", null],
      ["Full Name_2", "ann"],
      ["Full Name_3", "LEE"],
    ]);
    expect(first?.["Full Name"]).toBe(" ann LEE ");
    expect(await rows(previewSql(PEOPLE, cleanUp, text("Full Name")))).toEqual([
      { total: "5", affected: "2", most_parts: "4" },
    ]);
  });

  it("changes type and counts the values that can't be converted", async () => {
    const number: CleanUp = { kind: "type", to: "DOUBLE", dateOrder: "year" };
    const { values, preview } = await clean(number, text("qty"));
    expect(values).toEqual([5, null, null, 7.6, null]);
    // An empty value isn't a failure.
    expect(preview).toEqual({
      total: "5",
      affected: "2",
      examples: ["n/a"],
      lossy: "0",
      lossy_examples: null,
    });
    const asText = await clean({ ...number, to: "VARCHAR" }, { name: "id", kind: "number" });
    expect(asText.values[0]).toBe("1");
  });

  it("reads dates in the order chosen, with two- or four-digit years", async () => {
    const day = await clean({ kind: "type", to: "DATE", dateOrder: "day" }, text("day"));
    expect(day.values).toEqual(["2026-12-31", "2026-02-01", null, null, "2026-02-01"]);
    expect(day.preview).toMatchObject({ affected: "1", examples: ["soon"] });
    const month = await clean({ kind: "type", to: "DATE", dateOrder: "month" }, text("day"));
    expect(month.values).toEqual([null, "2026-01-02", null, null, "2026-01-02"]);
    expect(month.preview?.affected).toBe("2");
  });

  it("removes duplicates of a column, keeping the first, the order and the blanks", async () => {
    const { result, preview } = await clean(
      { kind: "duplicates", same: "column" },
      text("Full Name"),
    );
    expect(result.map(({ id }) => id)).toEqual([1, 2, 3, 4]);
    expect(Object.keys(result[0] ?? {})).toEqual(columns.map(({ name }) => name));
    expect(preview).toEqual({ total: "5", affected: "1" });
  });

  it("removes rows that repeat in every column", async () => {
    const sql = `${PEOPLE}\nUNION ALL SELECT 2, 'bob', 'n/a', '1-2-26', NULL, NULL`;
    const cleanUp: CleanUp = { kind: "duplicates", same: "row" };
    const result = await rows(addStep(sql, cleanUp, text("Full Name"), columns));
    expect(result.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5]);
    expect(await rows(previewSql(sql, cleanUp, text("Full Name")))).toEqual([
      { total: "6", affected: "1" },
    ]);
  });

  it("compares whole rows even when a column has a step's name", async () => {
    // The SQL doesn't mention the column, so the step can't be named around it.
    await connection.run(
      "CREATE TABLE parts AS SELECT * FROM (VALUES (1, 'a'), (1, 'b'), (1, 'b')) AS t(step_0, x)",
    );
    const sql = "SELECT * FROM parts";
    const cleanUp: CleanUp = { kind: "duplicates", same: "row" };
    const all = [{ name: "step_0" }, { name: "x" }];
    expect(await rows(addStep(sql, cleanUp, text("x"), all))).toEqual([
      { step_0: 1, x: "a" },
      { step_0: 1, x: "b" },
    ]);
  });

  it("keeps the first duplicate in the order the grid is sorted", async () => {
    const sql = "SELECT * FROM (VALUES ('a', 1), ('a', 3), ('a', 2)) AS t(x, n)";
    const all = [{ name: "x" }, { name: "n" }];
    const cleanUp: CleanUp = { kind: "duplicates", same: "column" };
    const sorted = addStep(sql, cleanUp, text("x"), all, { column: "n", direction: "desc" });
    expect(await rows(sorted)).toEqual([{ x: "a", n: 3 }]);
  });

  it("takes only a four-digit year for year-first dates and times", async () => {
    const sql = "SELECT unnest(['1/2/26', '2026-02-03', ' 2026/2/3', '26-02-03']) AS day";
    for (const to of ["DATE", "TIMESTAMP"] as const) {
      const cleanUp: CleanUp = { kind: "type", to, dateOrder: "year" };
      const result = await rows(addStep(sql, cleanUp, text("day"), [{ name: "day" }]));
      expect(result.map(({ day }) => day && String(day).slice(0, 10))).toEqual([
        null,
        "2026-02-03",
        "2026-02-03",
        null,
      ]);
      const [preview] = await rows(previewSql(sql, cleanUp, text("day")));
      expect(preview?.affected).toBe("2");
    }
  });

  it("counts the numbers that lose digits or leading zeros", async () => {
    const sql = `SELECT unnest(['12345678901234567890', '00123', '0.50', '1.5e3', '-7', '0',
      '9007199254740992', '0.1234567890123456789', 'n/a']) AS code`;
    const preview = async (to: "DOUBLE" | "BIGINT", from = sql, column = text("code")) =>
      (await rows(previewSql(from, { kind: "type", to, dateOrder: "year" }, column)))[0];
    const number = await preview("DOUBLE");
    expect(number).toMatchObject({ affected: "1", lossy: "3" });
    expect([number?.lossy_examples].flat().sort()).toEqual([
      "0.1234567890123456789",
      "00123",
      "12345678901234567890",
    ]);
    // Too long for a whole number is a failure, and rounding is what was asked for.
    expect(await preview("BIGINT")).toMatchObject({ affected: "2", lossy: "1" });
    const id = "SELECT 9007199254740993 AS id";
    expect(await preview("DOUBLE", id, { name: "id", kind: "number" })).toMatchObject({
      lossy: "1",
    });
  });

  it("works on JSON and UUID columns, which are read as text", async () => {
    const uuid = "00000000-0000-0000-0000-00000000000a";
    const sql = `SELECT '${uuid}'::UUID AS v UNION ALL SELECT NULL`;
    const json = `SELECT '{"a":1}'::JSON AS v UNION ALL SELECT NULL`;
    const cleanUps: CleanUp[] = [
      { kind: "trim" },
      { kind: "case", to: "upper" },
      { kind: "case", to: "words" },
      { kind: "fill", value: "none" },
      { kind: "split", at: "-", parts: 2 },
      { kind: "type", to: "DATE", dateOrder: "year" },
      { kind: "type", to: "DATE", dateOrder: "day" },
      { kind: "type", to: "DOUBLE", dateOrder: "year" },
      { kind: "duplicates", same: "column" },
      { kind: "duplicates", same: "row" },
    ];
    for (const query of [sql, json]) {
      for (const cleanUp of cleanUps) {
        await rows(previewSql(query, cleanUp, text("v")));
        expect(await rows(addStep(query, cleanUp, text("v"), [{ name: "v" }]))).toHaveLength(2);
      }
    }
    const filled = addStep(sql, { kind: "fill", value: "none" }, text("v"), [{ name: "v" }]);
    expect(await rows(filled)).toEqual([{ v: uuid }, { v: "none" }]);
  });

  it("capitalises words next to a column called word", async () => {
    const sql = "SELECT 'ann lee' AS name, 'x' AS Word";
    const cleanUp: CleanUp = { kind: "case", to: "words" };
    const all = [{ name: "name" }, { name: "Word" }];
    expect(await rows(addStep(sql, cleanUp, text("name"), all))).toEqual([
      { name: "Ann Lee", Word: "x" },
    ]);
    expect((await rows(previewSql(sql, cleanUp, text("name"))))[0]?.affected).toBe("1");
  });

  it("fills numbers however they're typed", async () => {
    for (const [value, filled] of [
      [".5", 0.5],
      ["05", 5],
      ["-1.5e2", -150],
    ] as const) {
      const price = await clean({ kind: "fill", value }, { name: "price", kind: "number" });
      expect(Number(price.values[1])).toBe(filled);
    }
  });

  it("adds steps under a comment that ends with a parenthesis", async () => {
    const name = text("name");
    const once = addStep("SELECT ' a ' AS name", { kind: "trim" }, name, [name]);
    const noted = once.replace(/SELECT \* FROM step_1$/, "-- checked (Ann)\n$&");
    const twice = addStep(noted, { kind: "case", to: "upper" }, name, [name]);
    expect(await rows(twice)).toEqual([{ name: "A" }]);
  });

  it.each(["SUMMARIZE", "DESCRIBE"])("cleans up what %s gives", async (keyword) => {
    await connection.run("CREATE OR REPLACE TABLE described AS SELECT 1 AS n");
    const sql = `${keyword} described;`;
    const column = text("column_name");
    const upper: CleanUp = { kind: "case", to: "upper" };
    expect((await rows(addStep(sql, upper, column, [column])))[0]?.column_name).toBe("N");
    expect((await rows(previewSql(sql, upper, column)))[0]?.affected).toBe("1");
  });

  it("chains steps after a query that has its own WITH and a table called step_0", async () => {
    await connection.run("CREATE TABLE step_0 AS SELECT ' a ' AS name");
    const own = "WITH x AS (FROM step_0) SELECT * FROM x;";
    const name = text("name");
    const once = addStep(own, { kind: "trim" }, name, [name]);
    const twice = addStep(once, { kind: "case", to: "upper" }, name, [name]);
    expect(await rows(twice)).toEqual([{ name: "A" }]);
  });
});
