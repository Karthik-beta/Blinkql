// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { abcAnalysis } from "./abc-analysis";

// A tiny order-lines table shaped like the sample: alpha earns three quarters of the revenue,
// beta most of the rest, gamma and delta the tail.
const SAMPLE = `CREATE TABLE sales_lines AS SELECT * FROM (VALUES
  (1, 'alpha', 10, 100.0),
  (2, 'beta', 5, 50.0),
  (3, 'gamma', 2, 25.0),
  (4, 'delta', 1, 20.0)
) AS t(order_id, sku, quantity, unit_price)`;

const expected = [
  { product: "alpha", revenue: 1000, share_pct: 75.76, cumulative_pct: 75.76, abc_class: "A" },
  { product: "beta", revenue: 250, share_pct: 18.94, cumulative_pct: 94.7, abc_class: "B" },
  { product: "gamma", revenue: 50, share_pct: 3.79, cumulative_pct: 98.48, abc_class: "C" },
  { product: "delta", revenue: 20, share_pct: 1.52, cumulative_pct: 100, abc_class: "C" },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("ABC analysis of products by revenue", () => {
  it("runs on the sample", async () => {
    const { rows } = await runTemplate(connection, abcAnalysis);
    expect(rows).toMatchObject(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "sales_lines", {
      sku: "Product code",
      quantity: "Qty",
      unit_price: "Price",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(abcAnalysis, mine);
    expect(mapping).toEqual({
      lines: {
        table: name,
        columns: { sku: "Product code", quantity: "Qty", unit_price: "Price" },
      },
    });
    const { rows } = await runTemplate(connection, abcAnalysis, { mapping });
    expect(rows).toMatchObject(expected);
  });

  it("classes by the cut-offs given", async () => {
    const { rows } = await runTemplate(connection, abcAnalysis, {
      params: { a_cutoff: 50, b_cutoff: 99 },
    });
    expect(rows.map((row) => row.abc_class)).toEqual(["B", "B", "B", "C"]);
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, abcAnalysis);
    expect(columns).toContain(abcAnalysis.chart?.x);
    expect(columns).toContain(abcAnalysis.chart?.y);
  });
});

describe("ABC analysis on the sample data", () => {
  it("ranks every sample SKU by its revenue, with three classes adding up to all of it", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "sales_lines");
      const { rows } = await runTemplate(db, abcAnalysis);
      expect(rows).toHaveLength(200);
      const revenue = rows.map((row) => row.revenue as number);
      expect(revenue).toEqual([...revenue].sort((a, b) => b - a));
      const cumulative = rows.map((row) => row.cumulative_pct as number);
      expect(cumulative).toEqual([...cumulative].sort((a, b) => a - b));
      expect(cumulative.at(-1)).toBe(100);
      const classes = new Set(rows.map((row) => row.abc_class as string));
      expect(classes).toEqual(new Set(["A", "B", "C"]));
    } finally {
      db.closeSync();
    }
  });
});
