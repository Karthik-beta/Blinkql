import { Play, Square } from "lucide-react";
import {
  lazy,
  type Ref,
  Suspense,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { setChartPreset } from "@/features/charts/chart-preset";
import { ErrorPanel } from "@/features/results/ErrorPanel";
import { errorSpan, parseEngineError } from "@/features/results/engine-error";
import { formatDuration, formatRows } from "@/features/results/format";
import {
  cancelQuery,
  getQueryRun,
  type QueryRun,
  runQuery,
  subscribeToQueryRun,
} from "@/features/results/query-run";
import { runUnlessDeclined } from "@/features/share/shared-sql";
import { paramNames } from "./params";
import { QueryTabs, type QueryTabsHandle } from "./QueryTabs";
import type { SqlEditorHandle, SqlRange } from "./SqlEditor";
import { reopenTabShortcut, runShortcut } from "./shortcut";
import { activeTab, canReopenTab, getTabs, setTabParam, subscribeToTabs } from "./tabs";

// CodeMirror is almost half of the workbench's script, so it loads after the first paint instead of
// holding it up. Until it arrives, the editor's space stays empty and nothing around it moves.
const SqlEditor = lazy(() =>
  import("./SqlEditor").then(({ SqlEditor }) => ({ default: SqlEditor })),
);

/** Milliseconds since `startedAt`, updated ten times a second while `active`. */
function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(performance.now());
    const timer = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, now - startedAt);
}

function Summary({ run }: { run: QueryRun }) {
  switch (run.state) {
    case "idle":
      return <span>Press {runShortcut.label} to run the query.</span>;
    case "running":
      return <span>Running…</span>;
    case "done":
      return (
        <span>
          {formatRows(run.rowCount)} in {formatDuration(run.durationMs)}
        </span>
      );
    case "cancelled":
      return <span>Cancelled after {formatDuration(run.durationMs)}</span>;
    case "failed":
      return <span>Failed after {formatDuration(run.durationMs)}</span>;
  }
}

export type QueryPanelHandle = {
  /** Runs what Run would: the selection, or the whole editor. */
  run(): void;
  /** Formats the selection, or all the SQL. */
  format(): void;
  /** Asks for a new name for the active tab. */
  renameTab(): void;
};

type Props = {
  ref?: Ref<QueryPanelHandle>;
  /** Restarts the engine, offered when it crashed. */
  onRestart?: () => void;
};

/**
 * The query tabs and the SQL editor with its toolbar (Run), then the active tab's parameters and
 * the results bar. The results are always the latest run's, whichever tab it ran from.
 */
