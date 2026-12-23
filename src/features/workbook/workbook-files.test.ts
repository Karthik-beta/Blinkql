import { tableFromArrays } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importFiles, resetCatalog } from "@/features/catalog/catalog";
import { activeTab, addTabs, getTabs, resetTabs, setTabSql } from "@/features/editor/tabs";
import { resetQueryRun, runQuery } from "@/features/results/query-run";
import { getResult } from "@/features/results/result-store";
import { streamOf } from "@/features/results/test-utils";
import { MAX_WORKBOOK_BYTES, parseWorkbook, serializeWorkbook, type Workbook } from "./workbook";
import { getWorkbookNotice, openFiles, saveWorkbook, setWorkbookNotice } from "./workbook-files";

const engine = vi.hoisted(() => ({
  registerFile: vi.fn(async () => {}),
  unregisterFile: vi.fn(async () => {}),
  query: vi.fn(),
  streamQuery: vi.fn(),
}));
vi.mock("@/engine/engine", () => engine);

const workbook: Workbook = {
  tables: [{ name: "sales", columns: { region: "VARCHAR" } }],
  queries: [
    {
      name: "Regions",
      sql: "SELECT region FROM sales WHERE month = $month",
      params: { month: "Nov" },
      chart: { type: "bar", x: "region", aggregate: "count" },
    },
    { name: "All", sql: "FROM sales\n", params: {} },
  ],
};
const file = (text: string, name = "monthly.blinkql") => new File([text], name);

describe("saving and opening workbooks", () => {
  let saved: Blob | undefined;

  beforeEach(() => {
    saved = undefined;
    URL.createObjectURL = vi.fn((blob) => {
      saved = blob as Blob;
      return "blob:workbook";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    engine.streamQuery.mockReset();
  });
  afterEach(() => {
    resetQueryRun();
    resetTabs();
    resetCatalog();
    setWorkbookNotice(null);
  });

  it("saves every tab's query and the columns of the tables they mention, but no data", async () => {
    engine.query.mockResolvedValue(
      tableFromArrays({
        column_name: ["region", "customer"],
        column_type: ["VARCHAR", "ENUM('Asha Rao')"],
      }),
    );
    engine.streamQuery.mockResolvedValue(streamOf(tableFromArrays({ region: ["Row value"] })));
    await importFiles([
      new File(["region,customer\nRow value,Asha Rao\n"], "sales.csv"),
      new File(["region\nRow value\n"], "unused.csv"),
    ]);
    const chart = { type: "bar", x: "region" } as const;
    setTabSql(activeTab().id, "SELECT * FROM Sales");
    addTabs([
      { name: "Blank", sql: " ", params: {} },
      { name: "Chart", sql: "FROM sales", params: {}, chart: { sql: "FROM sales", ...chart } },
      { name: "Edited", sql: "SELECT 2", params: {}, chart: { sql: "SELECT 1", ...chart } },
    ]);
    await runQuery("SELECT * FROM Sales");
    expect(getResult()?.rowCount).toBe(1);

    await saveWorkbook();

    expect(getWorkbookNotice()).toMatch(/^Downloaded blinkql-workbook-.*\.blinkql\.$/);
    const text = (await saved?.text()) ?? "";
    expect(parseWorkbook(text)).toEqual({
      tables: [{ name: "sales", columns: { region: "VARCHAR", customer: "VARCHAR" } }],
      queries: [
        { name: "Query 1", sql: "SELECT * FROM Sales", params: {} },
        { name: "Chart", sql: "FROM sales", params: {}, chart },
        { name: "Edited", sql: "SELECT 2", params: {} },
      ],
    });
    expect(text).not.toMatch(/Row value|Asha|unused|\.csv/);
  });

  it("opens each query in a new tab without running it, and saves it again unchanged", async () => {
    setTabSql(activeTab().id, "SELECT 'mine'");
    const mine = activeTab();

    await openFiles([file(serializeWorkbook(workbook))]);

    expect(getWorkbookNotice()).toBe(
      "Opened 2 queries from monthly.blinkql. Run them once their data is loaded.",
    );
    expect(getTabs().tabs[0]).toEqual(mine);
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["Query 1", "Regions", "All"]);
    expect(activeTab()).toMatchObject({
      name: "Regions",
      params: { month: "Nov" },
      shared: workbook.queries[0]?.sql,
      opensInChart: true,
    });
    expect(engine.streamQuery).not.toHaveBeenCalled();

    await saveWorkbook();
    expect(parseWorkbook((await saved?.text()) ?? "")).toEqual({
      ...workbook,
      queries: [{ name: "Query 1", sql: "SELECT 'mine'", params: {} }, ...workbook.queries],
    });
  });

  it("keeps the columns of a table whose name isn't a plain word", async () => {
    const tables: Workbook["tables"] = [
      { name: "order lines", columns: { sku: "VARCHAR" } },
      { name: "año", columns: { total: "DOUBLE" } },
    ];
    const queries = [{ name: "Q", sql: 'SELECT * FROM "Order lines", "año"', params: {} }];
    await openFiles([file(serializeWorkbook({ tables, queries }))]);
    await saveWorkbook();
    expect(parseWorkbook((await saved?.text()) ?? "").tables).toEqual(tables);
  });

  it("says why a file can't be opened, and changes nothing", async () => {
    const before = getTabs();
    const big = file(" ".repeat(MAX_WORKBOOK_BYTES + 1), "big.blinkql");
    const read = vi.spyOn(big, "text");

    await openFiles([file("DROP TABLE sales"), big]);

    expect(getWorkbookNotice()).toBe(
      "Couldn't open monthly.blinkql. It isn't a Blinkql workbook, or it's damaged. " +
        "Couldn't open big.blinkql. A workbook can be at most 256 KB.",
    );
    expect(read).not.toHaveBeenCalled();
    expect(getTabs()).toBe(before);
  });

  it("doesn't save a workbook that couldn't be opened again", async () => {
    setTabSql(activeTab().id, `SELECT '${"x".repeat(MAX_WORKBOOK_BYTES)}'`);
    await saveWorkbook();
    expect(getWorkbookNotice()).toBe(
      "Couldn't save the workbook. A workbook can be at most 256 KB.",
    );
    expect(saved).toBeUndefined();
  });
});
