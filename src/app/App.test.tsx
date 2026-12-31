import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { EngineStatus } from "@/engine/engine";
import { setChartPreset } from "@/features/charts/chart-preset";
import { activeTab, resetTabs, setTabSql } from "@/features/editor/tabs";
import { findSqlEditor } from "@/features/editor/test-utils";
import { showQuery } from "@/features/notebook/view";
import { resetQueryRun, runQuery } from "@/features/results/query-run";
import { endTour } from "@/features/tour/tour-step";
import { serializeWorkbook } from "@/features/workbook/workbook";
import { setWorkbookNotice } from "@/features/workbook/workbook-files";
import { marks } from "@/lib/user-timing";
import { App } from "./App";

// The real engine needs a Web Worker and WebAssembly; here it's a status the tests control.
const engine = vi.hoisted(() => {
  let status: EngineStatus = { state: "idle" };
  const listeners = new Set<() => void>();
  return {
    startEngine: vi.fn(),
    getEngineStatus: () => status,
    subscribeToEngineStatus: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setStatus(next: EngineStatus) {
      status = next;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("@/engine/engine", () => engine);

const sw = vi.hoisted(() => ({ waiting: false, register: vi.fn() }));
vi.mock("virtual:pwa-register/react", async () => {
  const { useState } = await import("react");
  return {
    useRegisterSW: () => {
      useState(sw.register);
      return { needRefresh: useState(sw.waiting), updateServiceWorker: async () => {} };
    },
  };
});

describe("App shell", () => {
  beforeEach(() => {
    engine.setStatus({ state: "idle" });
    engine.startEngine.mockClear();
  });

  afterEach(() => {
    showQuery();
    performance.clearMarks();
  });

  it("renders the top bar with the wordmark", () => {
    render(<App />);

    const banner = screen.getByRole("banner");
    expect(banner).toBeInTheDocument();
    // Light and dark wordmarks are both in the DOM; CSS shows the one for the active theme.
    expect(screen.getAllByRole("img", { name: "Blinkql" })).toHaveLength(2);
  });

  it("names the page with a main heading", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(/Blinkql/);
  });

  it("renders the workspace with the SQL editor", async () => {
    render(<App />);

    const editor = await findSqlEditor();
    const workspace = screen.getByRole("main", { name: "Workspace" });
    expect(workspace).toContainElement(document.querySelector("[data-sql-editor]"));
    expect(editor.getByRole("textbox", { name: "SQL editor" })).toBeInTheDocument();
  });

  it("starts with a link that skips to the workspace without changing the URL", () => {
    render(<App />);

    const skip = screen.getByRole("link", { name: "Skip to the workspace" });
    skip.focus();
    act(() => skip.click());
    expect(screen.getByRole("main", { name: "Workspace" })).toHaveFocus();
    expect(location.hash).toBe("");
  });

  it("marks the app shell for the benchmark harness", () => {
    render(<App />);

    expect(performance.getEntriesByName(marks.appShell, "mark")).toHaveLength(1);
  });

  it("starts the engine once the shell has been painted", async () => {
    render(<App />);

    expect(engine.startEngine).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Starting engine…");

    // Queued after the app's own frame callback, so it runs after the engine has been started.
    await act(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
    expect(engine.startEngine).toHaveBeenCalledOnce();
  });

  it("shows the DuckDB version once the engine is ready", () => {
    render(<App />);

    act(() => engine.setStatus({ state: "ready", version: "v1.4.1" }));
    expect(screen.getByRole("status")).toHaveTextContent("Engine ready · DuckDB v1.4.1");
  });

  it.each<EngineStatus>([
    { state: "ready", version: "v1.4.1" },
    { state: "failed", error: new Error("out of memory") },
  ])("registers the service worker only once the engine is $state", (settled) => {
    sw.register.mockClear();
    render(<App />);
    act(() => engine.setStatus({ state: "starting" }));
    expect(sw.register).not.toHaveBeenCalled();

    act(() => engine.setStatus(settled));
    expect(sw.register).toHaveBeenCalledOnce();
  });

  it("keeps offering a new version while the engine restarts", async () => {
    sw.waiting = true;
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: async () => ({ active: {}, waiting: {} }) },
    });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "serviceWorker"));
    render(<App />);
    await act(async () => engine.setStatus({ state: "ready", version: "v1.4.1" }));
    act(() => engine.setStatus({ state: "starting" }));
    sw.waiting = false;

    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });

  it("says why the engine failed to start", () => {
    render(<App />);

    act(() => engine.setStatus({ state: "failed", error: new Error("out of memory") }));
    expect(screen.getByRole("status")).toHaveTextContent("Engine failed to start: out of memory");
  });

  it("offers a restart when the engine failed to start or crashed", () => {
    render(<App />);
    expect(screen.queryByRole("button", { name: "Restart engine" })).not.toBeInTheDocument();

    act(() => engine.setStatus({ state: "failed", error: new Error("out of memory") }));
    expect(screen.getByRole("button", { name: "Restart engine" })).toBeInTheDocument();

    act(() => engine.setStatus({ state: "crashed", error: new Error("worker died") }));
    expect(screen.getByRole("status")).toHaveTextContent("Engine stopped: worker died");
    expect(screen.getByRole("button", { name: "Restart engine" })).toBeInTheDocument();
  });

  it("switches the results to the chart when a template's chart preset arrives", async () => {
    render(<App />);
    const chart = screen.getByRole("button", { name: "Chart" });
    expect(chart).toHaveAttribute("aria-pressed", "false");

    act(() => setChartPreset({ sql: "SELECT 1 AS x", type: "bar", x: "x" }));
    expect(chart).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("region", { name: "Chart" })).toBeInTheDocument();
    act(() => setChartPreset(null));
  });

  it("switches to the notebook and back, and shows the results of a query run meanwhile", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Notebook" }));
    // It loads on demand, which can take a while the first time.
    await screen.findByRole("region", { name: "Notebook" }, { timeout: 10_000 });
    expect(screen.queryByRole("region", { name: "Query" })).toBeNull();

    act(() => void runQuery("SELECT 1"));
    expect(screen.getByRole("region", { name: "Query" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Notebook" })).toBeNull();
    act(() => resetQueryRun());
  }, 15_000);

  it("reaches every core action from the command palette", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Commands" }));

    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Run queryCtrl+Enter",
      "Cancel queryEsc",
      "Format SQLShift+Alt+F",
      "New query tab",
      "Rename query tab",
      "Close query tab",
      "Next query tabAlt+Page Down",
      "Previous query tabAlt+Page Up",
      "Show notebook",
      "Show query view",
      "Run the whole notebook",
      "Show table",
      "Show chart",
      "Export as CSV",
      "Export as Parquet",
      "Export as Excel",
      "Export as JSON",
      "Export as NDJSON",
      "Export as HTML report",
      "Share query",
      "Share workbook",
      "Save workbook",
      "Open workbook",
      "Re-run a workbook on a new file",
      "Browse templates",
      "Group and summarise",
      "Combine tables",
      "Compare tables",
      "Import files",
      "Paste table",
      "Load sample data: Shop orders",
      "Load sample data: Website events",
      "Load sample data: Subscriptions",
      "Load sample data: Machine telemetry",
      "Load sample data: Breakdown log",
      "Load sample data: Shift output",
      "Load sample data: Attendance",
      "Load sample data: Quality checks",
      "Load sample data: ERP work orders",
      "Load sample data: MES work orders",
      "Load sample data: Item import",
      "Load sample data: Plants",
      "Load sample data: Shipments",
      "Load sample data: Sales lines",
      "Take the tour",
      "Restart engine",
      "Clear all data on this device",
      "Show keyboard shortcuts",
    ]);
    // Nothing is running and there's no result yet.
    const disabled = options.filter((option) => option.getAttribute("aria-disabled") === "true");
    expect(disabled.map((option) => option.textContent)).toEqual([
      "Cancel queryEsc",
      "Close query tab",
      "Next query tabAlt+Page Down",
      "Previous query tabAlt+Page Up",
      "Run the whole notebook",
      "Export as CSV",
      "Export as Parquet",
      "Export as Excel",
      "Export as JSON",
      "Export as NDJSON",
      "Export as HTML report",
      "Share query",
      "Share workbook",
      "Save workbook",
      "Re-run a workbook on a new file",
    ]);
  });

  it("switches to the chart and back from the command palette", async () => {
    const user = userEvent.setup();
    render(<App />);
    const chart = screen.getByRole("button", { name: "Chart" });

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("show chart{Enter}");
    await waitFor(() => expect(chart).toHaveAttribute("aria-pressed", "true"));

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("show table{Enter}");
    await waitFor(() => expect(chart).toHaveAttribute("aria-pressed", "false"));
  });

  it("starts the tour from the command palette", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("take the tour{Enter}");
    expect(await screen.findByRole("region", { name: "Tour" })).toBeInTheDocument();
    act(() => endTour());
  });

  it("opens the keyboard shortcuts from the command palette", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("shortcuts{Enter}");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("saves the query tabs as a workbook from the command palette", async () => {
    URL.createObjectURL = vi.fn(() => "blob:workbook");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const user = userEvent.setup();
    render(<App />);
    act(() => setTabSql(activeTab().id, "SELECT 1"));

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("save workbook{Enter}");

    expect(await screen.findByText(/^Downloaded blinkql-workbook-/)).toBeInTheDocument();
    expect(click).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/^Downloaded/)).not.toBeInTheDocument();
    act(() => resetTabs());
  });

  it("opens a workbook as query tabs from the command palette", async () => {
    const user = userEvent.setup();
    render(<App />);
    const input = screen.getByLabelText<HTMLInputElement>("Open workbook");
    const pick = vi.spyOn(input, "click");

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("open workbook{Enter}");
    await waitFor(() => expect(pick).toHaveBeenCalledOnce());

    const workbook = { tables: [], queries: [{ name: "Monthly", sql: "SELECT 1", params: {} }] };
    const file = new File([serializeWorkbook(workbook)], "monthly.blinkql");
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByRole("tab", { name: "Monthly" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    act(() => {
      resetTabs();
      setWorkbookNotice(null);
    });
  });

  it("offers to match a new file after opening a workbook whose tables aren't loaded", async () => {
    const user = userEvent.setup();
    render(<App />);
    const workbook = {
      tables: [{ name: "sales", columns: { region: "VARCHAR" } }],
      queries: [{ name: "Monthly", sql: "FROM sales", params: {} }],
    };
    const file = new File([serializeWorkbook(workbook)], "monthly.blinkql");
    fireEvent.change(screen.getByLabelText("Open workbook"), { target: { files: [file] } });

    await user.click(await screen.findByRole("button", { name: "Match a new file" }));
    const dialog = await screen.findByRole("dialog", { name: "Re-run a workbook on a new file" });
    expect(within(dialog).getByRole("group", { name: "sales" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("re-run a workbook{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Re-run a workbook on a new file" }),
    ).toBeInTheDocument();
    act(() => {
      resetTabs();
      setWorkbookNotice(null);
    });
  });

  describe("on a screen too narrow for the sidebar", () => {
    const screenWidth = { narrow: true, listeners: new Set<() => void>() };

    /** Turns the screen, as a tablet does when rotated, and tells the media query listeners. */
    const turnScreen = (narrow: boolean) =>
      act(() => {
        screenWidth.narrow = narrow;
        for (const listener of screenWidth.listeners) listener();
      });

    beforeEach(() => {
      screenWidth.narrow = true;
      vi.stubGlobal("matchMedia", (media: string) => {
        // Other queries, such as the editor's for printing, never change here.
        const isWidth = media === "(width < 64rem)";
        return {
          get matches() {
            return isWidth && screenWidth.narrow;
          },
          media,
          addEventListener: (_type: string, listener: () => void) =>
            isWidth && screenWidth.listeners.add(listener),
          removeEventListener: (_type: string, listener: () => void) =>
            screenWidth.listeners.delete(listener),
        };
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      resetQueryRun();
    });

    it("keeps the sidebar in a sheet that the Tables button opens and Close closes", async () => {
      const user = userEvent.setup();
      render(<App />);
      const open = screen.getByRole("button", { name: "Tables" });
      expect(screen.queryByRole("complementary", { name: "Tables" })).not.toBeInTheDocument();

      await user.click(open);
      const sheet = await screen.findByRole("dialog", { name: "Tables and queries" });
      expect(within(sheet).getByRole("complementary", { name: "Tables" })).toBeInTheDocument();
      expect(within(sheet).getByRole("region", { name: "Queries" })).toBeInTheDocument();

      await user.click(within(sheet).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(open).toHaveFocus();
    });

    it("gives the focus back to Tables on closing, even if tapping it didn't focus it", async () => {
      const user = userEvent.setup();
      render(<App />);
      const open = screen.getByRole("button", { name: "Tables" });

      // Safari doesn't focus a button that's clicked or tapped, so focus stays on the page.
      fireEvent.click(open);
      const sheet = await screen.findByRole("dialog", { name: "Tables and queries" });
      await user.click(within(sheet).getByRole("button", { name: "Close" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(open).toHaveFocus();
    });

    it("doesn't reopen the sheet when the screen turns wide and back", async () => {
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole("button", { name: "Tables" }));
      await screen.findByRole("dialog", { name: "Tables and queries" });

      turnScreen(false);
      expect(screen.getByRole("complementary", { name: "Tables" })).toBeInTheDocument();
      // The focus was in the sheet; it stays in the app rather than falling to the page.
      await waitFor(() => expect(screen.getByRole("main", { name: "Workspace" })).toHaveFocus());
      turnScreen(true);

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name: "Tables" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    });

    it("keeps the focus in the app when the screen turns wide and Tables goes", () => {
      render(<App />);
      screen.getByRole("button", { name: "Tables" }).focus();

      turnScreen(false);

      expect(screen.getByRole("main", { name: "Workspace" })).toHaveFocus();
    });

    it("keeps the focus in the app when something else renders before the width change is reported", () => {
      screenWidth.narrow = false;
      render(<App />);
      const sidebar = screen.getByRole("complementary", { name: "Tables" });
      within(sidebar).getAllByRole("button")[0]?.focus();
      expect(sidebar).toContainElement(document.activeElement as HTMLElement);

      screenWidth.narrow = true;
      act(() => engine.setStatus({ state: "starting" }));
      turnScreen(true);

      expect(screen.getByRole("button", { name: "Tables" })).toHaveFocus();
    });

    it("leaves the focus alone when the screen turns wide with nothing focused", () => {
      render(<App />);
      // Focused once, then left without focusing anything else, as a tap can in Safari.
      const tables = screen.getByRole("button", { name: "Tables" });
      tables.focus();
      tables.blur();

      turnScreen(false);

      expect(document.body).toHaveFocus();
    });

    it("closes the sheet when a query starts", async () => {
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole("button", { name: "Tables" }));
      await screen.findByRole("dialog", { name: "Tables and queries" });

      act(() => void runQuery("SELECT 1"));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });
  });
});
