// Saves the query tabs as a workbook file, and opens one as new tabs. Loaded the first time either
// is used (workbook-files.ts).
import { getCatalog } from "@/features/catalog/catalog";
import { addTabs, getTabs } from "@/features/editor/tabs";
import { downloadBlob, exportFileName } from "@/features/results/export";
import {
  checkWorkbookSize,
  parseWorkbook,
  serializeWorkbook,
  type WorkbookTable,
} from "./workbook";

// Tables of the workbooks opened, so saving one again before its files are imported keeps them.
// shortcut: a reload forgets them, keep them with the tabs once re-running on a new file needs it.
const opened = new Map<string, WorkbookTable>();

/** The tables whose names appear in `sql`, from the catalog or else a workbook opened before. */
function tablesIn(sql: string): WorkbookTable[] {
  const words = new Set(sql.toLowerCase().match(/\w+/g));
  const known = new Map(opened);
  for (const { name, columns } of getCatalog().tables) {
    known.set(name, {
      name,
      columns: Object.fromEntries(columns.map((column) => [column.name, column.type])),
    });
  }
  return [...known.values()].filter(({ name }) => words.has(name.toLowerCase()));
}

/** Downloads every tab that has SQL in it as a workbook, and returns the file's name. */
export function saveWorkbook(): string {
  const queries = getTabs()
    .tabs.filter(({ sql }) => sql.trim())
    .map(({ name, sql, params, chart }) => {
      if (chart?.sql !== sql.trim()) return { name, sql, params };
      const { sql: _drawnFrom, ...settings } = chart;
      return { name, sql, params, chart: settings };
    });
  const text = serializeWorkbook({
    tables: tablesIn(queries.map(({ sql }) => sql).join("\n")),
    queries,
  });
  // A file that couldn't be opened again would lose the user's work.
  parseWorkbook(text);
  const name = exportFileName("blinkql", new Date(), "workbook");
  downloadBlob(new Blob([text], { type: "application/json" }), name);
  return name;
}

/** Opens each of the workbook's queries in a new tab, without running it, and counts them. */
export async function openWorkbook(file: File): Promise<number> {
  checkWorkbookSize(file.size);
  const { tables, queries } = parseWorkbook(await file.text());
  for (const table of tables) opened.set(table.name, table);
  addTabs(
    queries.map(({ chart, ...query }) => ({
      ...query,
      shared: query.sql,
      ...(chart && { chart: { sql: query.sql.trim(), ...chart }, opensInChart: true }),
    })),
  );
  return queries.length;
}
