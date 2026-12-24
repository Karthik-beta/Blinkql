// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap, renderTemplate } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { freightSpend } from "./freight-spend";

// A small shipments table shaped like the sample: in July X spends 400 of 600 and Y 200, in
// August Y spends 500 of 600 and X 100, and in January both carriers ship free, so the month
// totals zero and no share can be computed.
const SAMPLE = `CREATE TABLE shipments AS SELECT * FROM (VALUES
  ('S1', 'X', DATE '2026-07-03', 100.0),
  ('S2', 'X', DATE '2026-07-20', 300.0),
  ('S3', 'Y', DATE '2026-07-15', 200.0),
  ('S4', 'Y', DATE '2026-08-02', 500.0),
  ('S5', 'X', DATE '2026-08-25', 100.0),
  ('S6', 'X', DATE '2026-01-10', 0.0),
  ('S7', 'Y', DATE '2026-01-20', 0.0)
) AS t(shipment_id, carrier, ship_date, freight_cost)`;

const expected = [
  { carrier: "X", shipments: 1n, spend: 0, share_pct: null },
  { carrier: "Y", shipments: 1n, spend: 0, share_pct: null },
  { carrier: "X", shipments: 2n, spend: 400, share_pct: 66.67 },
  { carrier: "Y", shipments: 1n, spend: 200, share_pct: 33.33 },
  { carrier: "Y", shipments: 1n, spend: 500, share_pct: 83.33 },
  { carrier: "X", shipments: 1n, spend: 100, share_pct: 16.67 },
];

const expectedMonths = [
  "2026-01-01",
  "2026-01-01",
  "2026-07-01",
  "2026-07-01",
  "2026-08-01",
  "2026-08-01",
];

const months = (rows: Record<string, unknown>[]) =>
  rows.map((row) => (row.month as Date).toISOString().slice(0, 10));

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("Freight spend by month and carrier", () => {
  it("runs on the sample", async () => {
    const { rows } = await runTemplate(connection, freightSpend);
    expect(months(rows)).toEqual(expectedMonths);
    expect(rows).toMatchObject(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "shipments", {
      carrier: "Haulier",
      ship_date: "Shipped on",
      freight_cost: "Freight Charge",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(freightSpend, mine);
    expect(mapping).toEqual({
      shipments: {
        table: name,
        columns: {
          ship_date: "Shipped on",
          carrier: "Haulier",
          cost: "Freight Charge",
        },
      },
    });
    const { rows } = await runTemplate(connection, freightSpend, { mapping });
    expect(months(rows)).toEqual(expectedMonths);
    expect(rows).toMatchObject(expected);
  });

  it("returns month as a DATE, not a timestamp", async () => {
    const tables = await catalogTables(connection);
    const mapping = autoMap(freightSpend, tables);
    const sql = renderTemplate(freightSpend, mapping);
    const reader = await connection.runAndReadAll(
      `SELECT typeof(month) AS month_type FROM (${sql}) LIMIT 1`,
    );
    expect(reader.getRowsJS()).toEqual([["DATE"]]);
  });

  it("returns a null share when charges and credits cancel out to a zero balance", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await db.run(`CREATE TABLE shipments AS SELECT * FROM (VALUES
        ('S1', 'X', DATE '2026-02-03', 0.10),
        ('S2', 'Y', DATE '2026-02-10', 0.20),
        ('S3', 'Z', DATE '2026-02-15', -0.30)
      ) AS t(shipment_id, carrier, ship_date, freight_cost)`);
      const { rows } = await runTemplate(db, freightSpend, {
        mapping: {
          shipments: {
            table: "shipments",
            columns: { ship_date: "ship_date", carrier: "carrier", cost: "freight_cost" },
          },
        },
      });
      expect(rows.map((row) => row.carrier)).toEqual(["Y", "X", "Z"]);
      expect(rows.map((row) => row.spend)).toEqual([0.2, 0.1, -0.3]);
      expect(rows.map((row) => row.share_pct)).toEqual([null, null, null]);
    } finally {
      db.closeSync();
    }
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, freightSpend);
    expect(columns).toContain(freightSpend.chart?.x);
    expect(columns).toContain(freightSpend.chart?.y);
  });
});

describe("Freight spend by month and carrier on the sample data", () => {
  it("covers July to September 2026 for every carrier, shares summing to 100 a month", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "shipments");
      const { rows } = await runTemplate(db, freightSpend);
      expect(rows).toHaveLength(15);
      expect(new Set(rows.map((row) => row.carrier)).size).toBe(5);
      const byMonth = months(rows);
      expect(new Set(byMonth)).toEqual(new Set(["2026-07-01", "2026-08-01", "2026-09-01"]));
      expect(byMonth).toEqual([...byMonth].sort());
      for (const month of new Set(byMonth)) {
        const inMonth = rows.filter((_row, index) => byMonth[index] === month);
        const spends = inMonth.map((row) => row.spend as number);
        expect(spends).toEqual([...spends].sort((a, b) => b - a));
        const shares = inMonth.reduce((total, row) => total + (row.share_pct as number), 0);
        expect(shares).toBeCloseTo(100, 1);
      }
    } finally {
      db.closeSync();
    }
  });
});
