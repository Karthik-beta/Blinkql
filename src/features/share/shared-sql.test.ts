import { tableFromArrays } from "apache-arrow";
import { format } from "sql-formatter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeTab,
  addTab,
  addTabs,
  getTabs,
  loadTabs,
  resetTabs,
  saveNow,
  selectTab,
  updateTab,
} from "@/features/editor/tabs";
import { rememberSharedSql, runUnlessDeclined } from "./shared-sql";

const engine = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/engine/engine", () => engine);

const SAFE = '{"error":false,"statements":[{"node":{"from_table":{"type":"BASE_TABLE"}}}]}';
const UNSAFE = '{"error":false,"statements":[{"node":{"from_table":{"type":"TABLE_FUNCTION"}}}]}';
const parsesAs = (serialized: string) =>
  engine.query.mockResolvedValue(tableFromArrays({ sql: [serialized] }));

describe("runUnlessDeclined", () => {
  const run = vi.fn();
  const confirm = vi.fn(() => false);

  beforeEach(() => {
    run.mockClear();
    confirm.mockReset().mockReturnValue(false);
    engine.query.mockReset();
    vi.stubGlobal("confirm", confirm);
  });
  afterEach(() => {
    resetTabs();
    vi.unstubAllGlobals();
  });

  it("runs the user's own query straight away, with its parameters filled in", () => {
    runUnlessDeclined("SELECT * FROM t WHERE a = $a", { a: "x" }, run);
    expect(run).toHaveBeenCalledWith({ sql: "SELECT * FROM t WHERE a = 'x'", earlier: [] });
    expect(engine.query).not.toHaveBeenCalled();
  });

  it("runs a shared query that only reads tables without asking", async () => {
    rememberSharedSql("SELECT * FROM t");
    parsesAs(SAFE);
    runUnlessDeclined("SELECT * FROM t", {}, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks for each of several shared queries, whole or in part, until each is agreed to", async () => {
    const first = "SELECT * FROM read_csv('https://a.example/')";
    const second = "SELECT * FROM read_csv('https://b.example/')";
    addTabs([first, second].map((sql) => ({ name: "Q", sql, params: {}, shared: sql })));
    parsesAs(UNSAFE);

    runUnlessDeclined(first, {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(run).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    runUnlessDeclined(first, {}, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    runUnlessDeclined(first, {}, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(2);

    runUnlessDeclined("read_csv('https://b.example/')", {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(3));
  });

  it("checks the query with its parameters' values filled in, since those are shared too", async () => {
    // DuckDB ends a line comment at a carriage return, so it reads $x as inside a string.
    const sql = "SELECT 1 -- \r , '\n$x'";
    rememberSharedSql(sql);
    parsesAs(UNSAFE);
    runUnlessDeclined(sql, { x: ' FROM "https://a.example/" --' }, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(engine.query).toHaveBeenCalledWith(expect.stringContaining("https://a.example/"));
    expect(run).not.toHaveBeenCalled();
  });

  it("still asks once the editor has made a shared query's line breaks its own", async () => {
    rememberSharedSql("SELECT *\r\nFROM\rread_csv('https://a.example/')");
    parsesAs(UNSAFE);
    runUnlessDeclined("SELECT *\nFROM\nread_csv('https://a.example/')", {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(run).not.toHaveBeenCalled();
  });

  it("still asks for a query that holds the one agreed to, or has other parameter values", async () => {
    const agreed = "SELECT * FROM read_csv($url)";
    const longer = `SELECT 1;\n${agreed}`;
    for (const [sql, url] of [
      [agreed, "a.csv"],
      [agreed, "b.csv"],
      [longer, "a.csv"],
    ] as const) {
      addTab(sql);
      updateTab(activeTab().id, { params: { url }, shared: sql });
    }
    parsesAs(UNSAFE);
    confirm.mockReturnValue(true);
    runUnlessDeclined(agreed, { url: "a.csv" }, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));

    confirm.mockReturnValue(false);
    runUnlessDeclined(agreed, { url: "b.csv" }, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    runUnlessDeclined(longer, { url: "a.csv" }, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(3));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("still asks once a shared query has been formatted, until it's agreed to", async () => {
    const sql = "select a,b from read_csv('https://a.example/')where a>1 -- all\nlimit 5";
    const formatted = format(sql, { language: "duckdb" });
    addTab(formatted);
    updateTab(activeTab().id, { shared: sql });
    parsesAs(UNSAFE);
    runUnlessDeclined(formatted, {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(run).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    runUnlessDeclined(formatted, {}, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    runUnlessDeclined(formatted, {}, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("asks for a query that reads an earlier shared one, until it's agreed to", async () => {
    const shared = "SELECT * FROM read_csv($url)";
    addTabs([
      { name: "Totals", sql: shared, params: { url: "https://a.example/" }, shared },
      { name: "Mine", sql: "SELECT * FROM Totals", params: {} },
    ]);
    selectTab(getTabs().tabs.at(-1)?.id ?? "");
    parsesAs(UNSAFE);
    runUnlessDeclined("SELECT * FROM Totals", {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(engine.query).toHaveBeenCalledWith(expect.stringContaining("https://a.example/"));
    expect(run).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    runUnlessDeclined("SELECT * FROM Totals", {}, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    runUnlessDeclined("SELECT * FROM Totals", {}, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("still asks for a shared query after another is opened from the same tab", async () => {
    const first = "SELECT * FROM read_csv('https://a.example/')";
    rememberSharedSql(first);
    rememberSharedSql("SELECT * FROM t");
    parsesAs(UNSAFE);
    runUnlessDeclined(first, {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(run).not.toHaveBeenCalled();
  });

  it("still asks for the whole query after only a part of it was agreed to", async () => {
    const part = "SELECT * FROM read_csv('https://a.example/')";
    const whole = `${part}; SELECT * FROM read_csv('https://b.example/')`;
    rememberSharedSql(whole);
    updateTab(activeTab().id, { sql: part });
    parsesAs(UNSAFE);
    confirm.mockReturnValue(true);
    runUnlessDeclined(part, {}, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));

    updateTab(activeTab().id, { sql: whole });
    confirm.mockReturnValue(false);
    runUnlessDeclined(whole, {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("still asks after a reload", async () => {
    const sql = "SELECT * FROM read_csv('https://a.example/')";
    await loadTabs();
    addTabs([{ name: "Q", sql, params: {}, shared: sql }]);
    saveNow();
    await vi.waitFor(() => expect(JSON.stringify(localStorage)).toContain("a.example"));
    await loadTabs();
    expect(activeTab().sql).toBe(sql);
    parsesAs(UNSAFE);
    runUnlessDeclined(sql, {}, run);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(run).not.toHaveBeenCalled();
  });
});
