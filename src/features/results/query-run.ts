// The query that's running or last ran, and how it went. Its result goes to the result store
// (result-store.ts) a record batch at a time; this store only says how many rows it had.
// Components read it with useSyncExternalStore.
import { streamQuery } from "@/engine/engine";
import { measureSince, measures } from "@/lib/user-timing";
import {
  canRewrite,
  type GridView,
  getGridView,
  isFiltered,
  setGridView,
  sqlForRun,
  viewSql,
} from "./grid-view";
import {
  appendRows,
  clearResult,
  finishResult,
  getResult,
  startResult,
  subscribeToResult,
} from "./result-store";

export type QueryRun =
  | { state: "idle" }
  | { state: "running"; sql: string; startedAt: number }
  | {
      state: "done";
      sql: string;
      rowCount: number;
      durationMs: number;
    }
  | { state: "cancelled"; sql: string; durationMs: number }
  | {
      state: "failed";
      sql: string;
      error: Error;
      durationMs: number;
      /** Where `sql` started in the editor, to point at the error there. */
      editorOffset: number;
      /** Where the editor's query is in `sql`, when earlier queries it reads come before it. */
      own?: { start: number; end: number };
    };

let run: QueryRun = { state: "idle" };
/** A newly submitted query can leave this result on screen until its own rows arrive. */
let supersededResultId: number | undefined;
/** Cancels the running query in the engine. */
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function setRun(next: QueryRun): void {
  run = next;
  for (const listener of listeners) listener();
}

/** The current run. Returns the same object until it changes. */
export function getQueryRun(): QueryRun {
  return run;
}

/** Calls `listener` whenever the run changes; returns a function that unsubscribes. */
export function subscribeToQueryRun(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

type GridToolTarget = number | GridView | null;

/** The displayed result, or the current view to clear a failed or cancelled grid operation. */
export function getGridToolTarget(): GridToolTarget {
  const result = getResult();
  if (result) return result.id === supersededResultId ? null : result.id;
  const view = getGridView();
  return (run.state === "failed" || run.state === "cancelled") && isFiltered(view) ? view : null;
}

export function subscribeToGridResult(listener: () => void): () => void {
  const stopRun = subscribeToQueryRun(listener);
  const stopResult = subscribeToResult(listener);
  return () => {
    stopRun();
    stopResult();
  };
}

export function canUseGridTools(target: GridToolTarget): boolean {
  return target !== null && getGridToolTarget() === target && canRewrite(getGridView());
}

/**
 * Runs `query` and records the outcome. Its result replaces the one on screen, which stays there
 * until the new result's first rows arrive; the rest follow as the engine produces them. A
 * failure, even after some rows have arrived, clears it. Does nothing for empty SQL. A query
 * still running is cancelled, and none of its rows are shown (P-06). The query the grid has
 * sorted, filtered or searched runs with them (grid-view.ts).
 */
export async function runQuery(
  query: string,
  editorOffset = 0,
  ownRange?: { start: number; end: number },
): Promise<void> {
  if (!query.trim()) return;
  supersededResultId = getResult()?.id;
  const sql = sqlForRun(query);
  // A sorted or filtered grid wraps the query, which moves it.
  await executeQuery(sql, editorOffset, sql === query ? ownRange : undefined);
}

async function executeQuery(
  sql: string,
  editorOffset: number,
  ownRange?: { start: number; end: number },
): Promise<void> {
  controller?.abort();
  const own = new AbortController();
  controller = own;
  const startedAt = performance.now();
  const running: QueryRun = { state: "running", sql, startedAt };
  setRun(running);
  // Another query, a cancel or an engine restart (resetQueryRun) replaces the run; this query's
  // rows then don't belong on screen any more.
  const abandoned = () => run !== running;
  try {
    const { schema, batches } = await streamQuery(sql, own.signal);
    // Read on even when abandoned: the stream holds the engine's connection until it's read.
    if (!abandoned()) startResult(schema, startedAt, sql);
    let rowCount = 0;
    for await (const batch of batches) {
      if (abandoned()) return;
      appendRows(batch);
      rowCount += batch.numRows;
    }
    if (abandoned()) return;
    measureSince(measures.query, startedAt);
    const finishedAt = performance.now();
    finishResult(finishedAt);
    setRun({ state: "done", sql, rowCount, durationMs: finishedAt - startedAt });
  } catch (error) {
    if (abandoned()) return;
    clearResult();
    setRun({
      state: "failed",
      sql,
      error: error instanceof Error ? error : new Error(String(error)),
      durationMs: performance.now() - startedAt,
      editorOffset,
      ...(ownRange && { own: ownRange }),
    });
  }
}

/** Updates the query for the result the user acted on. Grid reruns keep that query's tools active. */
export function runGridView(target: GridToolTarget, update: (current: GridView) => GridView): void {
  if (!canUseGridTools(target)) return;
  const view = update(getGridView());
  setGridView(view);
  void executeQuery(viewSql(view), 0);
}

/** Cancels the running query, if any. It shows no result, not even the rows that had arrived. */
export function cancelQuery(): void {
  if (run.state !== "running") return;
  controller?.abort();
  clearResult();
  setRun({ state: "cancelled", sql: run.sql, durationMs: performance.now() - run.startedAt });
}

/** Back to idle with no result, e.g. after the engine restarts. */
export function resetQueryRun(): void {
  controller?.abort();
  clearResult();
  setRun({ state: "idle" });
}
