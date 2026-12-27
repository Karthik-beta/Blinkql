import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type DataType, Float64, tableFromArrays, Utf8 } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { completeQuery } from "@/features/editor/earlier-queries";
import { setEditorContents } from "@/features/editor/insert";
import {
  activeTab,
  addTab,
  getTabs,
  resetTabs,
  setTabParam,
  setTabSql,
  updateTab,
} from "@/features/editor/tabs";
import { getGridView, setGridView } from "@/features/results/grid-view";
import { resetQueryRun, runQuery } from "@/features/results/query-run";
import { getResult } from "@/features/results/result-store";
import { streamOf } from "@/features/results/test-utils";
import { CleanForm } from "./CleanForm";

const engine = vi.hoisted(() => ({ streamQuery: vi.fn(), query: vi.fn() }));
vi.mock("@/engine/engine", () => engine);

const onDone = vi.fn();

/** Runs `sql` and opens the form for its column `city`. */
async function open(sql: string, type: DataType = new Utf8()) {
  engine.streamQuery.mockImplementation(async () => streamOf(tableFromArrays({ city: ["a"] })));
  await runQuery(sql);
  const result = getResult();
  if (!result) throw new Error("No result");
  render(
    <Dialog open>
      <DialogContent>
        <CleanForm column={{ name: "city", type }} result={result} onDone={onDone} />
      </DialogContent>
    </Dialog>,
  );
  return userEvent.setup();
}

describe("CleanForm", () => {
  beforeEach(() => {
    engine.query.mockResolvedValue({ toArray: () => [{ total: 5n, affected: 2n }] });
    setEditorContents({
      get: () => activeTab().sql,
      replace: (sql) => setTabSql(activeTab().id, sql),
    });
  });
  afterEach(() => {
    act(() => resetQueryRun());
    setGridView({ sql: "", sort: null, filters: [], search: "" });
    setEditorContents(null);
    resetTabs();
    vi.clearAllMocks();
  });

  it("says what a step will change, then adds it to the tab's query with its parameters", async () => {
    setTabSql(activeTab().id, "SELECT * FROM t WHERE x = $x\n");
    setTabParam(activeTab().id, "x", "7");
    const user = await open("SELECT * FROM t WHERE x = 7");
    expect(await screen.findByText("2 of 5 rows will change.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add step" }));
    expect(getTabs().tabs).toHaveLength(1);
    expect(activeTab().sql).toContain("WHERE x = $x\n),\n-- Trim spaces: city");
    expect(getGridView().sql).toContain("WHERE x = 7\n),\n-- Trim spaces: city");
    expect(engine.streamQuery.mock.lastCall?.[0]).toBe(getGridView().sql);
    expect(onDone).toHaveBeenCalled();
  });

  it("adds the step in place to a query that reads an earlier tab", async () => {
    updateTab(activeTab().id, { name: "Late", sql: "SELECT * FROM t" });
    addTab("SELECT * FROM Late");
    const user = await open(completeQuery(activeTab().sql, {}).sql);
    await user.click(screen.getByRole("button", { name: "Add step" }));
    expect(getTabs().tabs).toHaveLength(2);
    expect(activeTab().sql).toContain("SELECT * FROM Late\n),\n-- Trim spaces: city");
    expect(activeTab().sql).not.toContain("FROM t");
    expect(getGridView().sql).toBe(completeQuery(activeTab().sql, {}).sql);
    expect(getGridView().sql).toContain("SELECT * FROM t");
  });

  it("opens a new tab when the active one holds something else", async () => {
    setTabSql(activeTab().id, "SELECT 'unfinished'");
    const user = await open("SELECT * FROM t");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    expect(getTabs().tabs.map(({ sql }) => sql)).toEqual([
      "SELECT 'unfinished'",
      expect.stringContaining("step_1"),
    ]);
  });

  it("keeps the sort and other columns' filters, but not the cleaned column's", async () => {
    const user = await open("SELECT * FROM t");
    const other = { column: "qty", kind: "blank" } as const;
    const sort = { column: "city", direction: "asc" } as const;
    act(() =>
      setGridView({ ...getGridView(), sort, filters: [other, { column: "city", kind: "blank" }] }),
    );
    await user.click(screen.getByRole("button", { name: "Add step" }));
    expect(getGridView()).toMatchObject({ sort, filters: [other] });
  });

  it("shows examples of the values a new type can't hold", async () => {
    engine.query.mockResolvedValue({
      toArray: () => [{ total: 5n, affected: 2n, examples: ["n/a", "?"] }],
    });
    const user = await open("SELECT * FROM t");
    await user.selectOptions(screen.getByLabelText("What to do"), "Change type");
    await user.selectOptions(screen.getByLabelText("Change to"), "Date");
    await user.selectOptions(screen.getByLabelText("Dates look like"), "31/12/2026 (day first)");
    expect(screen.getByRole("status")).toHaveTextContent(
      "2 of 5 rows can't be converted and will become NULL, such as “n/a”, “?”.",
    );
    expect(engine.query.mock.lastCall?.[0]).toContain("%d/%m/%Y");
  });

  it("warns about numbers that would lose digits or leading zeros", async () => {
    engine.query.mockResolvedValue({
      toArray: () => [{ total: 5n, affected: 0n, lossy: 2n, lossy_examples: ["00123"] }],
    });
    const user = await open("SELECT * FROM t");
    await user.selectOptions(screen.getByLabelText("What to do"), "Change type");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Every value can be converted. 2 of 5 rows will lose digits or leading zeros, such as “00123”. Leave codes and long numbers as text.",
    );
  });

  it("keeps the first duplicate as the grid is sorted", async () => {
    const user = await open("SELECT * FROM t");
    act(() => setGridView({ ...getGridView(), sort: { column: "city", direction: "desc" } }));
    await user.selectOptions(screen.getByLabelText("What to do"), "Remove duplicate rows");
    await user.selectOptions(screen.getByLabelText("Duplicates have"), "the same city");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    expect(getGridView().sql).toContain("row_number() OVER (ORDER BY city DESC)");
  });

  it("offers only what fits the column, and says what's missing", async () => {
    const user = await open("SELECT * FROM t", new Float64());
    const kinds = screen.getByLabelText("What to do");
    expect([...kinds.querySelectorAll("option")].map(({ text }) => text)).toEqual([
      "Fill blanks",
      "Change type",
      "Remove duplicate rows",
    ]);
    const add = screen.getByRole("button", { name: "Add step" });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription("Type a value to fill the blanks with.");
    await user.type(screen.getByLabelText("Fill with"), "0");
    expect(add).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("2 of 5 rows will be filled.");
  });

  it("can't add a step the engine can't check", async () => {
    engine.query.mockRejectedValue(
      new Error('{"exception_type":"Binder","exception_message":"No cast"}'),
    );
    await open("SELECT * FROM t");
    expect(await screen.findByText("Couldn't check the values: No cast")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add step" })).toBeDisabled();
  });
});
