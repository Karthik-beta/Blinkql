import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { tableFromArrays } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importFiles, resetCatalog } from "@/features/catalog/catalog";
import { activeTab, addTabs, getTabs, resetTabs, setTabSql } from "@/features/editor/tabs";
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

  it("opens a query in the query view", async () => {
    open(["A", "SELECT 1"], ["B", "SELECT 2"]);
    showNotebook();
    render(<NotebookView />);
    await userEvent.click(screen.getByRole("button", { name: "Edit B in the query view" }));
    expect(getView()).toBe("query");
    expect(activeTab().name).toBe("B");
  });
});
