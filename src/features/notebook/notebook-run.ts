// Runs the notebook's queries, top to bottom, and keeps the first rows of each one's result. The
// results stay in memory only, apart from the query view's (features/results/query-run.ts).
import { type RecordBatch, Table } from "apache-arrow";
import { streamQuery } from "@/engine/engine";
import { isSingleRead } from "@/engine/read-only";
import { getCatalog, refreshCreatedTables } from "@/features/catalog/catalog";
import { type CompleteQuery, completeQuery } from "@/features/editor/earlier-queries";
import { getTabs, mentionedTables, type QueryTab } from "@/features/editor/tabs";
import { formatDuration } from "@/features/results/format";
import { getQueryRun, subscribeToQueryRun } from "@/features/results/query-run";
import { REPORT_ROWS } from "@/features/results/report";
import { completeUnlessDeclined } from "@/features/share/shared-sql";

export type CellResult =
  | { state: "running" }
  | {
      state: "done";
      sql: string;
      /** What it read: files or URLs behind loaded tables, and tables and views made in SQL. */
      sources: readonly unknown[];
      /** The result's first rows, as many as a report shows. */
      table: Table;
      rowCount: number;
      durationMs: number;
    }
  | { state: "failed"; query: CompleteQuery; error: Error };

type NotebookRun = {
  running: boolean;
  /** How the latest run is going or went, in words. */
  message: string;
  /** By tab id. */
  results: ReadonlyMap<string, CellResult>;
};

let run: NotebookRun = { running: false, message: "", results: new Map() };
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function set(change: Partial<NotebookRun>): void {
  run = { ...run, ...change };
  for (const listener of listeners) listener();
}

function setResult(id: string, result: CellResult | null): void {
  const results = new Map(run.results);
  if (result) results.set(id, result);
  else results.delete(id);
  set({ results });
}

/** The notebook's latest run. Returns the same object until something changes. */
export function getNotebookRun(): NotebookRun {
  return run;
}

export function subscribeToNotebookRun(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * What `sql` may read: the files or URLs behind loaded tables, and tables and views made in SQL,
 * which the catalog lists as new objects after anything that may have changed one. Every table
 * the SQL mentions counts, as a result wrongly called out of date does less harm than an old one
 * that isn't.
 */
function sourcesOf(sql: string): unknown[] {
  const { tables, created } = getCatalog();
  const made = mentionedTables(created, [{ sql }]);
  // A view can read any table.
  const read = made.some(({ kind }) => kind === "view")
    ? tables
    : mentionedTables(tables, [{ sql }]);
  // SQL can change a SQLite table, after which the created tables are listed afresh.
  const canChange = read.some(({ format }) => format === "sqlite");
  return [...read.map(({ source }) => source), ...made, ...(canChange ? [created] : [])];
}

/** Whether `result` is of the tab's query as it is now, on the files that are loaded now. */
export function isCurrent(result: CellResult | undefined, tab: QueryTab): boolean {
  if (result?.state !== "done") return false;
  const { sql } = completeQuery(tab.sql, tab.params, tab.id);
  return result.sql === sql && hasSameSources(result);
}

function hasSameSources(result: { sql: string; sources: readonly unknown[] }): boolean {
  const sources = sourcesOf(result.sql);
  return (
    sources.length === result.sources.length && sources.every((it, i) => it === result.sources[i])
  );
}

/**
 * Lists the tables a query may have changed, which dates none of the results of `ran`, the tabs
 * that ran along with it.
 */
async function refreshTables(ran: ReadonlySet<string>): Promise<void> {
  const before = [...run.results].filter(
    ([id, result]) => ran.has(id) && result.state === "done" && hasSameSources(result),
  );
  await refreshCreatedTables();
  const results = new Map(run.results);
  for (const [id, result] of before) {
    if (result.state === "done" && results.get(id) === result) {
      results.set(id, { ...result, sources: sourcesOf(result.sql) });
    }
  }
  set({ results });
}

async function runCell(
  id: string,
  query: CompleteQuery,
  signal: AbortSignal,
  ran: Set<string>,
): Promise<boolean> {
  ran.add(id);
  setResult(id, { state: "running" });
  const startedAt = performance.now();
  const sources = sourcesOf(query.sql);
  try {
    const { schema, batches } = await streamQuery(query.sql, signal);
    const kept: RecordBatch[] = [];
    let rowCount = 0;
    for await (const batch of batches) {
      if (rowCount < REPORT_ROWS) kept.push(batch);
      rowCount += batch.numRows;
    }
    signal.throwIfAborted();
    setResult(id, {
      state: "done",
      sql: query.sql,
      sources,
      table: new Table(schema, kept).slice(0, REPORT_ROWS),
      rowCount,
      durationMs: performance.now() - startedAt,
    });
    return true;
  } catch (cause) {
    if (signal.aborted) return false;
    const error = cause instanceof Error ? cause : new Error(String(cause));
    setResult(id, { state: "failed", query, error });
    return false;
  } finally {
    // It may have made, changed or dropped a table, even if it failed.
    if (!isSingleRead(query.sql)) await refreshTables(ran);
  }
}

/**
 * Runs the queries of `tabs`, by default all of them, in order, and stops at the first that fails.
 * A notebook run still going is cancelled.
 */
export async function runNotebook(tabs: readonly QueryTab[] = getTabs().tabs): Promise<void> {
  cancelNotebook();
  const cells = tabs.filter(({ sql }) => sql.trim());
  if (cells.length === 0) return;
  const own = new AbortController();
  controller = own;
  const startedAt = performance.now();
  set({ running: true, message: "Running…" });
  const queries = await completeUnlessDeclined(cells, own.signal);
  if (own.signal.aborted) return;
  if (!queries) {
    set({ running: false, message: "Not run." });
    return;
  }
  const results = new Map(run.results);
  for (const { id } of cells) results.delete(id);
  set({ results });
  const ran = new Set<string>();
  for (const [i, { id, name }] of cells.entries()) {
    const query = queries[i];
    if (!query) return;
    if (cells.length > 1) set({ message: `Running ${name}, ${i + 1} of ${cells.length}…` });
    const succeeded = await runCell(id, query, own.signal, ran);
    if (own.signal.aborted) return;
    if (!succeeded) {
      const rest = cells.length - i - 1;
      const skipped = rest > 0 ? " The queries after it didn't run." : "";
      set({ running: false, message: `${name} failed.${skipped}` });
      return;
    }
  }
  const what = cells.length === 1 ? (cells[0]?.name ?? "") : `${cells.length} queries`;
  set({
    running: false,
    message: `Ran ${what} in ${formatDuration(performance.now() - startedAt)}.`,
  });
}

/** Cancels the notebook's run, if one is going, and keeps the results that are complete. */
export function cancelNotebook(): void {
  if (!run.running) return;
  controller?.abort();
  const results = new Map([...run.results].filter(([, { state }]) => state !== "running"));
  set({ running: false, message: "Cancelled.", results });
}

// The query view's next query would wait for the notebook's, and a restarted engine never answers.
subscribeToQueryRun(() => {
  const { state } = getQueryRun();
  if (state === "running" || state === "idle") cancelNotebook();
});
