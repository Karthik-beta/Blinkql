import { PanelLeft, RotateCcw, X } from "lucide-react";
import {
  lazy,
  Profiler,
  type RefObject,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  type EngineStatus,
  getEngineStatus,
  startEngine,
  subscribeToEngineStatus,
} from "@/engine/engine";
import { type CatalogHandle, CatalogPanel } from "@/features/catalog/CatalogPanel";
import {
  followQueries,
  getCatalog,
  pasteTable,
  restoreDatasets,
  subscribeToCatalog,
} from "@/features/catalog/catalog";
import { FileDropOverlay } from "@/features/catalog/FileDropOverlay";
import { getChartPreset, subscribeToChartPreset } from "@/features/charts/chart-preset";
import { CommandPalette } from "@/features/commands/CommandPalette";
import type { Command } from "@/features/commands/command";
import { CompareDialog } from "@/features/compare/CompareDialog";
import { QueryPanel, type QueryPanelHandle } from "@/features/editor/QueryPanel";
import {
  formatShortcut,
  nextTabShortcut,
  previousTabShortcut,
  runShortcut,
} from "@/features/editor/shortcut";
import { TabSaveNotice } from "@/features/editor/TabSaveNotice";
import {
  activeTab,
  addTab,
  closeTab,
  getTabs,
  moveTab,
  subscribeToTabs,
} from "@/features/editor/tabs";
import { HistoryPanel } from "@/features/history/HistoryPanel";
import { startHistory } from "@/features/history/history";
import { getView, showNotebook, showQuery, subscribeToView } from "@/features/notebook/view";
import { ExportButtons, type ExportHandle, exportFormats } from "@/features/results/ExportButtons";
import { GridBar } from "@/features/results/GridBar";
import { cancelQuery, getQueryRun, subscribeToQueryRun } from "@/features/results/query-run";
import { ResultsTable } from "@/features/results/ResultsTable";
import { samples } from "@/features/samples/samples";
import { ShareDialog, type ShareHandle } from "@/features/share/ShareDialog";
import { CombineDialog } from "@/features/summarise/CombineDialog";
import type { FormDialogHandle } from "@/features/summarise/FormDialog";
import { SummariseDialog, type SummariseHandle } from "@/features/summarise/SummariseDialog";
import { TemplatesDialog, type TemplatesHandle } from "@/features/templates/TemplatesDialog";
import { Tour, TourInvite } from "@/features/tour/Tour";
import { startTour } from "@/features/tour/tour-step";
import { WorkbookNotice } from "@/features/workbook/WorkbookNotice";
import {
  openFiles,
  openLinkedWorkbook,
  saveWorkbook,
  WORKBOOK_EXTENSION,
} from "@/features/workbook/workbook-files";
import { afterNextPaint, markOnce, marks, recordCommit } from "@/lib/user-timing";
import wordmarkDark from "../../brand/logo/blinkql-wordmark-dark.svg";
import wordmarkLight from "../../brand/logo/blinkql-wordmark-light.svg";
import { OfflineIndicator } from "./OfflineIndicator";
import { restart } from "./restart";
import { UpdatePrompt } from "./UpdatePrompt";

// The chart panel loads when it's first shown; many sessions only use the table.
const ChartPanel = lazy(() =>
  import("@/features/charts/ChartPanel").then(({ ChartPanel }) => ({ default: ChartPanel })),
);

const NotebookView = lazy(() =>
  import("./on-demand").then(({ NotebookView }) => ({ default: NotebookView })),
);

// Below Tailwind's lg breakpoint the sidebar no longer fits beside the workspace, so it becomes a
// sheet that slides over it (Design Language, "Smaller screens").
const narrowScreen = "(width < 64rem)";

/** What had the focus as the screen last changed width, before the layout changed with it. */
let focusedAtWidthChange: Element | null = null;

const isNarrowScreen = () => matchMedia(narrowScreen).matches;

function describeEngine(status: EngineStatus): string {
  switch (status.state) {
    case "idle":
    case "starting":
      return "Starting engine…";
    case "ready":
      return `Engine ready · DuckDB ${status.version}`;
    case "failed":
      return `Engine failed to start: ${status.error.message}`;
    case "crashed":
      return `Engine stopped: ${status.error.message}`;
  }
}

