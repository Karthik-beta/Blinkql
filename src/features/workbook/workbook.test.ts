import { describe, expect, it } from "vitest";
import { MAX_WORKBOOK_BYTES, parseWorkbook, serializeWorkbook, type Workbook } from "./workbook";

const workbook: Workbook = {
  tables: [{ name: "orders", columns: { order_id: "BIGINT", Région: "VARCHAR" } }],
  queries: [
    {
      name: "By region",
      sql: '-- Revenue\nSELECT "Région", sum(total) AS revenue\nFROM orders\nWHERE month = $month\nGROUP BY ALL\n',
      params: { month: "2026-11" },
      chart: { type: "bar", x: "Région", y: "revenue", aggregate: "sum" },
    },
    { name: "All rows", sql: "FROM orders", params: {} },
  ],
};

/** A valid file with `changes` made to it. */
const fileWith = (changes: object) =>
  JSON.stringify({ ...JSON.parse(serializeWorkbook(workbook)), ...changes });
const queriesWith = (changes: object) =>
  fileWith({ queries: [{ name: "Q", sql: ["SELECT 1"], ...changes }] });

describe("the workbook format", () => {
  it("round-trips queries, parameters, charts and tables", () => {
    const text = serializeWorkbook(workbook);
    expect(parseWorkbook(text)).toEqual(workbook);
    expect(serializeWorkbook(parseWorkbook(text))).toBe(text);
  });

  it("round-trips the title, introduction and text, also without a query", () => {
    const notebook: Workbook = {
      title: "November",
      intro: "What changed.\n\nAnd why.",
      tables: [],
      queries: [
        { name: "Sales", sql: "FROM orders", params: {}, text: "Up on October:" },
        { name: "End", sql: "", params: {}, text: "That's all." },
      ],
    };
    const text = serializeWorkbook(notebook);
    expect(text.split("\n")).toContain('    "And why."');
    expect(parseWorkbook(text)).toEqual(notebook);
  });

  it("writes each line of SQL on a line of its own", () => {
    expect(serializeWorkbook(workbook).split("\n")).toContain('        "FROM orders",');
  });

  it("leaves out an ENUM's values, which are data", () => {
    const text = serializeWorkbook({
      ...workbook,
      tables: [
        {
          name: "t",
          columns: { a: "ENUM('Ann', 'O''Hara')", b: "STRUCT(x ENUM('Bob'), y DATE)[]" },
        },
      ],
    });
    expect(parseWorkbook(text).tables[0]?.columns).toEqual({
      a: "VARCHAR",
      b: "STRUCT(x VARCHAR, y DATE)[]",
    });
    expect(text).not.toMatch(/Ann|Hara|Bob/);
  });

  const savedType = (type: string) =>
    parseWorkbook(serializeWorkbook({ ...workbook, tables: [{ name: "t", columns: { a: type } }] }))
      .tables[0]?.columns.a;

  it.each([
    ["STRUCT(a ENUM('x, y', 'it''s'))", "STRUCT(a VARCHAR)"],
    ["ENUM('a) secret', ')')[]", "VARCHAR[]"],
    ["ENUM('', '''', ', ''')", "VARCHAR"],
    [
      `STRUCT("it's" ENUM('secret'), "ENUM('" ENUM(', '')secret', 'b'))`,
      `STRUCT("it's" VARCHAR, "ENUM('" VARCHAR)`,
    ],
    ["STRUCT(enum_id INTEGER)", "STRUCT(enum_id INTEGER)"],
    ["STRUCT(a ENUM('secret', 'cut", "VARCHAR"],
    ["STRUCT(a ENUM('x','secret'), b ENUM('y'))", "VARCHAR"],
    ["STRUCT(a enum('secret'))", "VARCHAR"],
  ])("leaves no ENUM value in %s", (type, saved) => {
    expect(savedType(type)).toBe(saved);
  });

  // Text that makes a backtracking pattern take exponential or quadratic time hangs this test.
  it.each([
    ["pairs of quotes", `ENUM(${"''".repeat(50_000)}`],
    ["an unterminated value", `ENUM('${"''".repeat(50_000)}x`],
    ["empty values", `ENUM(''${", ''".repeat(50_000)}`],
    ["unterminated types", "ENUM('a', ".repeat(20_000)],
    ["types inside values", "ENUM(''', '".repeat(20_000)],
    ["unterminated names", `${'"'.repeat(50_001)}ENUM('`],
  ])("handles %s in a column's type quickly", (_, type) => {
    expect(savedType(`${type} `)).toBe("VARCHAR");
  });

  it("leaves out values of parameters the query no longer uses", () => {
    const text = serializeWorkbook({
      tables: [],
      queries: [{ name: "Q", sql: "SELECT $a", params: { a: "1", old: "secret" } }],
    });
    expect(text).not.toContain("secret");
    expect(parseWorkbook(text).queries[0]?.params).toEqual({ a: "1" });
  });

  it("ignores fields it doesn't know, so later versions can add some", () => {
    const text = queriesWith({ later: true, chart: { type: "bar", x: "a", later: 1 } });
    expect(parseWorkbook(text).queries).toEqual([
      { name: "Q", sql: "SELECT 1", params: {}, chart: { type: "bar", x: "a" } },
    ]);
  });

  it("gives SQL the line breaks the editor uses", () => {
    expect(parseWorkbook(queriesWith({ sql: ["SELECT\r", "1\r2"] })).queries[0]?.sql).toBe(
      "SELECT\n1\n2",
    );
  });

  it("puts a name on one line and shortens a long one", () => {
    expect(parseWorkbook(queriesWith({ name: " a\n\tb " })).queries[0]?.name).toBe("a b");
    expect(parseWorkbook(queriesWith({ name: "x".repeat(999) })).queries[0]?.name).toHaveLength(
      200,
    );
  });

  it("reads parameters named like object internals as plain values", () => {
    const text = `{"format":"blinkql-workbook","version":1,"queries":[{"name":"Q","sql":["SELECT $__proto__, $constructor"],"params":{"__proto__":"a"}}]}`;
    const [query] = parseWorkbook(text).queries;
    expect(Object.entries(query?.params ?? {})).toEqual([["__proto__", "a"]]);
    expect(Object.getPrototypeOf(query?.params)).toBe(Object.prototype);
  });

  it.each([
    ["nothing", ""],
    ["SQL", "SELECT 1"],
    ["null", "null"],
    ["a list", "[]"],
    ["other JSON", '{"version":1,"queries":[]}'],
    ["a cut-off file", serializeWorkbook(workbook).slice(0, -20)],
    ["deeply nested JSON", "[".repeat(200_000)],
    ["no version", fileWith({ version: undefined })],
    ["a version that isn't a whole number", fileWith({ version: "1" })],
  ])("rejects %s", (_, text) => {
    expect(() => parseWorkbook(text)).toThrow("It isn't a Blinkql workbook, or it's damaged.");
  });

  it("rejects another version", () => {
    expect(() => parseWorkbook(fileWith({ version: 2 }))).toThrow(
      "It uses version 2 of the workbook format",
    );
  });

  it.each([
    ["a query that isn't an object", fileWith({ queries: [null] })],
    ["SQL that isn't a list of lines", queriesWith({ sql: "SELECT 1" })],
    ["a line that isn't text", queriesWith({ sql: ["SELECT", 1] })],
    ["blank SQL", queriesWith({ sql: [" ", ""] })],
    ["text that isn't a list of lines", queriesWith({ text: "Hello" })],
    ["a blank name", queriesWith({ name: " " })],
    ["parameters that aren't text", queriesWith({ params: { a: { b: 1 } } })],
    ["parameters in a list", queriesWith({ params: ["a"] })],
    ["an unknown chart", queriesWith({ chart: { type: "script", x: "a" } })],
    ["a table without columns", fileWith({ tables: [{ name: "t" }] })],
    ["a column type that isn't text", fileWith({ tables: [{ name: "t", columns: { a: 1 } }] })],
  ])("rejects %s and says which item it is", (_, text) => {
    expect(() => parseWorkbook(text)).toThrow(
      /^Item 1 in its list of (queries|tables) is damaged\.$/,
    );
  });

  it.each([{ title: 1 }, { intro: "Hello" }, { intro: [1] }])("rejects %j", (changes) => {
    expect(() => parseWorkbook(fileWith(changes))).toThrow("Its title or introduction is damaged.");
  });

  it("rejects a file with no queries, too many or too much text", () => {
    expect(() => parseWorkbook(fileWith({ queries: undefined }))).toThrow("no list of queries");
    expect(() => parseWorkbook(fileWith({ queries: [] }))).toThrow("It has no queries.");
    const query = { name: "Q", sql: ["SELECT 1"] };
    expect(() => parseWorkbook(fileWith({ queries: Array(101).fill(query) }))).toThrow(
      "at most 100 queries",
    );
    expect(() => parseWorkbook(" ".repeat(MAX_WORKBOOK_BYTES + 1))).toThrow("at most 256 KB");
  });
});
