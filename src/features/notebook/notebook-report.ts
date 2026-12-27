import { loadChart, specFor } from "@/features/charts/chart-data";
import type { ChartPicture, ChartSettings } from "@/features/charts/chart-settings";
import { substituteParams } from "@/features/editor/params";
import { getTabs, type QueryTab } from "@/features/editor/tabs";
import { isNumeric, resultColumns } from "@/features/results/cells";
import { downloadBlob, exportFileName } from "@/features/results/export";
import { type NotebookReport, notebookHtml } from "@/features/results/report";
import { getNotebookRun, isCurrent } from "./notebook-run";

/** The chart last drawn for the tab's query as it is now, or null if there's none. */
export function chartOf({ sql, chart }: QueryTab): ChartSettings | null {
  return chart?.sql === sql.trim() ? chart : null;
}

/** Whether every query has a result, of the query and data as they are now. */
export function canExportNotebook(): boolean {
  const { running, results } = getNotebookRun();
  const queries = getTabs().tabs.filter(({ sql }) => sql.trim());
  return (
    !running && queries.length > 0 && queries.every((tab) => isCurrent(results.get(tab.id), tab))
  );
}

async function pictureFor(tab: QueryTab): Promise<ChartPicture | null> {
  const result = getNotebookRun().results.get(tab.id);
  const settings = chartOf(tab);
  if (result?.state !== "done" || !settings) return null;
  const spec = specFor(settings, resultColumns(result.table));
  if (!spec) return null;
  const { chartPicture } = await import("@/features/charts/draw-chart");
  return chartPicture(await loadChart(result.sql, spec));
}

/** Downloads the notebook, with its results, as one HTML file and says what it exported. */
export async function exportNotebook(): Promise<string> {
  const changed = "The notebook changed. Run it again, then export it.";
  if (!canExportNotebook()) throw new Error(changed);
  const createdAt = new Date();
  const { tabs, title, intro = "" } = getTabs();
  const { results } = getNotebookRun();
  const sections: NotebookReport["sections"][number][] = [];
  const undrawn: string[] = [];
  for (const tab of tabs) {
    const { name, text = "" } = tab;
    const result = results.get(tab.id);
    if (!tab.sql.trim() || result?.state !== "done") {
      if (text.trim()) sections.push({ name, text, query: null });
      continue;
    }
    const columns = resultColumns(result.table);
    const query = {
      sql: substituteParams(tab.sql, tab.params).trim(),
      columns: columns.map(({ name, type }) => ({ name, numeric: isNumeric(type) })),
      rows: Array.from({ length: result.table.numRows }, (_, row) =>
        columns.map(({ cell }) => cell(row)),
      ),
      rowCount: result.rowCount,
      // The notebook shows why, so a chart that fails doesn't hold up the rest.
      chart: await pictureFor(tab).catch(() => {
        undrawn.push(name);
        return null;
      }),
    };
    sections.push({ name, text, query });
  }
  // The charts were computed just now, so a table replaced meanwhile would show in them alone.
  if (!canExportNotebook()) throw new Error(changed);
  const html = notebookHtml({
    title: title?.trim() || "Blinkql notebook",
    intro,
    createdAt,
    sections,
  });
  const name = exportFileName("html", createdAt, "notebook");
  downloadBlob(new Blob([html], { type: "text/html" }), name);
  const without = undrawn.length
    ? `, without the charts that couldn't be drawn: ${undrawn.join(", ")}`
    : "";
  return `Exported ${name}${without}.`;
}
