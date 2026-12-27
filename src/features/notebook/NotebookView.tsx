import { ArrowDown, ArrowUp, FileDown, Pencil, Play, Plus, Square } from "lucide-react";
import { memo, useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { getCatalog, subscribeToCatalog } from "@/features/catalog/catalog";
import { nameKey } from "@/features/catalog/formats";
import { ChartCanvas } from "@/features/charts/ChartCanvas";
import { type ChartData, loadChart, specFor } from "@/features/charts/chart-data";
import type { ChartSettings } from "@/features/charts/chart-settings";
import { focusEditor } from "@/features/editor/insert";
import { QueryParams } from "@/features/editor/QueryParams";
import {
  addTab,
  getTabs,
  type QueryTab,
  selectTab,
  setNotebook,
  shiftTab,
  subscribeToTabs,
  updateTab,
} from "@/features/editor/tabs";
import { displayFor, isNumeric, resultColumns } from "@/features/results/cells";
import { ErrorPanel } from "@/features/results/ErrorPanel";
import { describeFailure, errorInOwnSql } from "@/features/results/engine-error";
import { formatDuration, formatRows } from "@/features/results/format";
import { useEscape } from "@/lib/use-escape";
import { canExportNotebook, chartOf, exportNotebook } from "./notebook-report";
import {
  type CellResult,
  cancelNotebook,
  getNotebookRun,
  isCurrent,
  runNotebook,
  subscribeToNotebookRun,
} from "./notebook-run";
import { showQuery } from "./view";

/** The rows shown under each query. A notebook has many tables, so each is kept short. */
const SHOWN_ROWS = 100;

const fieldClass =
  "w-full rounded-md border bg-background px-3 py-2 outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";

/** A box for plain text that grows with it. */
function TextBox({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <textarea
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      rows={Math.min(value.split("\n").length, 20)}
      className={`${fieldClass} field-sizing-content resize-y text-sm`}
    />
  );
}

type Done = Extract<CellResult, { state: "done" }>;

const ResultPreview = memo(function ResultPreview({
  result,
  name,
}: {
  result: Done;
  name: string;
}) {
  const columns = resultColumns(result.table).map((column) => ({
    ...column,
    numeric: isNumeric(column.type),
    display: displayFor(column.type),
  }));
  const shown = Math.min(result.table.numRows, SHOWN_ROWS);
  const rows = formatRows(result.rowCount);
  return (
    <>
      <p className="px-3 py-1.5 text-muted-foreground text-xs tabular-nums">
        {shown < result.rowCount ? `First ${shown} of ${rows}` : rows} in{" "}
        {formatDuration(result.durationMs)}
      </p>
      {/* biome-ignore lint/a11y/useSemanticElements: a section with a name would do the same. */}
      <div
        role="region"
        aria-label={`Result of ${name}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus so the keyboard can scroll it.
        tabIndex={0}
        className="max-h-80 overflow-auto border-t outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
      >
        <table className="font-mono text-xs tabular-nums">
          <thead className="sticky top-0 bg-chrome">
            <tr>
              {columns.map(({ name, numeric }, i) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat and columns never reorder.
                  key={i}
                  scope="col"
                  className={`whitespace-pre border-r border-b px-2 py-1 font-medium ${numeric ? "text-right" : "text-left"}`}
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: shown }, (_, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the rows never reorder.
              <tr key={row}>
                {columns.map(({ cell, display, numeric }, i) => {
                  const text = cell(row);
                  return (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                      key={i}
                      className={`max-w-96 truncate whitespace-pre border-r border-b px-2 py-0.5 ${numeric ? "text-right" : ""} ${text === null ? "text-muted-foreground" : ""}`}
                    >
                      {text === null ? "NULL" : display(text)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
});

/** The chart last drawn for the query in the query view, drawn from this result. */
function CellChart({ result, settings }: { result: Done; settings: ChartSettings }) {
  const [chart, setChart] = useState<ChartData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const spec = useMemo(
    () => specFor(settings, resultColumns(result.table)),
    [settings, result.table],
  );
  useEffect(() => {
    setChart(null);
    setProblem(spec ? null : "The result no longer has the chart's columns.");
    if (!spec) return;
    let isLatest = true;
    loadChart(result.sql, spec).then(
      (chart) => isLatest && setChart(chart),
      (cause: unknown) => isLatest && setProblem(describeFailure(cause).title),
    );
    return () => {
      isLatest = false;
    };
  }, [result, spec]);
  if (problem) return <p className="border-b px-3 py-1.5 text-xs">No chart: {problem}</p>;
  // Holds the chart's space while it's computed, so what follows doesn't move.
  return <div className="flex h-72 flex-col border-b">{chart && <ChartCanvas data={chart} />}</div>;
}

function CellOutput({ result, tab }: { result: CellResult | undefined; tab: QueryTab }) {
  if (!result) return <p className="px-3 py-1.5 text-muted-foreground text-xs">Not run yet.</p>;
  if (result.state === "running") {
    return <p className="px-3 py-1.5 text-muted-foreground text-xs">Running…</p>;
  }
  if (result.state === "failed") {
    const { sql, own } = result.query;
    return <ErrorPanel {...errorInOwnSql(result.error, sql, own)} />;
  }
  const isUpToDate = isCurrent(result, tab);
  const chart = chartOf(tab);
  return (
    <>
      {!isUpToDate && (
        <p className="border-b px-3 py-1.5 text-xs">
          Out of date: the query or its data has changed since this result.
        </p>
      )}
      {isUpToDate && chart && <CellChart result={result} settings={chart} />}
      <ResultPreview result={result} name={tab.name} />
    </>
  );
}

function openInQueryView(id: string): void {
  selectTab(id);
  showQuery();
  focusEditor();
}

function Cell({
  tab,
  position,
  count,
  result,
  running,
  isTableName,
  onMoved,
}: {
  tab: QueryTab;
  position: number;
  count: number;
  result: CellResult | undefined;
  running: boolean;
  /** Whether a loaded table has the tab's name, so other queries read that instead. */
  isTableName: boolean;
  onMoved: (message: string) => void;
}) {
  const headingId = useId();
  const { id, name, sql, text = "" } = tab;
  const hasSql = sql.trim() !== "";
  const move = (offset: number, button: HTMLElement) => {
    // Moving its element on the page can take the focus from the button.
    flushSync(() => shiftTab(id, offset));
    button.focus();
    onMoved(`${name} is now ${position + offset} of ${count}.`);
  };
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <TextBox
        label={`Text before ${name}`}
        placeholder="Text (optional)"
        value={text}
        onChange={(text) => updateTab(id, { text })}
      />
      <div className="overflow-hidden rounded-md border">
        <div className="flex flex-wrap items-center gap-1 border-b bg-chrome py-1 pr-1 pl-3">
          <h2 id={headingId} className="mr-auto min-w-0 truncate font-medium text-sm">
            {name}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            focusableWhenDisabled
            disabled={position === 1}
            aria-label={`Move ${name} up`}
            title="Move up"
            onClick={(event) => move(-1, event.currentTarget)}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            focusableWhenDisabled
            disabled={position === count}
            aria-label={`Move ${name} down`}
            title="Move down"
            onClick={(event) => move(1, event.currentTarget)}
          >
            <ArrowDown aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Edit ${name} in the query view`}
            onClick={() => openInQueryView(id)}
          >
            <Pencil data-icon="inline-start" aria-hidden />
            Edit
          </Button>
          {hasSql && (
            <Button
              variant="ghost"
              size="sm"
              focusableWhenDisabled
              disabled={running}
              aria-label={`Run ${name}`}
              onClick={() => void runNotebook([tab])}
            >
              <Play data-icon="inline-start" aria-hidden />
              Run
            </Button>
          )}
        </div>
        {hasSql ? (
          <>
            {isTableName && (
              <p className="border-b px-3 py-1.5 text-xs">
                A loaded table is also called {name}, so queries that name it read the table, not
                this result. Rename the query to read its result.
              </p>
            )}
            <details open className="px-3 py-1.5 text-xs">
              <summary className="cursor-default text-muted-foreground">SQL</summary>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono">{sql.trim()}</pre>
            </details>
            <QueryParams tab={tab} onEnter={() => void runNotebook([tab])} />
            <div className="border-t">
              <CellOutput result={result} tab={tab} />
            </div>
          </>
        ) : (
          <p className="px-3 py-1.5 text-muted-foreground text-xs">
            No query yet. Edit to write one, or keep just the text.
          </p>
        )}
      </div>
    </section>
  );
}

/** Every query tab in order on one page, each with text before it and its result after it. */
export function NotebookView() {
  const { tabs, title = "", intro = "" } = useSyncExternalStore(subscribeToTabs, getTabs);
  const { running, message, results } = useSyncExternalStore(
    subscribeToNotebookRun,
    getNotebookRun,
  );
  const { tables, created } = useSyncExternalStore(subscribeToCatalog, getCatalog);
  const [moved, setMoved] = useState("");
  const [exported, setExported] = useState("");
  const tableKeys = new Set([...tables, ...created].map(({ name }) => nameKey(name)));

  useEscape(running, cancelNotebook);

  return (
    <section aria-label="Notebook" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b bg-chrome px-3 py-1">
        <Button
          focusableWhenDisabled
          disabled={running || !tabs.some(({ sql }) => sql.trim())}
          onClick={() => void runNotebook()}
        >
          <Play data-icon="inline-start" aria-hidden />
          Run all
        </Button>
        {running && (
          <Button variant="outline" aria-keyshortcuts="Escape" onClick={cancelNotebook}>
            <Square data-icon="inline-start" aria-hidden />
            Cancel
          </Button>
        )}
        <p aria-live="polite" className="min-w-0 text-muted-foreground text-xs tabular-nums">
          {message}
        </p>
        <p aria-live="polite" className="sr-only">
          {moved}
        </p>
        <p aria-live="polite" className="ml-auto text-xs">
          {exported}
        </p>
        <Button
          variant="outline"
          focusableWhenDisabled
          disabled={!canExportNotebook()}
          title="Everything above as one HTML file. Run all first."
          onClick={() =>
            void exportNotebook().then(
              (name) => setExported(`Exported ${name}.`),
              (cause: unknown) =>
                setExported(`Not exported. ${cause instanceof Error ? cause.message : cause}`),
            )
          }
        >
          <FileDown data-icon="inline-start" aria-hidden />
          Export report
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl flex-col gap-6 px-3 py-4">
          <div className="flex flex-col gap-2">
            <input
              aria-label="Notebook title"
              placeholder="Title"
              maxLength={200}
              value={title}
              onChange={(event) => setNotebook({ title: event.currentTarget.value })}
              className={`${fieldClass} font-medium text-lg`}
            />
            <TextBox
              label="Introduction"
              placeholder="Introduction (optional)"
              value={intro}
              onChange={(intro) => setNotebook({ intro })}
            />
          </div>
          {tabs.map((tab, i) => (
            <Cell
              key={tab.id}
              tab={tab}
              position={i + 1}
              count={tabs.length}
              result={results.get(tab.id)}
              running={running}
              isTableName={tableKeys.has(nameKey(tab.name))}
              onMoved={setMoved}
            />
          ))}
          <Button variant="outline" className="self-start" onClick={() => addTab()}>
            <Plus data-icon="inline-start" aria-hidden />
            Add a query
          </Button>
        </div>
      </div>
    </section>
  );
}
