// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { defectPareto } from "./defect-pareto";

// A small quality_checks table shaped like the sample: 6 cracks, 4 scratches and 2 dents, 12
// rejects in all. The last seven rows are left out: one has no defect, one rejected nothing, and
// five have a blank defect (empty, spaces-only, tab-only, newline-only and mixed whitespace)
// with rejects that would skew the shares.
const SAMPLE = `CREATE TABLE quality_checks AS SELECT * FROM (VALUES
  (1, 'm1', TIMESTAMP '2026-01-01 08:00', 60, 3, 'Surface scratch'),
  (2, 'm2', TIMESTAMP '2026-01-01 09:00', 50, 1, 'Surface scratch'),
  (3, 'm1', TIMESTAMP '2026-01-02 08:00', 40, 2, 'Burr'),
  (4, 'm2', TIMESTAMP '2026-01-01 10:00', 50, 4, 'Crack'),
  (5, 'm3', TIMESTAMP '2026-01-03 10:00', 10, 2, 'Crack'),
  (6, 'm1', TIMESTAMP '2026-01-04 10:00', 10, 5, NULL),
  (7, 'm1', TIMESTAMP '2026-01-05 10:00', 10, 0, 'Surface scratch'),
  (8, 'm1', TIMESTAMP '2026-01-06 10:00', 10, 7, ''),
  (9, 'm2', TIMESTAMP '2026-01-07 10:00', 10, 3, '   '),
  (10, 'm1', TIMESTAMP '2026-01-08 10:00', 10, 4, E'\\t'),
  (11, 'm2', TIMESTAMP '2026-01-09 10:00', 10, 6, E'\\n'),
  (12, 'm3', TIMESTAMP '2026-01-10 10:00', 10, 8, E' \\t\\n ')
) AS t(check_id, machine_id, checked_at, inspected, rejected, defect_type)`;

const expected = [
  { defect_type: "Crack", rejected: 6n, checks: 2n, share_pct: 50, cumulative_pct: 50 },
  {
    defect_type: "Surface scratch",
    rejected: 4n,
    checks: 2n,
    share_pct: 33.33,
    cumulative_pct: 83.33,
  },
  { defect_type: "Burr", rejected: 2n, checks: 1n, share_pct: 16.67, cumulative_pct: 100 },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("Defect Pareto", () => {
  it("runs on the sample", async () => {
    const { rows } = await runTemplate(connection, defectPareto);
    expect(rows).toMatchObject(expected);
    expect(rows.map((row) => row.machines)).toEqual([2n, 2n, 1n]);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "quality_checks", {
      defect_type: "Reject reason",
      rejected: "scrap",
      machine_id: "Asset",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(defectPareto, mine);
    expect(mapping).toEqual({
      checks: {
        table: name,
        columns: {
          defect_type: "Reject reason",
          rejected: "scrap",
          machine: "Asset",
        },
      },
    });
    const { rows } = await runTemplate(connection, defectPareto, { mapping });
    expect(rows).toMatchObject(expected);
  });

  it("runs without the optional machine", async () => {
    const { rows } = await runTemplate(connection, defectPareto, {
      mapping: {
        checks: {
          table: "quality_checks",
          columns: { defect_type: "defect_type", rejected: "rejected" },
        },
      },
    });
    expect(rows).toMatchObject(expected);
  });

  it("keeps numeric defect codes, including 0, and leaves out a missing code", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await db.run(`CREATE TABLE coded_checks AS SELECT * FROM (VALUES
        (0, 3),
        (0, 2),
        (7, 3),
        (NULL, 9),
        (7, 0)
      ) AS t(defect_code, rejected)`);
      const { rows } = await runTemplate(db, defectPareto, {
        mapping: {
          checks: {
            table: "coded_checks",
            columns: { defect_type: "defect_code", rejected: "rejected" },
          },
        },
      });
      expect(rows.map((row) => String(row.defect_type))).toEqual(["0", "7"]);
      expect(rows.map((row) => Number(row.rejected))).toEqual([5, 3]);
      expect(rows.map((row) => row.share_pct)).toEqual([62.5, 37.5]);
      expect(rows.map((row) => row.cumulative_pct)).toEqual([62.5, 100]);
    } finally {
      db.closeSync();
    }
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, defectPareto);
    expect(columns).toContain(defectPareto.chart?.x);
    expect(columns).toContain(defectPareto.chart?.y);
  });
});

describe("Defect Pareto on the sample data", () => {
  it("ranks every sample defect by its rejects, shares adding up to 100", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "quality_checks");
      const { rows } = await runTemplate(db, defectPareto);
      expect(rows).toHaveLength(5);
      const rejected = rows.map((row) => Number(row.rejected));
      expect(rejected).toEqual([...rejected].sort((a, b) => b - a));
      const cumulative = rows.map((row) => row.cumulative_pct as number);
      expect(cumulative).toEqual([...cumulative].sort((a, b) => a - b));
      expect(cumulative.at(-1)).toBe(100);
      const shares = rows.reduce((total, row) => total + (row.share_pct as number), 0);
      expect(shares).toBeCloseTo(100, 1);
    } finally {
      db.closeSync();
    }
  });
});
