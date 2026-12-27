import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { tableFromArrays } from "apache-arrow";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getChartPreset, setChartPreset } from "@/features/charts/chart-preset";
import { resetQueryRun, runQuery } from "@/features/results/query-run";
import { streamOf } from "@/features/results/test-utils";
import { editorContents, insertIntoEditor, replaceEditorContents } from "./insert";
import { QueryPanel, type QueryPanelHandle } from "./QueryPanel";
import { activeTab, addTabs, closeTab, getTabs, resetTabs, selectTab } from "./tabs";
import { findSqlEditor } from "./test-utils";

// Each query waits until the test settles it.
const engine = vi.hoisted(() => {
  let settle: { resolve: (value: unknown) => void; reject: (error: Error) => void } | null = null;
  return {
    query: vi.fn(),
    streamQuery: vi.fn(
      (_sql: string, signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          settle = { resolve, reject };
          signal?.addEventListener("abort", () => reject(new Error("query was canceled")));
        }),
    ),
    finish: (value: unknown) => settle?.resolve(value),
    fail: (error: Error) => settle?.reject(error),
  };
});
vi.mock("@/engine/engine", () => engine);

describe("QueryPanel", () => {
  afterEach(() => {
    act(() => resetQueryRun());
    vi.clearAllMocks();
    // Text sent without an editor waits for the next one, so it mustn't reach the next test's.
    cleanup();
    replaceEditorContents("");
    resetTabs();
  });

  it("shows a labelled SQL editor and a Run button with its shortcut", async () => {
    render(<QueryPanel />);

    expect((await findSqlEditor()).getByRole("textbox", { name: "SQL editor" })).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter",
    );
    expect(screen.getByRole("button", { name: "Run" })).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter",
    );
    expect(screen.getByText("Press Ctrl+Enter to run the query.")).toBeInTheDocument();
  });

  it("asks before running a shared tab's query, then opens its result in the tab's chart", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const sql = "SELECT * FROM read_csv($url)";
    const chart = { sql, type: "bar", x: "a" } as const;
    addTabs([
      {
        name: "Q",
        sql,
        params: { url: "https://a.example/" },
        shared: sql,
        chart,
        opensInChart: true,
      },
    ]);
    engine.query.mockResolvedValue(tableFromArrays({ sql: ['{"error":true}'] }));
    render(<QueryPanel />);
    await findSqlEditor();

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(engine.streamQuery).not.toHaveBeenCalled();
    expect(getChartPreset()).toBeNull();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const ran = "SELECT * FROM read_csv('https://a.example/')";
    await waitFor(() => expect(engine.streamQuery).toHaveBeenCalledWith(ran, expect.anything()));
    expect(getChartPreset()).toEqual({ ...chart, sql: ran });
    setChartPreset(null);
    vi.unstubAllGlobals();
  });

  it("doesn't run an empty editor", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(engine.streamQuery).not.toHaveBeenCalled();
  });

  it("runs names inserted from elsewhere, such as the schema browser", async () => {
    const { unmount } = render(<QueryPanel />);
    await findSqlEditor();

    act(() => insertIntoEditor("SELECT * FROM "));
    act(() => insertIntoEditor("orders"));
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(engine.streamQuery).toHaveBeenCalledWith("SELECT * FROM orders", expect.anything());

    unmount();
    expect(() => insertIntoEditor("SELECT 3")).not.toThrow();
  });

  it("lets other parts read and replace the whole editor, such as the query history", async () => {
    const { unmount } = render(<QueryPanel />);
    await findSqlEditor();

    act(() => insertIntoEditor("SELECT 1"));
    expect(editorContents()).toBe("SELECT 1");
    act(() => replaceEditorContents("SELECT 2"));
    expect(editorContents()).toBe("SELECT 2");
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(engine.streamQuery).toHaveBeenCalledWith("SELECT 2", expect.anything());

    unmount();
    expect(editorContents()).toBe("");
    expect(() => replaceEditorContents("SELECT 3")).not.toThrow();
  });

  it("keeps what other parts send before the editor has loaded, and starts with it", async () => {
    act(() => replaceEditorContents("SELECT 1"));
    act(() => insertIntoEditor(" + 1"));
    expect(editorContents()).toBe("SELECT 1 + 1");

    render(<QueryPanel />);
    await findSqlEditor();
    expect(editorContents()).toBe("SELECT 1 + 1");
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(engine.streamQuery).toHaveBeenCalledWith("SELECT 1 + 1", expect.anything());
  });

  it("runs what Run would through its handle, such as from the command palette", async () => {
    const panel = createRef<QueryPanelHandle>();
    render(<QueryPanel ref={panel} />);
    await findSqlEditor();

    act(() => replaceEditorContents("  SELECT 1\n"));
    act(() => panel.current?.run());
    expect(engine.streamQuery).toHaveBeenCalledWith("SELECT 1", expect.anything());
  });

  it("turns Run into a running state with a timer, then reports the result", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    let running!: Promise<void>;
    act(() => {
      running = runQuery("SELECT * FROM range(40)");
    });
    const button = screen.getByRole("button", { name: /^Running \d+ ms$/ });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Running…")).toBeInTheDocument();

    await act(async () => {
      engine.finish(streamOf(tableFromArrays({ n: Int32Array.from({ length: 40 }, (_, i) => i) })));
      await running;
    });
    expect(screen.getByRole("button", { name: "Run" })).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByText(/^40 rows in \d+ ms$/)).toBeInTheDocument();
  });

  it("offers Cancel only while a query runs, and cancels it", async () => {
    render(<QueryPanel />);
    await findSqlEditor();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();

    let running!: Promise<void>;
    act(() => {
      running = runQuery("SELECT * FROM range(40)");
    });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveAttribute("aria-keyshortcuts", "Escape");

    await userEvent.click(cancel);
    await act(() => running);
    expect(screen.getByText(/^Cancelled after \d+ ms$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });

  it("cancels the running query on Escape", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    let running!: Promise<void>;
    act(() => {
      running = runQuery("SELECT * FROM range(40)");
    });
    await userEvent.keyboard("{Escape}");
    await act(() => running);
    expect(screen.getByText(/^Cancelled after \d+ ms$/)).toBeInTheDocument();
  });

  it("cancels with Escape while the focus is still on Run", async () => {
    render(<QueryPanel />);
    await findSqlEditor();
    act(() => replaceEditorContents("SELECT 1"));
    await userEvent.click(screen.getByRole("button", { name: /^Run/ }));
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText(/^Cancelled after/)).toBeInTheDocument();
  });

  it("says when a query failed, and why", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    await act(async () => {
      const running = runQuery("SELEC 1");
      engine.fail(
        new Error(
          'Parser Error: {"exception_type":"Parser","exception_message":"syntax error at or near \\"SELEC\\"","error_subtype":"SYNTAX_ERROR","position":"0"}',
        ),
      );
      await running;
    });
    expect(screen.getByRole("alert")).toHaveTextContent('Syntax error near "SELEC"');
    expect(screen.getByText(/^Failed after \d+ ms$/)).toBeInTheDocument();
  });

  it("points at an error in the query itself, not in the earlier query it reads", async () => {
    addTabs([
      { name: "Totals", sql: "SELECT 1 AS a", params: {} },
      { name: "Next", sql: "SELECT nope\nFROM Totals", params: {} },
    ]);
    selectTab(getTabs().tabs.at(-1)?.id ?? "");
    render(<QueryPanel />);
    await findSqlEditor();
    const failAt = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Run" }));
      const sql = engine.streamQuery.mock.lastCall?.[0] ?? "";
      const position = String(sql.indexOf(name));
      await act(async () =>
        engine.fail(new Error(JSON.stringify({ exception_type: "Binder", position }))),
      );
    };

    await failAt("nope");
    expect(screen.getByText("Line 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to error" })).toBeInTheDocument();

    await failAt("1 AS a");
    expect(screen.getByRole("alert")).toHaveTextContent("SELECT 1 AS a");
    expect(screen.queryByRole("button", { name: "Go to error" })).not.toBeInTheDocument();
  });

  it("shows an input for each parameter and runs with their values as literals", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    act(() => replaceEditorContents("SELECT * FROM t WHERE plant = $plant AND n > $min -- $note"));
    expect(screen.getByRole("group", { name: "Query parameters" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "$note" })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "$plant" }), "O'Hare");
    await userEvent.type(screen.getByRole("textbox", { name: "$min" }), "5{Enter}");
    expect(engine.streamQuery).toHaveBeenCalledWith(
      "SELECT * FROM t WHERE plant = 'O''Hare' AND n > 5 -- $note",
      expect.anything(),
    );
  });

  it("hides the parameters when the SQL has none", async () => {
    render(<QueryPanel />);
    await findSqlEditor();
    act(() => replaceEditorContents("SELECT $1"));
    expect(screen.queryByRole("group", { name: "Query parameters" })).not.toBeInTheDocument();
  });

  it("keeps SQL and parameter values per tab", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    act(() => replaceEditorContents("SELECT $a"));
    await userEvent.type(screen.getByRole("textbox", { name: "$a" }), "1");
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));
    const second = screen.getByRole("tab", { name: "Query 2" });
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(editorContents()).toBe("");
    act(() => replaceEditorContents("SELECT 2"));

    await userEvent.click(screen.getByRole("tab", { name: "Query 1" }));
    expect(editorContents()).toBe("SELECT $a");
    expect(screen.getByRole("textbox", { name: "$a" })).toHaveValue("1");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Query 1");
  });

  it("moves between tabs with the arrow keys and Alt+Page Down, and closes one with Delete", async () => {
    render(<QueryPanel />);
    await findSqlEditor();
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));

    const tab = (name: string) => screen.getByRole("tab", { name });
    act(() => tab("Query 3").focus());
    await userEvent.keyboard("{ArrowRight}");
    expect(tab("Query 1")).toHaveFocus();
    expect(tab("Query 1")).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{End}");
    expect(tab("Query 3")).toHaveFocus();
    await userEvent.keyboard("{Alt>}{PageDown}{/Alt}");
    expect(tab("Query 1")).toHaveFocus();
    await userEvent.keyboard("{Delete}");
    expect(screen.getAllByRole("tab").map((element) => element.textContent)).toEqual([
      "Query 2",
      "Query 3",
    ]);
    expect(tab("Query 2")).toHaveFocus();
  });

  it("announces a closed tab and focuses it when Undo is activated", async () => {
    const user = userEvent.setup();
    render(<QueryPanel />);
    await findSqlEditor();
    await user.click(screen.getByRole("button", { name: "New tab" }));
    const second = () => screen.getByRole("tab", { name: "Query 2" });
    act(() => second().focus());
    await user.keyboard("{Delete}");

    const message = screen.getByText("Tab closed.");
    expect(message.closest('[aria-live="polite"]')).toHaveTextContent(
      "Tab closed. Undo available.",
    );
    const undo = screen.getByRole("button", { name: "Undo close query tab" });
    expect(undo).toHaveAttribute("aria-keyshortcuts", "Shift+Alt+PageUp");
    act(() => undo.focus());
    await user.keyboard("{Enter}");

    expect(second()).toHaveAttribute("aria-selected", "true");
    expect(second()).toHaveFocus();
    expect(message).not.toBeInTheDocument();
    expect(undo).not.toBeInTheDocument();
  });

  it("reopens a tab with its SQL and parameters from the shortcut", async () => {
    const user = userEvent.setup();
    render(<QueryPanel />);
    await findSqlEditor();
    act(() => replaceEditorContents("SELECT $a"));
    await user.type(screen.getByRole("textbox", { name: "$a" }), "42");
    await user.click(screen.getByRole("button", { name: "New tab" }));
    const first = () => screen.getByRole("tab", { name: "Query 1" });
    await user.click(within(first()).getByTitle("Close tab"));
    fireEvent.keyDown(window, { key: "PageUp", shiftKey: true, altKey: true });

    expect(first()).toHaveAttribute("aria-selected", "true");
    expect(editorContents()).toBe("SELECT $a");
    expect(screen.getByRole("textbox", { name: "$a" })).toHaveValue("42");
    expect(screen.queryByRole("button", { name: "Undo close query tab" })).not.toBeInTheDocument();
  });

  it("leaves the reopen shortcut alone with no closed tab or while a dialog is open", async () => {
    const user = userEvent.setup();
    render(<QueryPanel />);
    await findSqlEditor();
    const shortcut = { key: "PageUp", shiftKey: true, altKey: true };
    const first = screen.getByRole("tab", { name: "Query 1" });
    expect(fireEvent.keyDown(first, shortcut)).toBe(true);
    expect(screen.queryByText("Tab closed.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "New tab" }));
    act(() => closeTab(activeTab().id));
    expect(screen.getByText("Tab closed.")).toBeInTheDocument();
    const reset = render(<div role="alertdialog" aria-label="Confirm reset" data-open="" />);
    expect(fireEvent.keyDown(window, shortcut)).toBe(true);
    expect(screen.queryByRole("tab", { name: "Query 2" })).not.toBeInTheDocument();
    reset.unmount();
    await user.dblClick(first);

    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(fireEvent.keyDown(name, shortcut)).toBe(true);
    expect(screen.queryByRole("tab", { name: "Query 2", hidden: true })).not.toBeInTheDocument();
  });

  it("doesn't switch tabs with Alt+Page Down while a dialog is open", async () => {
    render(<QueryPanel />);
    await findSqlEditor();
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));
    await userEvent.dblClick(screen.getByRole("tab", { name: "Query 2" }));
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Alt>}{PageDown}{/Alt}");
    expect(screen.getByRole("tab", { name: "Query 2", hidden: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("renames a tab from a dialog opened by double-click", async () => {
    render(<QueryPanel />);
    await findSqlEditor();

    await userEvent.dblClick(screen.getByRole("tab", { name: "Query 1" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Downtime{Enter}");
    expect(await screen.findByRole("tab", { name: "Downtime" })).toBeInTheDocument();
  });

  it("formats the SQL through its handle, and says when it can't", async () => {
    await import("sql-formatter");
    const panel = createRef<QueryPanelHandle>();
    render(<QueryPanel ref={panel} />);
    await findSqlEditor();

    act(() => replaceEditorContents("select a,b from t"));
    act(() => panel.current?.format());
    await waitFor(() => expect(editorContents()).toBe("select\n  a,\n  b\nfrom\n  t"));

    act(() => replaceEditorContents("select (a from t"));
    act(() => panel.current?.format());
    expect(await screen.findByText(/^Couldn't format the SQL/)).toBeInTheDocument();
  }, 30_000);
});
