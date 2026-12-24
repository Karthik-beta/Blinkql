// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { hoursWorked } from "./hours-worked";

// A small attendance table shaped like the sample: OP-1 works two 8-hour shifts, one of them a
// night shift ending the next day, OP-2 works 6 hours and has a shift still open, OP-3 has only
// an open shift, and OP-4 has one complete 8-hour shift plus a row with no clock-in (a clock-out
// with nothing to measure) that must not count as a completed shift.
const SAMPLE = `CREATE TABLE attendance AS SELECT * FROM (VALUES
  ('OP-1', 'C', TIMESTAMP '2026-01-01 22:00', TIMESTAMP '2026-01-02 06:00'),
  ('OP-1', 'A', TIMESTAMP '2026-01-02 14:00', TIMESTAMP '2026-01-02 22:00'),
  ('OP-2', 'A', TIMESTAMP '2026-01-01 06:00', TIMESTAMP '2026-01-01 12:00'),
  ('OP-2', 'B', TIMESTAMP '2026-01-01 14:00', NULL),
  ('OP-3', 'A', TIMESTAMP '2026-01-01 06:00', NULL),
  ('OP-4', 'A', TIMESTAMP '2026-01-01 08:00', TIMESTAMP '2026-01-01 16:00'),
  ('OP-4', 'B', NULL, TIMESTAMP '2026-01-01 16:00')
) AS t(operator_id, shift, clock_in, clock_out)`;

const expected = [
  { operator_id: "OP-1", shifts: 2n, hours: 16, avg_shift_hours: 8, open_shifts: 0n },
  { operator_id: "OP-4", shifts: 1n, hours: 8, avg_shift_hours: 8, open_shifts: 0n },
  { operator_id: "OP-2", shifts: 1n, hours: 6, avg_shift_hours: 6, open_shifts: 1n },
  { operator_id: "OP-3", shifts: 0n, hours: 0, avg_shift_hours: null, open_shifts: 1n },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("Hours worked per operator", () => {
  it("runs on the sample", async () => {
    const { rows } = await runTemplate(connection, hoursWorked);
    expect(rows).toEqual(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "attendance", {
      operator_id: "Employee",
      clock_in: "Punch in",
      clock_out: "Check out",
      shift: "Shift name",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(hoursWorked, mine);
    expect(mapping).toEqual({
      attendance: {
        table: name,
        columns: {
          operator_id: "Employee",
          clock_in: "Punch in",
          clock_out: "Check out",
          shift: "Shift name",
        },
      },
    });
    const { rows } = await runTemplate(connection, hoursWorked, { mapping });
    expect(rows).toEqual(expected);
  });

  it("runs without the optional shift", async () => {
    const { rows } = await runTemplate(connection, hoursWorked, {
      mapping: {
        attendance: {
          table: "attendance",
          columns: { operator_id: "operator_id", clock_in: "clock_in", clock_out: "clock_out" },
        },
      },
    });
    expect(rows).toEqual(expected);
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, hoursWorked);
    expect(columns).toContain(hoursWorked.chart?.x);
    expect(columns).toContain(hoursWorked.chart?.y);
  });
});

describe("Hours worked per operator on the sample data", () => {
  it("totals every sample operator, most hours first, with no open shifts", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "attendance");
      const { rows } = await runTemplate(db, hoursWorked);
      expect(rows.length).toBeGreaterThan(1);
      expect(new Set(rows.map((row) => row.operator_id)).size).toBe(rows.length);
      const hours = rows.map((row) => row.hours as number);
      expect(hours).toEqual([...hours].sort((a, b) => b - a));
      expect(hours.every((value) => value > 0)).toBe(true);
      expect(rows.every((row) => row.open_shifts === 0n && (row.shifts as bigint) > 0n)).toBe(true);
    } finally {
      db.closeSync();
    }
  });
});
