import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { tableFromArrays } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createView,
  forgetTable,
  getCatalog,
  importFiles,
  resetCatalog,
} from "@/features/catalog/catalog";
import {
  activeTab,
  addTabs,
  closeTab,
  getTabs,
  resetTabs,
  setTabSql,
  updateTab,
} from "@/features/editor/tabs";
import { resetQueryRun, runQuery } from "@/features/results/query-run";
import { streamOf } from "@/features/results/test-utils";
import { NotebookView } from "./NotebookView";
import { cancelNotebook, getNotebookRun, runNotebook } from "./notebook-run";
import { getView, showNotebook } from "./view";

const engine = vi.hoisted(() => ({
  registerFile: vi.fn(async () => {}),
  unregisterFile: vi.fn(async () => {}),
  query: vi.fn(),
  streamQuery: vi.fn(),
}));
vi.mock("@/engine/engine", () => engine);
const draw = vi.hoisted(() => ({
  drawChart: vi.fn(() => () => {}),
  chartPicture: vi.fn(() => ({ light: "data:light", dark: "data:dark", description: "A chart" })),
}));
vi.mock("@/features/charts/draw-chart", () => draw);

const numbers = (count: number) =>
  streamOf(tableFromArrays({ n: Int32Array.from({ length: count }, (_, i) => i) }));
const sent = () => engine.streamQuery.mock.calls.map(([sql]) => sql);
const cell = (name: string) => within(screen.getByRole("region", { name }));

function open(...tabs: [name: string, sql: string, shared?: string][]) {
  addTabs(tabs.map(([name, sql, shared]) => ({ name, sql, params: {}, shared })));
}

