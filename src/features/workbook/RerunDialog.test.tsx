import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "@/features/catalog/catalog";
import { setEditorFocuser } from "@/features/editor/insert";
import { activeTab, resetTabs, setTabSql, setWorkbookTables } from "@/features/editor/tabs";
import { RerunDialog } from "./RerunDialog";
import { WorkbookNotice } from "./WorkbookNotice";
import { getWorkbookNotice, setWorkbookNotice } from "./workbook-files";

const catalog = vi.hoisted(() => {
  const empty = { tables: [], created: [] } as unknown as Catalog;
  let current = empty;
  const listeners = new Set<() => void>();
  return {
    getCatalog: () => current,
    subscribeToCatalog: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    createView: vi.fn(async (_name: string, _select: string) => {}),
    set(change: object) {
      current = { ...empty, ...change };
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("@/features/catalog/catalog", () => catalog);
const queryRun = vi.hoisted(() => ({ runQuery: vi.fn() }));
vi.mock("@/features/results/query-run", () => queryRun);

const table = (name: string, columns: Record<string, string>) => ({
  name,
  source: new File([], `${name}.csv`),
  columns: Object.entries(columns).map(([column, type]) => ({ name: column, type })),
});

describe("RerunDialog", () => {
  const onOpenChange = vi.fn();
  const open = () => render(<RerunDialog open onOpenChange={onOpenChange} />);
  const use = () => screen.getByRole("button", { name: "Use these tables" });

  beforeEach(() => {
    setTabSql(activeTab().id, "SELECT region, total FROM sales");
    setWorkbookTables([
      { name: "sales", columns: { region: "VARCHAR", total: "DOUBLE" } },
      { name: "closed_tab", columns: { id: "BIGINT" } },
    ]);
  });
  afterEach(() => {
    act(() => {
      catalog.set({});
      resetTabs();
      setWorkbookNotice(null);
    });
    vi.clearAllMocks();
  });

  it("fills in matches, takes the user's choices and makes the view without running a query", async () => {
    const user = userEvent.setup();
    open();
    expect(use()).toHaveAccessibleDescription("Import the new file first.");
    expect(screen.queryByText("closed_tab")).toBeNull();

    // The new file finishes importing while the form is open.
    act(() =>
      catalog.set({ tables: [table("sales_dec", { Region: "VARCHAR", amount: "VARCHAR" })] }),
    );
    expect(screen.getByLabelText("Table")).toHaveValue("sales_dec");
    expect(screen.getByLabelText("region")).toHaveValue("Region");
    const total = screen.getByLabelText("total");
    expect(total).toHaveAccessibleDescription("Queries that use total will fail.");

    await user.selectOptions(total, "amount");
    expect(total).toHaveAccessibleDescription(
      "total was DOUBLE in the workbook, and amount is VARCHAR.",
    );
    expect(catalog.createView).not.toHaveBeenCalled();

    await user.click(use());
    expect(catalog.createView).toHaveBeenCalledExactlyOnceWith(
      "sales",
      'SELECT "Region" AS "region", "amount" AS "total" FROM "sales_dec"',
    );
    expect(queryRun.runQuery).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(getWorkbookNotice()).toBe(
      "Until you reload the page, sales now reads sales_dec. Run the queries when you're ready.",
    );
  });

  it("moves the focus to the editor once done, and back to what opened it on Cancel", async () => {
    catalog.set({ tables: [table("sales_dec", { region: "VARCHAR", total: "DOUBLE" })] });
    function Workbench() {
      const [shown, setShown] = useState(false);
      return (
        <>
          <textarea aria-label="Editor" />
          <WorkbookNotice onRerun={() => setShown(true)} />
          <RerunDialog open={shown} onOpenChange={setShown} />
        </>
      );
    }
    setWorkbookNotice("Opened 1 query.", true);
    const user = userEvent.setup();
    render(<Workbench />);
    setEditorFocuser(() => screen.getByLabelText("Editor").focus());
    const opener = screen.getByRole("button", { name: "Match a new file" });

    await user.click(opener);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(opener).toHaveFocus());

    await user.click(opener);
    await user.click(use());
    await waitFor(() => expect(screen.getByLabelText("Editor")).toHaveFocus());
    expect(opener).not.toBeInTheDocument();
    setEditorFocuser(null);
  });

  it("never replaces a table that has the name", () => {
    catalog.set({ tables: [table("sales", { region: "VARCHAR", amount: "DOUBLE" })] });
    open();
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/loaded, but without total\. It won't be replaced\./)).toBeVisible();
    expect(use()).toBeDisabled();
    expect(use()).toHaveAccessibleDescription("There's no table left to match.");

    act(() => catalog.set({ tables: [table("sales", { region: "VARCHAR", total: "VARCHAR" })] }));
    expect(dialog.getByText(/^Already loaded\./)).toBeVisible();
    expect(
      dialog.getByText("total was DOUBLE in the workbook, and total is VARCHAR."),
    ).toBeVisible();
    expect(use()).toBeDisabled();
  });

  it("stays open and says why a view couldn't be made", async () => {
    catalog.set({ tables: [table("sales_dec", { region: "VARCHAR" })] });
    catalog.createView.mockRejectedValueOnce(new Error("Out of memory"));
    const user = userEvent.setup();
    open();
    await user.click(use());
    expect(await screen.findByRole("alert")).toHaveTextContent("Out of memory");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(use()).toBeEnabled();
  });
});
