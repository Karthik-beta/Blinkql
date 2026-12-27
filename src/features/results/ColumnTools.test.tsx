import { Menu } from "@base-ui/react/menu";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Float64, tableFromArrays, Utf8 } from "apache-arrow";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ColumnTools } from "./ColumnTools";
import { getGridView, setGridView } from "./grid-view";
import { resetQueryRun, runQuery } from "./query-run";
import { getResult } from "./result-store";
import { streamOf } from "./test-utils";

const engine = vi.hoisted(() => ({ streamQuery: vi.fn(), query: vi.fn() }));
vi.mock("@/engine/engine", () => engine);

const SQL = "SELECT * FROM machines";

/** Opens the menu of `column`, of `type`, and picks `item`. */
async function pick(column: string, type: Utf8 | Float64, item: string) {
  engine.streamQuery.mockResolvedValueOnce(streamOf(tableFromArrays({ [column]: [] })));
  await runQuery(SQL);
  const result = getResult();
  render(
    <Menu.Root defaultOpen defaultTriggerId="column-options">
      <Menu.Trigger id="column-options">Column options</Menu.Trigger>
      <ColumnTools result={result} column={{ name: column, type }} returnFocus={() => null} />
    </Menu.Root>,
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("ColumnTools", () => {
  // The clean-up form loads when first opened; load it here so a slow load can't time a test out.
  beforeAll(() => import("@/app/on-demand"));
  afterEach(() => {
    act(() => resetQueryRun());
    setGridView({ sql: "", sort: null, filters: [], search: "" });
    vi.clearAllMocks();
  });

  it("shows a column's statistics and filters on one of its most common values", async () => {
    setGridView({ sql: SQL, sort: null, filters: [], search: "" });
    engine.query
      .mockResolvedValueOnce(tableFromArrays({ count: [3], blanks: [1], distinct_count: [2] }))
      .mockResolvedValueOnce(tableFromArrays({ value: ["press", null], count: [2, 1] }));
    engine.streamQuery.mockImplementation(async () =>
      streamOf(tableFromArrays({ machine: ["press"] })),
    );

    await pick("machine", new Utf8(), "Column statistics");
    const dialog = await screen.findByRole("dialog", { name: "Statistics for machine" });
    expect(await within(dialog).findByText("Distinct values")).toBeInTheDocument();
    expect(engine.query.mock.calls[0]?.[0]).toContain("FROM (\nSELECT * FROM machines\n)");
    expect(within(dialog).getByText("Blanks").nextSibling).toHaveTextContent("1");

    await act(async () =>
      fireEvent.click(
        within(dialog).getByRole("button", { name: /^Filter on\s*press\W+2\s*rows$/ }),
      ),
    );
    expect(getGridView().filters).toEqual([{ column: "machine", kind: "equals", value: "press" }]);
    expect(engine.streamQuery.mock.lastCall?.[0]).toContain(`= 'press'`);
  });

  it("opens the clean-up form for the column", async () => {
    engine.query.mockResolvedValue(tableFromArrays({ total: [3], affected: [1] }));
    await pick("machine", new Utf8(), "Clean up…");
    const dialog = await screen.findByRole("dialog", { name: "Clean up machine" });
    expect(await within(dialog).findByText("1 of 3 rows will change.")).toBeInTheDocument();
  });

  it("filters a number column by range", async () => {
    setGridView({ sql: SQL, sort: null, filters: [], search: "" });
    engine.streamQuery.mockImplementation(async () =>
      streamOf(tableFromArrays({ weight: Float64Array.from([1]) })),
    );
    await pick("weight", new Float64(), "Filter…");
    const dialog = await screen.findByRole("dialog", { name: "Filter weight" });
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "From" }), {
      target: { value: "2.5" },
    });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Apply" })));
    expect(getGridView().filters).toEqual([
      { column: "weight", kind: "range", from: "2.5", to: "", temporal: false },
    ]);
  });

  it("applies a range with neither end as no filter at all", async () => {
    const range = { column: "weight", kind: "range", from: "1", to: "", temporal: false } as const;
    setGridView({ sql: SQL, sort: null, filters: [range], search: "" });
    engine.streamQuery.mockImplementation(async () =>
      streamOf(tableFromArrays({ weight: Float64Array.from([1]) })),
    );
    await pick("weight", new Float64(), "Filter…");
    const dialog = await screen.findByRole("dialog", { name: "Filter weight" });
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "From" }), {
      target: { value: "" },
    });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Apply" })));
    expect(getGridView().filters).toEqual([]);
  });
});
