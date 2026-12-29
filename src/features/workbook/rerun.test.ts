// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Catalog } from "@/features/catalog/catalog";
import { quoteIdentifier } from "@/features/catalog/formats";
import { readsOnlyLoadedTables } from "@/features/share/loaded-tables-only";
import type { CatalogTable } from "@/features/templates/template";
import { catalogTables } from "@/features/templates/test-utils";
import {
  matchColumns,
  matchedSelect,
  matchProblems,
  matchTable,
  needsMatching,
  wantedTable,
} from "./rerun";

let connection: DuckDBConnection;
beforeEach(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
});
afterEach(() => connection.closeSync());

const sales = {
  name: "sales",
  columns: { region: "VARCHAR", order_id: "BIGINT", total: "DOUBLE" },
};
const wanted = wantedTable(sales, 0);
const table = (name: string, columns: Record<string, string>): CatalogTable => ({
  name,
  columns: Object.entries(columns).map(([column, type]) => ({ name: column, type })),
});
const rows = async (sql: string) => (await connection.runAndReadAll(sql)).getRowObjectsJS();

/** Makes the view the dialog would for `workbookTable`, matched automatically. */
async function matchAutomatically(workbookTable: typeof sales | Parameters<typeof wantedTable>[0]) {
  const tables = await catalogTables(connection);
  const wanted = wantedTable(workbookTable, 0);
  const mapped = matchTable(wanted, tables);
  const source = tables.find(({ name }) => name === mapped?.table);
  if (!mapped || !source) throw new Error("No table matches");
  await connection.run(
    `CREATE VIEW ${quoteIdentifier(workbookTable.name)} AS ${matchedSelect(wanted, mapped, source)}`,
  );
  return matchProblems(wanted, mapped, source);
}

describe("matching a workbook's tables to a new file", () => {
  it("runs a query unchanged on a table with another name and renamed columns", async () => {
    await connection.run(
      `CREATE TABLE sales_dec AS SELECT 'North' AS "Region", 7::BIGINT AS "Order ID", 2.5::DOUBLE AS total, 'new' AS note`,
    );
    expect(await matchAutomatically(sales)).toEqual([]);
    expect(await rows("SELECT region, order_id, total, note FROM sales")).toEqual([
      { region: "North", order_id: 7n, total: 2.5, note: "new" },
    ]);
    expect(await rows('SELECT "Region" FROM sales_dec')).toHaveLength(1);
  });

  it("quotes reserved words and quotes in names", async () => {
    await connection.run(
      `CREATE TABLE "new ""select""" AS SELECT 1 AS "GROUP", 2 AS "a ""b"" c", 3 AS "from"`,
    );
    await matchAutomatically({
      name: 'order "x"; DROP TABLE t',
      columns: { group: "INTEGER", 'a_"b"_c': "INTEGER" },
    });
    expect(
      await rows(`SELECT "group", "a_""b""_c", "from" FROM "order ""x""; DROP TABLE t"`),
    ).toEqual([{ group: 1, 'a_"b"_c': 2, from: 3 }]);
  });

  it("leaves out a missing column and says what that breaks", async () => {
    await connection.run(
      "CREATE TABLE sales_dec AS SELECT 'North' AS region, 7::BIGINT AS order_id",
    );
    expect((await matchAutomatically(sales)).map(({ message }) => message)).toEqual([
      "Queries that use total will fail.",
    ]);
    expect(await rows("SELECT region FROM sales")).toEqual([{ region: "North" }]);
    await expect(connection.run("SELECT total FROM sales")).rejects.toThrow("total");
  });

  it("points out a column whose type changed", () => {
    const messages = (columns: Record<string, string>) => {
      const found = table("t", columns);
      const mapped = { table: "t", columns: matchColumns(wanted, found) };
      return matchProblems(wanted, mapped, found).map(({ message }) => message);
    };
    expect(messages({ region: "VARCHAR", order_id: "INTEGER", total: "DECIMAL(9,2)" })).toEqual([]);
    expect(messages({ region: "VARCHAR", order_id: "BIGINT", Total: "VARCHAR" })).toEqual([
      "total was DOUBLE in the workbook, and Total is VARCHAR.",
    ]);
    const paid = wantedTable({ name: "t", columns: { paid: "BOOLEAN" } }, 0);
    expect(
      matchProblems(paid, { table: "t", columns: { c0: "paid" } }, table("t", { paid: "DATE" })),
    ).toHaveLength(1);
  });

  it("lets a matched column take the name of another column in the new table", async () => {
    await connection.run("CREATE TABLE sales_dec AS SELECT 1 AS total, 2 AS net_total, 3 AS id");
    const [source] = await catalogTables(connection);
    if (!source) throw new Error("No table");
    const mapped = { table: "sales_dec", columns: { c1: "id", c2: "net_total" } };
    expect(await rows(matchedSelect(wanted, mapped, source))).toEqual([{ order_id: 3, total: 2 }]);
  });

  it("prefers the same name, and never guesses between two that match equally", () => {
    const match = (columns: Record<string, string>, table_ = wanted) =>
      matchColumns(table_, table("t", columns));
    expect(match({ "Order ID": "BIGINT", ORDER_ID: "BIGINT" })).toEqual({ c1: "ORDER_ID" });
    expect(match({ "Order ID": "BIGINT", "order-id": "BIGINT" })).toEqual({});
    const twoAlike = wantedTable({ name: "t", columns: { order_id: "INT", "order id": "INT" } }, 0);
    expect(match({ OrderID: "BIGINT" }, twoAlike)).toEqual({});

    const nov = table("sales_nov", sales.columns);
    const dec = table("sales_dec", sales.columns);
    expect(matchTable(wanted, [nov, dec])).toBeUndefined();
    expect(matchTable(wanted, [table("plants", { region: "VARCHAR" }), dec])?.table).toBe(
      "sales_dec",
    );
    expect(matchTable(wanted, [table("other", { x: "DATE" })])).toBeUndefined();
  });

  it("needs matching unless a table of that name has every column", () => {
    const catalog = (...tables: CatalogTable[]) => ({ tables, created: [] }) as unknown as Catalog;
    expect(needsMatching([sales], catalog())).toBe(true);
    expect(needsMatching([sales], catalog(table("sales", { region: "VARCHAR" })))).toBe(true);
    expect(needsMatching([sales], catalog(table("SALES", { ...sales.columns, x: "DATE" })))).toBe(
      false,
    );
  });

  it("doesn't get a query past the check for reading beyond the loaded tables", async () => {
    const address = "https://example.com/a.csv";
    await connection.run("CREATE TABLE sales_dec AS SELECT 1 AS region");
    await matchAutomatically({ name: address, columns: { region: "INTEGER" } });
    const [row] = await rows(`SELECT json_serialize_sql('FROM "${address}"') AS sql`);
    expect(readsOnlyLoadedTables(String(row?.sql))).toBe(false);
  });
});
