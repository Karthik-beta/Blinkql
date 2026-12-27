import { describe, expect, it } from "vitest";
import { addStep, type CleanColumn, type CleanUp } from "./clean-sql";

const city: CleanColumn = { name: "city", kind: "text" };
const columns = [city, { name: "qty" }];
const trim: CleanUp = { kind: "trim" };

const ONE = `WITH step_0 AS (
SELECT * FROM orders WHERE region = $region
),
-- Trim spaces: city
step_1 AS (
  SELECT * REPLACE (trim(CAST(city AS VARCHAR)) AS city)
  FROM step_0
)
SELECT * FROM step_1`;

describe("addStep", () => {
  it("makes the query step_0 and adds later steps after the last", () => {
    expect(addStep("SELECT * FROM orders WHERE region = $region;\n", trim, city, columns)).toBe(
      ONE,
    );
    const two = addStep(`${ONE};`, { kind: "case", to: "upper" }, city, columns);
    expect(two).toBe(
      ONE.replace(
        "\nSELECT * FROM step_1",
        `,
-- Change case: city
step_2 AS (
  SELECT * REPLACE (upper(CAST(city AS VARCHAR)) AS city)
  FROM step_1
)
SELECT * FROM step_2`,
      ),
    );
  });

  it("follows on after Format SQL has laid the query out differently", () => {
    const formatted = ONE.replace("SELECT * FROM step_1", "SELECT\n  *\nFROM\n  step_1");
    expect(addStep(formatted, trim, city, columns)).toContain("step_2 AS (");
  });

  it("wraps steps that were changed to end differently, under other names", () => {
    const sql = addStep(`${ONE} LIMIT 5`, trim, city, columns);
    expect(sql).toMatch(/^WITH step2_0 AS \(\nWITH step_0 AS/);
    expect(sql).toMatch(/SELECT \* FROM step2_1$/);
  });

  it("keeps a column name with a line break inside the comment", () => {
    const odd: CleanColumn = { name: "a\n); DROP TABLE x; --", kind: "text" };
    expect(addStep("SELECT 1", trim, odd, [odd])).toContain(
      "-- Trim spaces: a ); DROP TABLE x; --\nstep_1",
    );
  });

  it("says what's missing", () => {
    const add =
      (cleanUp: CleanUp, column = city, all = columns) =>
      () =>
        addStep("SELECT 1", cleanUp, column, all);
    expect(add({ kind: "fill", value: " " })).toThrow("Type a value");
    expect(add({ kind: "fill", value: "x" }, { name: "qty", kind: "number" })).toThrow(
      "qty needs a number.",
    );
    expect(add({ kind: "split", at: "", parts: 2 })).toThrow("Type the character");
    expect(add({ kind: "split", at: ",", parts: 1 })).toThrow("Split into 2 to 20 columns.");
    expect(add(trim, city, [city, { name: "City" }])).toThrow("more than one column named city");
  });
});
