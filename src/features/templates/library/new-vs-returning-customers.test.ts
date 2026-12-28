// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { newVsReturningCustomers } from "./new-vs-returning-customers";

// A small orders table shaped like the sample. C-A is new in January and returns in February
// (twice that month, so they count once but both totals count). C-C is new in February.
// O6 has no customer and O7 has no order date; both must be excluded.
const SAMPLE = `CREATE TABLE orders AS SELECT * FROM (VALUES
  ('O1', 'C-A', DATE '2026-01-05', 10.00::DECIMAL(10, 2)),
  ('O2', 'C-B', DATE '2026-01-20', 30.00::DECIMAL(10, 2)),
  ('O3', 'C-A', DATE '2026-02-01', 25.00::DECIMAL(10, 2)),
  ('O4', 'C-A', DATE '2026-02-15', 5.00::DECIMAL(10, 2)),
  ('O5', 'C-C', DATE '2026-02-10', 15.00::DECIMAL(10, 2)),
  ('O6', NULL, DATE '2026-01-10', 100.00::DECIMAL(10, 2)),
  ('O7', 'C-D', NULL, 50.00::DECIMAL(10, 2))
) AS t(order_id, customer_id, ordered_at, total)`;

// Only O1-O5 contribute: O6 and O7 are left out, so their totals and C-D never appear.
const expected = [
  {
    month: new Date("2026-01-01"),
    new_customers: 2n,
    returning_customers: 0n,
    new_revenue: 40,
    returning_revenue: 0,
    returning_pct: 0,
  },
  {
    month: new Date("2026-02-01"),
    new_customers: 1n,
    returning_customers: 1n,
    new_revenue: 15,
    returning_revenue: 30,
    returning_pct: 50,
  },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("New vs returning customers by month", () => {
  it("runs on the sample", async () => {
    const { rows } = await runTemplate(connection, newVsReturningCustomers);
    expect(rows).toEqual(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "orders", {
      customer_id: "Client",
      ordered_at: "Order Date",
      total: "Amount",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(newVsReturningCustomers, mine);
    expect(mapping).toEqual({
      orders: {
        table: name,
        columns: { customer: "Client", ordered_at: "Order Date", total: "Amount" },
      },
    });
    const { rows } = await runTemplate(connection, newVsReturningCustomers, { mapping });
    expect(rows).toEqual(expected);
  });

  it("charts a column of its result", async () => {
    const { columns } = await runTemplate(connection, newVsReturningCustomers);
    expect(columns).toContain(newVsReturningCustomers.chart?.x);
    expect(columns).toContain(newVsReturningCustomers.chart?.y);
  });
});

describe("New vs returning customers by month on the sample data", () => {
  it("classifies every customer once as new and splits each month's revenue", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "orders");
      const { rows } = await runTemplate(db, newVsReturningCustomers);

      // One row per calendar month in the year-long sample.
      expect(new Set(rows.map((row) => (row.month as Date).getTime())).size).toBe(12);
      expect(rows).toHaveLength(12);

      // Every distinct customer is "new" in exactly one month, so the new-customer total
      // across all months equals the number of distinct customers in the sample.
      const total = await (
        await db.runAndReadAll(
          "SELECT count(DISTINCT customer_id) AS customers, round(sum(total), 2) AS revenue FROM orders",
        )
      ).getRowObjectsJS();
      const distinctCustomers = Number(total[0]?.customers);
      const totalRevenue = Number(total[0]?.revenue);
      expect(rows.reduce((sum, row) => sum + Number(row.new_customers), 0)).toBe(distinctCustomers);

      // Count distinct active customers per month straight from the original orders table. Every
      // active customer must be classified once, either as new or as returning.
      const monthlyActive = new Map(
        (
          await (
            await db.runAndReadAll(
              `SELECT CAST(date_trunc('month', ordered_at) AS DATE) AS month,
                      count(DISTINCT customer_id) AS active
               FROM orders
               GROUP BY 1
               ORDER BY 1`,
            )
          ).getRowObjectsJS()
        ).map((row) => [(row.month as Date).getTime(), Number(row.active)]),
      );
      expect(monthlyActive.size).toBe(12);

      // The first month has no one to return yet; later months can have both.
      const [first, ...rest] = rows;
      expect(Number(first?.returning_customers)).toBe(0);
      expect(Number(first?.new_customers)).toBeGreaterThan(0);

      let revenueSum = 0;
      for (const row of rows) {
        const newCustomers = Number(row.new_customers);
        const returningCustomers = Number(row.returning_customers);
        const active = newCustomers + returningCustomers;
        expect(active).toBe(monthlyActive.get((row.month as Date).getTime()));
        const newRevenue = row.new_revenue as number;
        const returningRevenue = row.returning_revenue as number;
        const returningPct = row.returning_pct as number;

        expect(active).toBeGreaterThan(0);
        expect(newCustomers).toBeGreaterThanOrEqual(0);
        expect(returningCustomers).toBeGreaterThanOrEqual(0);
        // returning_pct = returning distinct customers / all distinct active customers * 100.
        expect(returningPct).toBeCloseTo((returningCustomers / active) * 100, 1);
        expect(returningPct).toBeGreaterThanOrEqual(0);
        expect(returningPct).toBeLessThanOrEqual(100);

        // Every order's total is classified as new or returning revenue.
        expect(newRevenue).toBeGreaterThanOrEqual(0);
        expect(returningRevenue).toBeGreaterThanOrEqual(0);
        revenueSum += newRevenue + returningRevenue;
      }
      // The sample is built with repeat customers, so later months really do have returners.
      expect(rest.some((row) => Number(row.returning_customers) > 0)).toBe(true);

      // The per-month revenue split accounts for all order revenue in the sample.
      expect(revenueSum).toBeCloseTo(totalRevenue, 2);
    } finally {
      db.closeSync();
    }
  });
});
