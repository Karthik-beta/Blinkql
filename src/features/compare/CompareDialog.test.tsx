import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "@/features/catalog/catalog";
import {
  activeTab,
  addTab,
  getTabs,
  resetTabs,
  selectTab,
  setTabSql,
  updateTab,
} from "@/features/editor/tabs";
import { CompareDialog } from "./CompareDialog";

const catalog = vi.hoisted(() => {
  const current = {
    tables: [
      {
        name: "june",
        columns: [
          { name: "id", type: "BIGINT" },
          { name: "qty", type: "BIGINT" },
          { name: "note", type: "VARCHAR" },
        ],
      },
      {
        name: "july",
        columns: [
          { name: "ID", type: "BIGINT" },
          { name: "qty", type: "VARCHAR" },
          { name: "paid", type: "BOOLEAN" },
        ],
      },
    ],
    created: [{ name: "plants", columns: [{ name: "code", type: "VARCHAR" }] }],
  } as unknown as Catalog;
  return {
    getCatalog: () => current,
    subscribeToCatalog: () => () => {},
    rowsSql: (table: string) => `SELECT * FROM ${table}`,
  };
});
vi.mock("@/features/catalog/catalog", () => catalog);
const engine = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/engine/engine", () => engine);
const queryRun = vi.hoisted(() => ({
  runQuery: vi.fn(async (_sql: string) => {}),
  subscribeToQueryRun: () => () => {},
}));
vi.mock("@/features/results/query-run", () => queryRun);

let counts: Record<string, bigint>;
let differences: Record<string, bigint>;

async function open() {
  const user = userEvent.setup();
  render(<CompareDialog />);
  await user.click(screen.getByRole("button", { name: "Compare" }));
  await screen.findByRole("dialog", { name: "Compare tables" });
  return user;
}

const list = () => screen.getByRole("button", { name: "List differences" });

describe("CompareDialog", () => {
  // The form loads when first opened; load it here so a slow first load can't time a test out.
  beforeAll(() => import("@/app/on-demand"));
  beforeEach(() => {
    counts = { first_total: 1200n, second_total: 1n, first_repeated: 0n, second_repeated: 0n };
    differences = { only_first: 3n, only_second: 1n, changed: 2n };
    engine.query.mockImplementation(async (sql: string) => ({
      getChild: () => null,
      toArray: () => {
        if (sql.startsWith("DESCRIBE")) return [{ column_name: "id", column_type: "BIGINT" }];
        return [sql.includes("first_total") ? counts : differences];
      },
    }));
  });
  afterEach(() => {
    act(() => resetTabs());
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("says how two tables differ, then lists the differences in a new tab", async () => {
    setTabSql(activeTab().id, "SELECT 'mine'");
    const user = await open();
    expect(screen.getByLabelText("First")).toHaveValue("table:june");
    expect(screen.getByLabelText("Second")).toHaveValue("table:july");
    expect(screen.getByText("Only in june: note")).toBeInTheDocument();
    expect(screen.getByText("Only in july: paid")).toBeInTheDocument();
    expect(screen.getByText("qty is BIGINT in june and VARCHAR in july")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /^id/ })).toBeChecked();
    expect(
      await screen.findByText(
        "june has 1,200 rows and july has 1 row. 3 rows only in the first, 1 row only in the second, 2 rows changed.",
      ),
    ).toBeInTheDocument();

    await user.click(list());
    expect(getTabs().tabs).toHaveLength(2);
    expect(activeTab().sql).toContain("-- What differs between june and july");
    expect(queryRun.runQuery).toHaveBeenCalledWith(activeTab().sql);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("won't match rows on columns that repeat, and compares whole rows with none ticked", async () => {
    counts.second_repeated = 4n;
    const user = await open();
    expect(
      await screen.findByText(/^The ticked columns don't identify a row: july has/),
    ).toBeInTheDocument();
    expect(list()).toBeDisabled();

    // Joining on them would pair up every row that repeats, so that count isn't even tried.
    expect(engine.query.mock.calls.every(([sql]) => String(sql).includes("first_total"))).toBe(
      true,
    );

    counts.second_repeated = 0n;
    await user.click(screen.getByRole("checkbox", { name: /^id/ }));
    // Slow on large tables, so whole rows are compared only once the list is asked for.
    expect(
      await screen.findByText(
        "june has 1,200 rows and july has 1 row. Whole rows are compared when you list the differences.",
      ),
    ).toBeInTheDocument();
    expect(engine.query.mock.lastCall?.[0]).toContain("first_total");
    await user.click(list());
    expect(activeTab().sql).toContain("EXCEPT ALL");
  });

  it("says when there are no differences, no shared columns, or the count fails", async () => {
    differences = { only_first: 0n, only_second: 0n, changed: 0n };
    const user = await open();
    expect(await screen.findByText(/Every row is the same/)).toBeInTheDocument();
    expect(list()).toHaveAccessibleDescription("There are no differences to list.");

    await user.selectOptions(screen.getByLabelText("Second"), "plants");
    expect(list()).toHaveAccessibleDescription("They have no columns with the same name.");

    engine.query.mockRejectedValue(new Error("Out of Memory Error: too big"));
    await user.selectOptions(screen.getByLabelText("Second"), "july");
    expect(await screen.findByText(/^Couldn't compare them: .*too big/)).toBeInTheDocument();
    expect(list()).toBeDisabled();
  });

  it("compares a tab's result, reading a shared query only once it's agreed to", async () => {
    const sql = "SELECT * FROM 'https://example.com/a.csv'";
    updateTab(activeTab().id, { sql, shared: sql });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = await open();
    await user.selectOptions(screen.getByLabelText("Second"), "Query 1");
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    const described = () =>
      engine.query.mock.calls.filter(([text]) => String(text).startsWith("DESCRIBE"));
    expect(described()).toEqual([]);
    expect(list()).toBeDisabled();

    confirm.mockReturnValue(true);
    await user.selectOptions(screen.getByLabelText("Second"), "june");
    await user.selectOptions(screen.getByLabelText("Second"), "Query 1");
    expect(await screen.findByText(/^june has 1,200 rows and Query 1 has/)).toBeInTheDocument();
    expect(described()).toHaveLength(1);
  });

  it("reads the earlier tab a query tab names, whichever tab is active", async () => {
    updateTab(activeTab().id, { name: "Late", sql: "SELECT id FROM june" });
    addTab("SELECT * FROM Late");
    selectTab(getTabs().tabs[0]?.id ?? "");
    const user = await open();
    await user.selectOptions(screen.getByLabelText("Second"), "Query 1");
    expect(await screen.findByText(/^june has 1,200 rows and Query 1 has/)).toBeInTheDocument();
    await user.click(list());
    expect(activeTab().sql).toContain('WITH "Late" AS (SELECT * FROM (\nSELECT id FROM june');
  });

  it("says why a tab's query can't be read", async () => {
    setTabSql(activeTab().id, "SELECT * FROM gone");
    const user = await open();
    engine.query.mockRejectedValue(new Error("Catalog Error: Table gone does not exist"));
    await user.selectOptions(screen.getByLabelText("First"), "Query 1");
    expect(await screen.findByText(/^Couldn't read a query: .*gone/)).toBeInTheDocument();
  });
});
