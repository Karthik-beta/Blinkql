// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { conversionByDevice } from "./conversion-by-device";

// S1 has no device and buys; S2 buys twice; S3 only views; S4 adds to the cart.
const SAMPLE = `CREATE TABLE web_events AS SELECT * FROM (VALUES
  ('S1', 'page_view', NULL), ('S1', 'purchase', NULL),
  ('S2', 'page_view', 'mobile'), ('S2', 'purchase', 'mobile'), ('S2', 'purchase', 'mobile'),
  ('S3', 'page_view', 'mobile'),
  ('S4', 'page_view', 'desktop'), ('S4', 'add_to_cart', 'desktop')
) AS t(session_id, event, device)`;

const expected = [
  { device: "(none)", sessions: 1n, converted_sessions: 1n, conversion_pct: 100 },
  { device: "mobile", sessions: 2n, converted_sessions: 1n, conversion_pct: 50 },
  { device: "desktop", sessions: 1n, converted_sessions: 0n, conversion_pct: 0 },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("Conversion rate by device", () => {
  it("counts each session once per device, highest rate first", async () => {
    const { rows } = await runTemplate(connection, conversionByDevice);
    expect(rows).toEqual(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "web_events", {
      session_id: "Visit ID",
      event: "Event Name",
      device: "Device Type",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(conversionByDevice, mine);
    expect(mapping).toEqual({
      events: {
        table: name,
        columns: { session: "Visit ID", event: "Event Name", device: "Device Type" },
      },
    });
    const { rows } = await runTemplate(connection, conversionByDevice, { mapping });
    expect(rows).toEqual(expected);
  });

  it("counts the conversion event it's given", async () => {
    const { rows } = await runTemplate(connection, conversionByDevice, {
      params: { conversion_event: "add_to_cart" },
    });
    expect(rows.map((row) => row.device)).toEqual(["desktop", "(none)", "mobile"]);
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, conversionByDevice);
    expect(columns).toContain(conversionByDevice.chart?.x);
    expect(columns).toContain(conversionByDevice.chart?.y);
  });
});

describe("Conversion rate by device on the sample data", () => {
  it("returns a row for each of the three devices", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "web_events");
      const { rows } = await runTemplate(db, conversionByDevice);
      expect(rows.map((row) => row.device)).toEqual(["desktop", "tablet", "mobile"]);
      expect(rows.reduce((sum, row) => sum + Number(row.sessions), 0)).toBe(10000);
    } finally {
      db.closeSync();
    }
  });
});