/** The parts of the workbench whose actions the command palette runs. */
type Handles = {
  queryPanel: RefObject<QueryPanelHandle | null>;
  catalogPanel: RefObject<CatalogHandle | null>;
  templates: RefObject<TemplatesHandle | null>;
  exportButtons: RefObject<ExportHandle | null>;
  share: RefObject<ShareHandle | null>;
  summarise: RefObject<SummariseHandle | null>;
  combine: RefObject<FormDialogHandle | null>;
  compare: RefObject<FormDialogHandle | null>;
};

/**
 * The command palette with every core action, each doing what its button does, and the shortcut
 * reference it opens. A component of its own, so a query starting or finishing re-renders just
 * the palette, not the whole workbench.
 */
function Commands({
  handles: {
    queryPanel,
    catalogPanel,
    templates,
    exportButtons,
    share,
    summarise,
    combine,
    compare,
  },
  onShowChart,
  onClearDeviceData,
  onRerun,
  disabled,
}: {
  handles: Handles;
  onShowChart: (show: boolean) => void;
  onClearDeviceData: () => void;
  onRerun: () => void;
  disabled: boolean;
}) {
  const queryRun = useSyncExternalStore(subscribeToQueryRun, getQueryRun);
  const catalog = useSyncExternalStore(subscribeToCatalog, getCatalog);
  const { tabs, workbookTables } = useSyncExternalStore(subscribeToTabs, getTabs);
  const workbookInput = useRef<HTMLInputElement>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsDialog, setShortcutsDialog] = useState<typeof import("./on-demand") | string>();

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDialog, setLinkDialog] = useState<typeof import("./on-demand") | string>();

  async function openLinkDialog() {
    try {
      setLinkDialog(await import("./on-demand"));
      setLinkOpen(true);
    } catch (error) {
      setLinkDialog(String(error));
    }
  }

  async function openShortcutsDialog() {
    try {
      setShortcutsDialog(await import("./on-demand"));
      setShortcutsOpen(true);
    } catch (error) {
      setShortcutsDialog(String(error));
    }
  }

  const commands: Command[] = [
    {
      id: "run",
      label: "Run query",
      shortcut: runShortcut.label,
      disabled: queryRun.state === "running",
      run: () => queryPanel.current?.run(),
    },
    {
      id: "cancel",
      label: "Cancel query",
      shortcut: "Esc",
      disabled: queryRun.state !== "running",
      run: cancelQuery,
    },
    {
      id: "format",
      label: "Format SQL",
      shortcut: formatShortcut.label,
      run: () => queryPanel.current?.format(),
    },
    { id: "new-tab", label: "New query tab", run: () => addTab() },
    { id: "rename-tab", label: "Rename query tab", run: () => queryPanel.current?.renameTab() },
    {
      id: "close-tab",
      label: "Close query tab",
      disabled: tabs.length === 1,
      run: () => closeTab(activeTab().id),
    },
    {
      id: "next-tab",
      label: "Next query tab",
      shortcut: nextTabShortcut.label,
      disabled: tabs.length === 1,
      run: () => moveTab(1),
    },
    {
      id: "previous-tab",
      label: "Previous query tab",
      shortcut: previousTabShortcut.label,
      disabled: tabs.length === 1,
      run: () => moveTab(-1),
    },
    { id: "notebook", label: "Show notebook", run: showNotebook },
    { id: "query-view", label: "Show query view", run: showQuery },
    {
      id: "run-notebook",
      label: "Run the whole notebook",
      disabled: !tabs.some(({ sql }) => sql.trim()),
      run: () => {
        showNotebook();
        void import("./on-demand").then(({ runNotebook }) => runNotebook());
      },
    },
    { id: "table", label: "Show table", run: () => onShowChart(false) },
    { id: "chart", label: "Show chart", run: () => onShowChart(true) },
    ...exportFormats.map(({ format, label }) => ({
      id: `export-${format}`,
      label: `Export as ${label}`,
      disabled: queryRun.state !== "done" || queryRun.rowCount === 0,
      run: () => exportButtons.current?.exportAs(format),
    })),
    {
      id: "share",
      label: "Share query",
      disabled: queryRun.state !== "done",
      run: () => share.current?.open(),
    },
    {
      id: "share-workbook",
      label: "Share workbook",
      disabled: !tabs.some(({ sql }) => sql.trim()),
      run: openLinkDialog,
    },
    {
      id: "save-workbook",
      label: "Save workbook",
      disabled: !tabs.some(({ sql, text }) => sql.trim() || text?.trim()),
      run: () => void saveWorkbook(),
    },
    {
      id: "open-workbook",
      label: "Open workbook",
      run: () => workbookInput.current?.click(),
    },
    {
      id: "rerun-workbook",
      label: "Re-run a workbook on a new file",
      disabled: !workbookTables?.length,
      run: onRerun,
    },
    { id: "templates", label: "Browse templates", run: () => templates.current?.open() },
    { id: "summarise", label: "Group and summarise", run: () => summarise.current?.open() },
    { id: "combine", label: "Combine tables", run: () => combine.current?.open() },
    { id: "compare", label: "Compare tables", run: () => compare.current?.open() },
    { id: "import", label: "Import files", run: () => catalogPanel.current?.importFiles() },
    { id: "paste", label: "Paste table", run: () => void pasteTable() },
    ...samples.map(({ name, title }) => ({
      id: `sample-${name}`,
      label: `Load sample data: ${title}`,
      disabled: catalog.tables.some((table) => table.name === name),
      run: () => catalogPanel.current?.loadSample(name),
    })),
    { id: "tour", label: "Take the tour", run: startTour },
    { id: "restart", label: "Restart engine", run: () => void restart() },
    { id: "clear-device-data", label: "Clear all data on this device", run: onClearDeviceData },
    { id: "shortcuts", label: "Show keyboard shortcuts", run: openShortcutsDialog },
  ];
  return (
    <>
      <CommandPalette commands={commands} disabled={disabled} />
      <input
        ref={workbookInput}
        type="file"
        accept={WORKBOOK_EXTENSION}
        className="hidden"
        aria-label="Open workbook"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          // Clear the selection so picking the same file again still fires a change event.
          event.currentTarget.value = "";
          void openFiles(files);
        }}
      />
      {linkDialog &&
        (typeof linkDialog === "string" ? (
          <p role="alert" className="text-destructive text-xs">
            Couldn't open the workbook link. {linkDialog}
          </p>
        ) : (
          <linkDialog.WorkbookLinkDialog open={linkOpen} onOpenChange={setLinkOpen} />
        ))}
      {shortcutsDialog &&
        (typeof shortcutsDialog === "string" ? (
          <p role="alert" className="text-destructive text-xs">
            Couldn't open the keyboard shortcuts. {shortcutsDialog}
          </p>
        ) : (
          <shortcutsDialog.ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        ))}
    </>
  );
}

