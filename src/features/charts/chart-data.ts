// Computes a chart's points in the engine, ready to draw.
import type { Table } from "apache-arrow";
import { query } from "@/engine/engine";
import type { ResultColumn } from "@/features/results/cells";
import type { ChartSettings } from "./chart-settings";
import {
  type ChartSpec,
  chartLabel,
  chartSql,
  columnKind,
  downsampling,
  LINE_POINTS,
  lineSeriesSql,
} from "./chart-sql";
import { chartSummary } from "./chart-summary";
import { lttb } from "./lttb";

/** A chart's points, as its query returned them (see chartSql). */
export type ChartData = {
  spec: ChartSpec;
  /** The chart's accessible name: what it shows, then a summary of its data. */
  label: string;
  rows: {
    x: (string | number | null)[];
    y: (number | null)[];
    xEnd: (number | null)[];
    cumulative: (number | null)[];
  };
  /** When the spec was chosen (a `performance.now()` time), for the chart-render measure. */
  startedAt: number;
};

/** Read once: switching strategy means reloading the page with another `?downsample=`. */
const DOWNSAMPLING = downsampling(location.search);

/** Whether `spec` is a line chart whose points are fetched one per row and reduced here. */
function downsamplesHere(spec: ChartSpec): boolean {
  return (
    DOWNSAMPLING === "client" &&
    spec.type === "line" &&
    spec.y !== null &&
    spec.aggregate !== "count"
  );
}

/** `spec`'s chart, from the engine's query and, when it downsamples here, LTTB. */
async function chartRows(source: string, spec: ChartSpec): Promise<ChartData["rows"]> {
  if (downsamplesHere(spec)) {
    const table = await query(lineSeriesSql(source, spec));
    const { x, y } = lttb(
      table.getChild("x")?.toArray() ?? [],
      table.getChild("y")?.toArray() ?? [],
      LINE_POINTS,
    );
    return { x, y, xEnd: [], cumulative: [] };
  }
  const table = await query(chartSql(source, spec));
  return {
    x: column(table, "x"),
    y: column(table, "y"),
    xEnd: column(table, "x_end"),
    cumulative: column(table, "cumulative_pct"),
  };
}

function column<T>(table: Table, name: string): T[] {
  return Array.from(table.getChild(name) ?? []) as T[];
}

/** Computes `spec`'s chart of the result of `source`. */
export async function loadChart(source: string, spec: ChartSpec): Promise<ChartData> {
  const startedAt = performance.now();
  const rows = await chartRows(source, spec);
  return { spec, label: `${chartLabel(spec)}, ${chartSummary({ spec, rows })}`, rows, startedAt };
}

/** The chart kept `settings` describe, of a result with `columns`, or null if it lacks one. */
export function specFor(
  { type, x, y, aggregate = "count" }: ChartSettings,
  columns: readonly Pick<ResultColumn, "name" | "type">[],
): ChartSpec | null {
  const find = (name: string | undefined) => {
    const column = columns.find((column) => column.name === name);
    return column ? { name: column.name, kind: columnKind(column.type) } : null;
  };
  const xColumn = find(x);
  const yColumn = find(y);
  if (!xColumn || (y !== undefined && !yColumn)) return null;
  return { type, x: xColumn, y: yColumn, aggregate };
}
