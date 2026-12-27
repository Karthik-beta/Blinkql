import { tableFromArrays } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importFiles, resetCatalog } from "@/features/catalog/catalog";
import { activeTab, addTabs, getTabs, resetTabs, setTabSql } from "@/features/editor/tabs";
import { getView } from "@/features/notebook/view";
import { resetQueryRun, runQuery } from "@/features/results/query-run";
import { getResult } from "@/features/results/result-store";
import { streamOf } from "@/features/results/test-utils";
import { encodeShareLink, toBase64url } from "@/features/share/share-link";
import { MAX_WORKBOOK_BYTES, parseWorkbook, serializeWorkbook, type Workbook } from "./workbook";
import {
  getWorkbookNotice,
  openFiles,
  openLinkedWorkbook,
  saveWorkbook,
  setWorkbookNotice,
} from "./workbook-files";
import { MAX_LINK_LENGTH, workbookLink } from "./workbook-tabs";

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

  it("opens a notebook's text, and keeps the title of one that's already open", async () => {
    const queries = [
      { name: "Sales", sql: "FROM sales", params: {}, text: "Up." },
      { name: "End", sql: "", params: {}, text: "Done." },
    ];
    const notebook = { title: "November", intro: "What changed.", tables: [], queries };
    await openFiles([file(serializeWorkbook(notebook))]);
    expect(getTabs()).toMatchObject({ title: "November", intro: "What changed." });
    expect(getView()).toBe("notebook");
    await saveWorkbook();
    expect(parseWorkbook((await saved?.text()) ?? "")).toEqual(notebook);

    await openFiles([file(serializeWorkbook({ ...notebook, title: "December" }))]);
    expect(getTabs().title).toBe("November");
    expect(activeTab().text).toBe("December\n\nWhat changed.\n\nUp.");
    expect(getTabs().tabs.at(-1)?.shared).toBeUndefined();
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

  const opening = (...tables: Workbook["tables"]) =>
    file(serializeWorkbook({ tables, queries: [{ name: "Q", sql: "FROM sales", params: {} }] }));
  const savedTables = async () => {
    await saveWorkbook();
    return parseWorkbook((await saved?.text()) ?? "").tables;
  };

  it("combines tables whose names differ at most in case, with all their columns", async () => {
    await openFiles([
      opening({ name: "Sales", columns: { region: "VARCHAR", total: "BIGINT" } }),
      opening(
        { name: "sales", columns: { Total: "DOUBLE" } },
        { name: "SALES", columns: { month: "DATE" } },
      ),
    ]);
    const combined = [
      { name: "Sales", columns: { region: "VARCHAR", Total: "DOUBLE", month: "DATE" } },
    ];
    expect(getTabs().workbookTables).toEqual(combined);
    expect(await savedTables()).toEqual(combined);
  });

  it.each([
    ["keeps the opened columns when the loaded table lacks some", "amount", "opened"],
    ["takes the loaded table's types when it has every opened column", "Total", "loaded"],
  ])("%s", async (_, column, winner) => {
    const opened = { name: "sales", columns: { region: "VARCHAR", total: "DOUBLE" } };
    await openFiles([opening(opened)]);
    engine.query.mockResolvedValue(
      tableFromArrays({ column_name: ["Region", column], column_type: ["VARCHAR", "BIGINT"] }),
    );
    await importFiles([new File(["Region,x\nNorth,1\n"], "sales.csv")]);

    expect(await savedTables()).toEqual([
      winner === "opened"
        ? opened
        : { name: "sales", columns: { Region: "VARCHAR", Total: "BIGINT" } },
    ]);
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

describe("workbook links", () => {
  const link = (text: string) => `/app/#workbook=1.${toBase64url(text)}`;
  const visit = async (address: string) => {
    history.replaceState(null, "", address);
    await openLinkedWorkbook();
  };

  beforeEach(() => engine.streamQuery.mockReset());
  afterEach(() => {
    resetTabs();
    resetCatalog();
    setWorkbookNotice(null);
    history.replaceState(null, "", "/");
  });

  it("opens the tabs a link was made from as new tabs, once, marked as shared", async () => {
    await openFiles([file(serializeWorkbook(workbook))]);
    const made = new URL(workbookLink() ?? "");
    expect(made.search).toBe("");
    expect(made.hash).toMatch(/^#workbook=1\./);
    resetTabs();
    setTabSql(activeTab().id, "SELECT 'mine'");
    const mine = activeTab();

    await visit(`/app/?downsample=sql${made.hash}`);
    await openLinkedWorkbook();

    expect(location.hash).toBe("");
    expect(location.search).toBe("?downsample=sql");
    expect(getTabs().tabs[0]).toEqual(mine);
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["Query 1", "Regions", "All"]);
    expect(
      getTabs()
        .tabs.slice(1)
        .map(({ shared }) => shared),
    ).toEqual(workbook.queries.map(({ sql }) => sql));
    expect(activeTab()).toMatchObject({
      params: { month: "Nov" },
      chart: { sql: workbook.queries[0]?.sql, ...workbook.queries[0]?.chart },
      opensInChart: true,
    });
    expect(getTabs().workbookTables).toEqual(workbook.tables);
    expect(getWorkbookNotice()).toBe(
      "Opened 2 queries from the workbook link. Run them once their data is loaded.",
    );
    expect(engine.streamQuery).not.toHaveBeenCalled();
  });

  it("words the notice for a single query", async () => {
    await openFiles([
      file(serializeWorkbook({ ...workbook, queries: workbook.queries.slice(0, 1) })),
    ]);

    expect(getWorkbookNotice()).toBe(
      "Opened 1 query from monthly.blinkql. Run it once its data is loaded.",
    );
  });

  it("makes no link that would be too long", () => {
    setTabSql(activeTab().id, `SELECT '${"x".repeat(MAX_LINK_LENGTH)}'`);
    expect(workbookLink()).toBeNull();
  });

  it("says when a link is damaged, too big or of another version, and changes nothing", async () => {
    const before = getTabs();
    const good = link(serializeWorkbook(workbook));
    for (const [address, why] of [
      [good.slice(0, -40), "It isn't a Blinkql workbook, or it's damaged."],
      ["/app/#workbook=1.garbled!", "The link is damaged, or it was cut short."],
      [good.replace("=1.", "=2."), "The link is damaged, or it was cut short."],
      [link("x".repeat(MAX_WORKBOOK_BYTES + 1)), "A workbook can be at most 256 KB."],
    ] as const) {
      await visit(address);
      expect(getWorkbookNotice()).toBe(`Couldn't open the workbook link. ${why}`);
      expect(location.hash).toBe("");
    }
    expect(getTabs()).toBe(before);
  });

  it("leaves a single query's share link to the share dialog", async () => {
    const hash = encodeShareLink({ sql: "SELECT 1" });
    await visit(`/app/${hash}`);
    expect(location.hash).toBe(hash);
    expect(getWorkbookNotice()).toBeNull();
  });
});