export function App() {
  const engine = useSyncExternalStore(subscribeToEngineStatus, getEngineStatus);
  const [engineSettled, setEngineSettled] = useState(false);
  const [showChart, setShowChart] = useState(false);
  const isNotebook = useSyncExternalStore(subscribeToView, getView) === "notebook";
  const chartPreset = useSyncExternalStore(subscribeToChartPreset, getChartPreset);
  // Not useSyncExternalStore: it reads the width in every render, so one that comes before the
  // change event would remove the focused control before the focus is noted.
  const [narrow, setNarrow] = useState(isNarrowScreen);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [clearDataOpen, setClearDataOpen] = useState(false);
  const [clearDataDialog, setClearDataDialog] = useState<typeof import("./on-demand") | string>();
  const [rerunOpen, setRerunOpen] = useState(false);
  const [rerunDialog, setRerunDialog] = useState<typeof import("./on-demand") | string>();
  const tablesButton = useRef<HTMLButtonElement>(null);
  const workspace = useRef<HTMLElement>(null);

  useEffect(() => {
    const query = matchMedia(narrowScreen);
    const onChange = () => {
      focusedAtWidthChange = document.activeElement;
      setNarrow(query.matches);
    };
    // The width may have changed since the first render.
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // Close the sheet on widening so it stays closed if the screen narrows again. If resizing
  // removed the focused control, move focus to Tables or the workspace in the new layout.
  useEffect(() => {
    if (!narrow) setSidebarOpen(false);
    if (focusedAtWidthChange?.isConnected === false) {
      (narrow ? tablesButton : workspace).current?.focus();
    }
    focusedAtWidthChange = null;
  }, [narrow]);

  useEffect(() => {
    if (engine.state !== "idle" && engine.state !== "starting") setEngineSettled(true);
  }, [engine.state]);

  useEffect(() => {
    if (chartPreset) setShowChart(true);
  }, [chartPreset]);

  const handles: Handles = {
    queryPanel: useRef(null),
    catalogPanel: useRef(null),
    templates: useRef(null),
    exportButtons: useRef(null),
    share: useRef(null),
    summarise: useRef(null),
    combine: useRef(null),
    compare: useRef(null),
  };

  // A query started from the sheet, such as Show rows or a history entry, closes it and the
  // notebook, so the results it's about to show aren't hidden behind them.
  useEffect(
    () =>
      subscribeToQueryRun(() => {
        if (getQueryRun().state !== "running") return;
        setSidebarOpen(false);
        showQuery();
      }),
    [],
  );

  useEffect(() => {
    // Benchmarked as "time to app shell" (bench/scenarios/time-to-app-shell.ts).
    markOnce(marks.appShell);
    void openLinkedWorkbook();
    void restoreDatasets();
    void startHistory();
    const unfollow = followQueries();
    // Start the engine while the user is still looking around, so the first query doesn't wait,
    // but only once the shell is on screen, so creating the worker doesn't delay the first paint.
    // A query sent before then starts it straight away.
    const cancelStart = afterNextPaint(startEngine);
    return () => {
      unfollow();
      cancelStart();
    };
  }, []);

  async function openClearDataDialog() {
    try {
      setClearDataDialog(await import("./on-demand"));
      setClearDataOpen(true);
    } catch (error) {
      setClearDataDialog(String(error));
    }
  }

  async function openRerunDialog() {
    try {
      setRerunDialog(await import("./on-demand"));
      setRerunOpen(true);
    } catch (error) {
      setRerunDialog(String(error));
    }
  }

  const sidebar = (
    <>
      <CatalogPanel
        ref={handles.catalogPanel}
        onSummarise={(table) => handles.summarise.current?.open(table)}
        onClearDeviceData={openClearDataDialog}
      />
      <HistoryPanel />
    </>
  );

  return (
    <div className="flex h-dvh flex-col">
      {/* The sidebar can hold hundreds of buttons (history). Focused here rather than by following
          the link, so the URL stays as it is. */}
      {/* biome-ignore lint/a11y/useValidAnchor: skip links are links, which is what screen reader users expect to find */}
      <a
        href="#workspace"
        className="sr-only z-50 rounded-md border bg-popover px-3 py-1 text-popover-foreground text-xs focus:not-sr-only focus:fixed focus:top-2 focus:left-4 focus:outline-2 focus:outline-ring pointer-coarse:focus:inline-flex pointer-coarse:focus:min-h-[44px] pointer-coarse:focus:min-w-[44px] pointer-coarse:focus:items-center"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("workspace")?.focus();
        }}
      >
        Skip to the workspace
      </a>
      <header className="flex h-11 shrink-0 items-center border-b bg-chrome px-4 pointer-coarse:h-auto pointer-coarse:py-0.5">
        {narrow && (
          <Button
            ref={tablesButton}
            variant="outline"
            size="sm"
            className="mr-3"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen(true)}
          >
            <PanelLeft data-icon="inline-start" aria-hidden />
            Tables
          </Button>
        )}
        <h1>
          <img src={wordmarkLight} alt="Blinkql" className="h-5 w-auto dark:hidden" />
          <img src={wordmarkDark} alt="Blinkql" className="hidden h-5 w-auto dark:block" />
        </h1>
        <div className="ml-auto flex gap-2">
          <Commands
            handles={handles}
            onShowChart={(show) => {
              setShowChart(show);
              showQuery();
            }}
            onClearDeviceData={openClearDataDialog}
            onRerun={openRerunDialog}
            disabled={clearDataOpen}
          />
          <SummariseDialog ref={handles.summarise} />
          <CombineDialog ref={handles.combine} />
          <CompareDialog ref={handles.compare} />
          <TemplatesDialog ref={handles.templates} />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        {narrow ? (
          <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
            {/* Named, because Safari doesn't focus a tapped button for the sheet to go back to. */}
            <SheetContent finalFocus={tablesButton}>
              {/* Lines up with the top bar, so Close is where Tables was. */}
              <div className="flex h-11 shrink-0 items-center border-b px-4 pointer-coarse:h-auto pointer-coarse:py-0.5">
                <SheetClose render={<Button variant="outline" size="sm" />}>
                  <X data-icon="inline-start" aria-hidden />
                  Close
                </SheetClose>
                <SheetTitle className="sr-only">Tables and queries</SheetTitle>
              </div>
              {sidebar}
            </SheetContent>
          </Sheet>
        ) : (
          <div className="flex w-64 shrink-0 flex-col border-r bg-chrome">{sidebar}</div>
        )}
        <main
          ref={workspace}
          id="workspace"
          aria-label="Workspace"
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col outline-none"
        >
          <div className="flex shrink-0 items-center border-b bg-chrome px-3 py-1">
            <fieldset aria-label="View" className="flex gap-1">
              <Button
                variant={isNotebook ? "ghost" : "secondary"}
                size="sm"
                aria-pressed={!isNotebook}
                onClick={showQuery}
              >
                Query
              </Button>
              <Button
                variant={isNotebook ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={isNotebook}
                onClick={showNotebook}
              >
                Notebook
              </Button>
            </fieldset>
          </div>
          {isNotebook && (
            <Suspense fallback={<div className="min-h-0 flex-1" />}>
              <NotebookView />
            </Suspense>
          )}
          {/* Stays mounted under the notebook, so the editor keeps its undo history. */}
          <div hidden={isNotebook} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <QueryPanel ref={handles.queryPanel} onRestart={() => void restart()} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-1">
              <fieldset aria-label="Results view" className="flex gap-1">
                <Button
                  variant={showChart ? "ghost" : "secondary"}
                  size="sm"
                  aria-pressed={!showChart}
                  onClick={() => setShowChart(false)}
                >
                  Table
                </Button>
                <Button
                  variant={showChart ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={showChart}
                  onClick={() => setShowChart(true)}
                >
                  Chart
                </Button>
              </fieldset>
              {/* Wraps below the view buttons as a whole when the bar is too narrow for both. */}
              <div className="ml-auto flex min-w-0 items-center gap-3">
                <ExportButtons ref={handles.exportButtons} />
                <ShareDialog ref={handles.share} />
              </div>
            </div>
            {/* The table stays mounted under the chart, so it keeps its scroll and selection. */}
            <div hidden={showChart} className="relative flex min-h-0 flex-1 flex-col">
              <GridBar />
              {/* Reports each render of the results to the benchmark in profiling builds. */}
              <Profiler id="results" onRender={recordCommit}>
                <ResultsTable />
              </Profiler>
              <TourInvite />
            </div>
            {showChart && (
              // Fills the chart's space while it loads, so the bars around it don't move.
              <Suspense fallback={<div className="min-h-0 flex-1 border-t" />}>
                <ChartPanel />
              </Suspense>
            )}
          </div>
        </main>
      </div>
      <TabSaveNotice />
      <WorkbookNotice onRerun={openRerunDialog} />
      <footer className="flex h-7 shrink-0 items-center gap-2 border-t bg-chrome px-4 pointer-coarse:h-auto pointer-coarse:min-h-7 pointer-coarse:flex-wrap pointer-coarse:py-0.5">
        <p
          role="status"
          className={`min-w-0 truncate text-xs ${
            engine.state === "failed" || engine.state === "crashed"
              ? "text-destructive"
              : "text-muted-foreground"
          }`}
        >
          {describeEngine(engine)}
        </p>
        {(engine.state === "failed" || engine.state === "crashed") && (
          <Button variant="outline" size="xs" onClick={() => void restart()}>
            <RotateCcw data-icon="inline-start" aria-hidden />
            Restart engine
          </Button>
        )}
        <div className="ml-auto flex items-center gap-4">
          {/* The service worker downloads the engine too. In a private window, Chromium can fail the
              second of two overlapping downloads of a file that size, so it waits for the first. */}
          {engineSettled && <UpdatePrompt />}
          <OfflineIndicator />
        </div>
      </footer>
      <FileDropOverlay />
      <Tour />
      {rerunDialog &&
        (typeof rerunDialog === "string" ? (
          <p role="alert" className="border-t px-4 py-2 text-xs text-destructive">
            Couldn't open the form that matches a new file. {rerunDialog}
          </p>
        ) : (
          <rerunDialog.RerunDialog open={rerunOpen} onOpenChange={setRerunOpen} />
        ))}
      {clearDataDialog &&
        (typeof clearDataDialog === "string" ? (
          <p role="alert" className="border-t px-4 py-2 text-xs text-destructive">
            Couldn't open the device reset dialog. {clearDataDialog}
          </p>
        ) : (
          <clearDataDialog.ClearDeviceDataDialog
            open={clearDataOpen}
            onOpenChange={setClearDataOpen}
          />
        ))}
    </div>
  );
}
