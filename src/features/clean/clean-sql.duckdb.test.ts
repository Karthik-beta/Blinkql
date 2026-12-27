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
    expect(preview).toEqual({ total: "5", affected: "2", examples: ["n/a"] });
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

  it("chains steps after a query that has its own WITH and a table called step_0", async () => {
    await connection.run("CREATE TABLE step_0 AS SELECT ' a ' AS name");
    const own = "WITH x AS (FROM step_0) SELECT * FROM x;";
    const name = text("name");
    const once = addStep(own, { kind: "trim" }, name, [name]);
    const twice = addStep(once, { kind: "case", to: "upper" }, name, [name]);
    expect(await rows(twice)).toEqual([{ name: "A" }]);
  });
});
