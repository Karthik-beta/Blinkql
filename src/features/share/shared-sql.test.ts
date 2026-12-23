import { tableFromArrays } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeTab, addTabs, loadTabs, resetTabs, saveNow } from "@/features/editor/tabs";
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
    expect(run).toHaveBeenCalledWith("SELECT * FROM t WHERE a = 'x'");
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