export function QueryPanel({ ref, onRestart }: Props) {
  const run = useSyncExternalStore(subscribeToQueryRun, getQueryRun);
  const { tabs: openTabs } = useSyncExternalStore(subscribeToTabs, getTabs);
  const tab = activeTab();
  const params = useMemo(() => paramNames(tab.sql), [tab.sql]);
  const editor = useRef<SqlEditorHandle>(null);
  const tabs = useRef<QueryTabsHandle>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const [closedTabId, setClosedTabId] = useState<string>();
  const showUndo =
    closedTabId !== undefined && canReopenTab() && !openTabs.some(({ id }) => id === closedTabId);
  const panelId = useId();
  // A format failure is news only until the next run or another tab.
  const [formatFailed, setFormatFailed] = useState<{ run: QueryRun; tabId: string } | null>(null);
  const notice =
    formatFailed?.run === run && formatFailed.tabId === tab.id
      ? "Couldn't format the SQL. Check it for a mistake, such as a missing bracket."
      : null;
  const running = run.state === "running";
  const elapsed = useElapsed(running ? run.startedAt : null);

  const failure = useMemo(() => {
    if (run.state !== "failed") return null;
    const whole = parseEngineError(run.error, run.sql);
    const { start, end } = run.own ?? { start: 0, end: run.sql.length };
    // An error in an earlier query the run read isn't in the editor, so it's shown in the whole SQL.
    const isOwn = whole.position !== undefined && whole.position >= start && whole.position <= end;
    if (!isOwn) return { error: whole, sql: run.sql, range: null };
    const sql = run.sql.slice(start, end);
    const position = (whole.position ?? 0) - start;
    const range: SqlRange = { sql, from: run.editorOffset, ...errorSpan(sql, position) };
    return { error: { ...whole, position }, sql, range };
  }, [run]);

  // Underline the error in the editor; whether "Go to error" can work depends on it.
  const [marked, setMarked] = useState(false);
  useEffect(() => {
    const range = failure?.range;
    setMarked(range ? (editor.current?.markError(range) ?? false) : false);
    if (!range) editor.current?.clearError();
  }, [failure]);

  // Escape cancels from anywhere on the page, unless something else (e.g. autocomplete) used it.
  useEffect(() => {
    if (!running) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) cancelQuery();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [running]);

  useEffect(() => {
    let previous = getTabs().tabs;
    // The store also reports closes made from the command palette.
    return subscribeToTabs(() => {
      const current = getTabs().tabs;
      if (current.length + 1 === previous.length && canReopenTab()) {
        setClosedTabId(previous.find(({ id }) => !current.some((tab) => tab.id === id))?.id);
      }
      previous = current;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // The Tables sheet stays mounted when closed.
      if (
        event.key !== "PageUp" ||
        !event.shiftKey ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        document.querySelector(
          'dialog[open], [role="dialog"][data-open], [role="alertdialog"][data-open]',
        )
      )
        return;
      if (tabs.current?.reopen(document.activeElement === undoButton.current))
        event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const runSql = ({ sql, from }: { sql: string; from: number }) => {
    const { params, chart, opensInChart } = activeTab();
    runUnlessDeclined(sql, params, (complete) => {
      if (opensInChart && chart?.sql === sql) setChartPreset({ ...chart, sql: complete.sql });
      void runQuery(complete.sql, from, complete.own);
    });
  };
  const runEditor = () => editor.current && runSql(editor.current.sqlToRun());
  const onFormat = (formatted: boolean) =>
    setFormatFailed(formatted ? null : { run: getQueryRun(), tabId: activeTab().id });
  useImperativeHandle(ref, () => ({
    run: runEditor,
    format: () => editor.current?.format(),
    renameTab: () => tabs.current?.rename(),
  }));

  return (
    <section aria-label="Query" className="flex min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-chrome pr-2 pointer-coarse:h-auto pointer-coarse:py-0.5">
        <QueryTabs ref={tabs} panelId={panelId} />
        {running && (
          <Button variant="outline" aria-keyshortcuts="Escape" onClick={cancelQuery}>
            <Square data-icon="inline-start" aria-hidden />
            Cancel
            <kbd aria-hidden className="ml-1 rounded-sm border px-1 font-sans font-normal">
              Esc
            </kbd>
          </Button>
        )}
        <Button
          // Stays focusable while running, so keyboard focus isn't lost mid-query.
          focusableWhenDisabled
          disabled={running}
          aria-keyshortcuts={runShortcut.aria}
          onClick={runEditor}
        >
          <Play data-icon="inline-start" aria-hidden />
          {running ? (
            <>
              Running <span className="tabular-nums">{formatDuration(elapsed)}</span>
            </>
          ) : (
            <>
              Run
              <kbd
                aria-hidden
                className="ml-1 rounded-sm border border-primary-foreground/40 px-1 font-sans font-normal max-sm:hidden"
              >
                {runShortcut.keys}
              </kbd>
            </>
          )}
        </Button>
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`query-tab-${tab.id}`}
        className="flex h-[clamp(8rem,22vh,18rem)] min-h-0 flex-col"
      >
        <Suspense fallback={<div className="min-h-0 flex-1" />}>
          <SqlEditor ref={editor} onRun={runSql} onFormat={onFormat} />
        </Suspense>
      </div>

      {params.length > 0 && (
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-chrome px-3 py-1.5 text-xs">
          <legend className="sr-only">Query parameters</legend>
          {params.map((name) => (
            <label key={name} className="flex items-center gap-1.5">
              <span className="font-mono">${name}</span>
              <input
                value={tab.params[name] ?? ""}
                onChange={(event) => setTabParam(tab.id, name, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") runEditor();
                }}
                className="h-6 w-36 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              />
            </label>
          ))}
        </fieldset>
      )}

      <div className="flex h-10 shrink-0 items-center gap-2 border-t bg-chrome px-3 text-xs">
        <p aria-live="polite" className="text-muted-foreground tabular-nums">
          <Summary run={run} />
        </p>
        <p aria-live="polite" aria-atomic="true" className="ml-auto flex items-center gap-2">
          {notice && <span className="text-destructive">{notice}</span>}
          {showUndo && (
            <span key={closedTabId} className="text-muted-foreground">
              Tab closed.<span className="sr-only"> Undo available.</span>
            </span>
          )}
        </p>
        {showUndo && (
          <Button
            ref={undoButton}
            variant="outline"
            size="xs"
            aria-label="Undo close query tab"
            aria-keyshortcuts={reopenTabShortcut.aria}
            onClick={() => tabs.current?.reopen(true)}
          >
            Undo
          </Button>
        )}
      </div>

      {run.state === "failed" && failure && (
        <ErrorPanel
          error={failure.error}
          sql={failure.sql}
          onGoTo={
            marked && failure.range
              ? () => failure.range && editor.current?.goTo(failure.range)
              : undefined
          }
          onRestart={onRestart}
        />
      )}
    </section>
  );
}