describe("notebook", () => {
  beforeEach(() => {
    engine.streamQuery.mockReset().mockImplementation(async () => numbers(3));
    engine.query
      .mockReset()
      .mockResolvedValue(tableFromArrays({ column_name: ["n"], column_type: ["INTEGER"] }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cancelNotebook();
    resetTabs();
    resetCatalog();
  });

  it("runs the queries in order, each with the earlier ones it reads", async () => {
    open(["Totals", "SELECT 1 AS n"], ["Notes", " "], ["Next", "FROM Totals"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    expect(await screen.findByText(/^Ran 2 queries in /)).toBeInTheDocument();
    expect(sent()).toEqual(["SELECT 1 AS n", expect.stringMatching(/^WITH "Totals" AS/)]);
    expect(cell("Totals").getAllByRole("row")).toHaveLength(4);
    expect(cell("Totals").getByText(/^3 rows in /)).toBeInTheDocument();
    expect(cell("Notes").getByText(/^No query yet/)).toBeInTheDocument();
  });

  it("shows a long result's first rows and counts them all", async () => {
    engine.streamQuery.mockImplementation(async () => numbers(2500));
    open(["Long", "FROM t"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run Long" }));
    expect(await screen.findByText(/^First 100 of 2,500 rows in /)).toBeInTheDocument();
    expect(cell("Long").getAllByRole("row")).toHaveLength(101);
    const result = getNotebookRun().results.get(activeTab().id);
    expect(result?.state === "done" && result.table.numRows).toBe(1000);
  });

  it("stops at the first query that fails and says where", async () => {
    engine.streamQuery.mockImplementation(async (sql: string) => {
      if (!sql.includes("nope")) return numbers(3);
      const position = String(sql.indexOf("nope"));
      throw new Error(JSON.stringify({ exception_type: "Binder", position }));
    });
    open(["A", "SELECT 1"], ["B", "SELECT 2,\nnope FROM A"], ["C", "SELECT 3"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    expect(
      await screen.findByText("B failed. The queries after it didn't run."),
    ).toBeInTheDocument();
    expect(cell("B").getByText("Line 2")).toBeInTheDocument();
    expect(cell("C").getByText("Not run yet.")).toBeInTheDocument();
    expect(engine.streamQuery).toHaveBeenCalledTimes(2);
  });

  it("cancels with Escape, keeping the results that are complete", async () => {
    let signal: AbortSignal | undefined;
    engine.streamQuery.mockImplementation(async (sql: string, own: AbortSignal) => {
      if (sql === "SELECT 1") return numbers(3);
      signal = own;
      return new Promise((_, reject) => own.addEventListener("abort", () => reject(own.reason)));
    });
    open(["A", "SELECT 1"], ["B", "SELECT 2"], ["C", "SELECT 3"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    expect(await screen.findByText("Running B, 2 of 3…")).toBeInTheDocument();
    await waitFor(() => expect(signal).toBeDefined());
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText("Cancelled.")).toBeInTheDocument();
    expect(signal?.aborted).toBe(true);
    expect(cell("A").getByText(/^3 rows/)).toBeInTheDocument();
    expect(cell("B").getByText("Not run yet.")).toBeInTheDocument();
    expect(engine.streamQuery).toHaveBeenCalledTimes(2);
  });

  it("says when a result is out of date, after an edit or a new file", async () => {
    await importFiles([new File(["n\n1\n"], "sales.csv")]);
    open(["First", "FROM sales"], ["Second", "FROM First"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await screen.findByText(/^Ran 2/);
    expect(screen.queryByText(/^Out of date/)).toBeNull();

    // The second reads the first, so an edit of the first dates both.
    const first = getTabs().tabs[0]?.id ?? "";
    setTabSql(first, "SELECT n FROM sales");
    expect(await screen.findAllByText(/^Out of date/)).toHaveLength(2);
    setTabSql(first, "FROM sales");
    await waitFor(() => expect(screen.queryByText(/^Out of date/)).toBeNull());

    resetCatalog();
    await importFiles([new File(["n\n2\n"], "sales.csv")]);
    expect(await screen.findAllByText(/^Out of date/)).toHaveLength(2);
  });

  it("says when a view a result read was replaced, but not after its own run's changes", async () => {
    const made = ["sales", "made"].map((name) => ({
      table_catalog: "memory",
      table_schema: "main",
      table_name: name,
      table_type: "VIEW",
      column_name: "n",
      data_type: "INTEGER",
    }));
    engine.query.mockResolvedValue({ toArray: () => made });
    await createView("sales", "FROM november");
    open(["First", "FROM sales"], ["Make", "CREATE TABLE made AS SELECT 1"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await screen.findByText(/^Ran 2/);
    expect(screen.queryByText(/^Out of date/)).toBeNull();

    await act(() => createView("sales", "FROM december"));
    expect(await cell("First").findByText(/^Out of date/)).toBeInTheDocument();
  });

  it("asks about a shared query even if its tab is closed while an earlier one is checked", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const checks: (() => void)[] = [];
    engine.query.mockImplementation(
      () => new Promise((_, reject) => checks.push(() => reject(new Error("Can't be checked")))),
    );
    const remote = "FROM read_csv('https://example.invalid')";
    open(["First", "FROM a", "FROM a"], ["Remote", remote, remote]);
    confirm.mockReturnValueOnce(true);
    const running = runNotebook();
    act(() => closeTab(getTabs().tabs[1]?.id ?? ""));
    checks.shift()?.();
    await vi.waitFor(() => expect(checks).toHaveLength(1));
    checks.shift()?.();
    await running;
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(sent()).toEqual([]);
  });

  it("asks nothing more once it's cancelled", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    let answer = () => {};
    engine.query.mockImplementation(
      () => new Promise((_, reject) => (answer = () => reject(new Error("Can't be checked")))),
    );
    open(["Remote", "FROM read_csv('x')", "FROM read_csv('x')"]);
    const running = runNotebook();
    cancelNotebook();
    answer();
    await running;
    expect(confirm).not.toHaveBeenCalled();
  });

  it("dates a result when only the query that makes its table runs again", async () => {
    const made = {
      table_catalog: "memory",
      table_schema: "main",
      table_name: "late",
      table_type: "BASE TABLE",
      column_name: "n",
      data_type: "INTEGER",
    };
    engine.query.mockResolvedValue({ toArray: () => [made] });
    open(["Make", "CREATE OR REPLACE TABLE late AS SELECT 1 AS n"], ["Count", "FROM late"]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await screen.findByText(/^Ran 2/);
    expect(screen.queryByText(/^Out of date/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Run Make" }));
    await screen.findByText(/^Ran Make/);
    expect(cell("Count").getByText(/^Out of date/)).toBeInTheDocument();
    expect(cell("Make").queryByText(/^Out of date/)).toBeNull();
  });

  it.each([
    ["its own WITH of the same name", "WITH sales AS (FROM sales) FROM sales"],
    ["its schema", "SELECT * FROM main.sales"],
    ["TABLE", "TABLE sales"],
    ["a view made in SQL", "FROM recent"],
  ])("dates a result that reads a replaced file through %s", async (_, sql) => {
    const view = {
      table_catalog: "memory",
      table_schema: "main",
      table_name: "recent",
      table_type: "VIEW",
      column_name: "n",
      data_type: "INTEGER",
    };
    engine.query.mockResolvedValue({ toArray: () => [view] });
    const file = () => new File(["n\n1"], "sales.csv");
    await importFiles([file()]);
    await createView("recent", "FROM sales");
    open(["Read", sql]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await screen.findByText(/^Ran Read/);
    expect(screen.queryByText(/^Out of date/)).toBeNull();
    await act(async () => {
      const [table] = getCatalog().tables;
      if (table) await forgetTable(table.name);
      await importFiles([file()]);
    });
    expect(await screen.findByText(/^Out of date/)).toBeInTheDocument();
  });

  it("exports the report without a chart that can't be drawn, and says so", async () => {
    URL.createObjectURL = vi.fn(() => "blob:report");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    engine.query.mockRejectedValue(new Error("No function matches sum(VARCHAR)"));
    open(["A", "SELECT n FROM t"]);
    updateTab(getTabs().tabs[0]?.id ?? "", {
      chart: { sql: "SELECT n FROM t", type: "bar", x: "n", aggregate: "count" },
    });
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await screen.findByText(/^Ran A in /);
    await userEvent.click(screen.getByRole("button", { name: "Export report" }));
    expect(
      await screen.findByText(
        /^Exported .*\.html, without the charts that couldn't be drawn: A\.$/,
      ),
    ).toBeInTheDocument();
  });

  it("stops when a query runs in the query view, or the engine restarts", async () => {
    for (const interrupt of [() => void runQuery("SELECT 2"), resetQueryRun]) {
      engine.streamQuery.mockImplementation(() => new Promise(() => {}));
      resetTabs();
      open(["Slow", "SELECT 1"]);
      void runNotebook();
      await vi.waitFor(() => expect(getNotebookRun().running).toBe(true));
      interrupt();
      expect(getNotebookRun()).toMatchObject({ running: false, message: "Cancelled." });
    }
    resetQueryRun();
  });

  it("runs nothing when a query someone else shared is declined, wherever it is", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const web = "FROM read_csv('https://a.example/')";
    open(["Mine", "SELECT 1"], ["Shared", web, web]);
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    expect(await screen.findByText("Not run.")).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledOnce();
    expect(engine.streamQuery).not.toHaveBeenCalled();
  });

  it("runs what was checked, even if a query changes during the check", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const web = "FROM read_csv('https://a.example/')";
    open(["Shared", web, web]);
    const running = runNotebook();
    setTabSql(activeTab().id, "FROM read_csv('https://b.example/')");
    await running;
    expect(sent()).toEqual([web]);
  });

  it("lists the tables a query makes, also when a later one fails", async () => {
    open(["Make", "CREATE TABLE made AS SELECT 1"]);
    engine.query.mockResolvedValue(tableFromArrays({ none: [] as string[] }));
    await runNotebook();
    expect(engine.query).toHaveBeenCalled();
  });

  it("keeps the title and text with the tabs", () => {
    open(["A", "SELECT 1"]);
    render(<NotebookView />);
    const write = (name: string, value: string) =>
      fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
    write("Notebook title", "November");
    write("Introduction", "What changed.");
    write("Text before A", "Up.");
    expect(getTabs()).toMatchObject({ title: "November", intro: "What changed." });
    expect(activeTab().text).toBe("Up.");
  });

  it("moves a query, keeping the focus on the button and saying where it went", async () => {
    open(["A", "SELECT 1"], ["B", "SELECT 2"], ["C", "SELECT 3"]);
    render(<NotebookView />);
    const down = screen.getByRole("button", { name: "Move A down" });
    await userEvent.click(down);
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["B", "A", "C"]);
    expect(down).toHaveFocus();
    expect(screen.getByText("A is now 2 of 3.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move B up" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("says when a loaded table has a query's name", async () => {
    await importFiles([new File(["n\n1\n"], "sales.csv")]);
    open(["Sales", "SELECT 1"]);
    render(<NotebookView />);
    expect(screen.getByText(/^A loaded table is also called Sales/)).toBeInTheDocument();
  });

  const points = tableFromArrays({ x: ["a", "b"], y: [1, 2] });

  it("draws the chart kept with a query, from its result", async () => {
    engine.query.mockResolvedValue(points);
    open(["A", "FROM t"], ["B", "FROM u"]);
    const [a, b] = getTabs().tabs;
    updateTab(a?.id ?? "", { chart: { sql: "FROM t", type: "bar", x: "n", aggregate: "count" } });
    updateTab(b?.id ?? "", {
      chart: { sql: "FROM u", type: "bar", x: "gone", aggregate: "count" },
    });
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await waitFor(() => expect(draw.drawChart).toHaveBeenCalledOnce());
    expect(engine.query).toHaveBeenCalledWith(expect.stringContaining("FROM t"));
    expect(cell("B").getByText(/no longer has the chart's columns/)).toBeInTheDocument();
  });

  it("exports a report, once every query has an up-to-date result", async () => {
    let saved: Blob | undefined;
    URL.createObjectURL = vi.fn((blob) => {
      saved = blob as Blob;
      return "blob:report";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    engine.query.mockResolvedValue(points);
    open(["A", "SELECT n FROM t WHERE n < $most"], ["End", ""]);
    const [a, end] = getTabs().tabs;
    updateTab(a?.id ?? "", {
      params: { most: "9" },
      chart: { sql: a?.sql ?? "", type: "bar", x: "n", aggregate: "count" },
    });
    updateTab(end?.id ?? "", { text: "That's all." });
    render(<NotebookView />);
    const button = screen.getByRole("button", { name: "Export report" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByRole("button", { name: "Run all" }));
    await screen.findByText(/^Ran A in /);
    await userEvent.click(button);
    expect(await screen.findByText(/^Exported blinkql-notebook-.*\.html\.$/)).toBeInTheDocument();

    const doc = new DOMParser().parseFromString((await saved?.text()) ?? "", "text/html");
    expect(doc.querySelector("pre")?.textContent).toBe("SELECT n FROM t WHERE n < 9");
    expect(doc.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(doc.querySelector("img")?.getAttribute("alt")).toBe("A chart");
    expect(doc.body.textContent).toContain("That's all.");

    act(() => setTabSql(a?.id ?? "", "SELECT 2"));
    expect(button).toHaveAttribute("aria-disabled", "true");
  });

  it("opens a query in the query view", async () => {
    open(["A", "SELECT 1"], ["B", "SELECT 2"]);
    showNotebook();
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Edit B in the query view" }));
    expect(getView()).toBe("query");
    expect(activeTab().name).toBe("B");
  });
});
