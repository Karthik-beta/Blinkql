// Saves the query tabs as a workbook file, and opens one as new tabs. Loaded the first time either
// is used (workbook-files.ts).
import { getCatalog } from "@/features/catalog/catalog";
import { addTabs, getTabs, setWorkbookTables } from "@/features/editor/tabs";
import { downloadBlob, exportFileName } from "@/features/results/export";
import { needsMatching } from "./rerun";
import {
  checkWorkbookSize,
  parseWorkbook,
  serializeWorkbook,
  type WorkbookTable,
} from "./workbook";

/** Those of `tables` whose names appear in the tabs' SQL. Of two with one name, the later. */
function mentioned(tables: readonly WorkbookTable[]): WorkbookTable[] {
  const sql = getTabs()
    .tabs.map((tab) => tab.sql.toLowerCase())
    .join("\n");
  const words = new Set(sql.match(/\w+/g));
  const byName = new Map(tables.map((table) => [table.name, table]));
  return [...byName.values()].filter(({ name }) =>
    /\W/.test(name) ? sql.includes(name.toLowerCase()) : words.has(name.toLowerCase()),
  );
}

/** The tables the opened workbooks' queries were written for, as those workbooks describe them. */
export function openedTables(): WorkbookTable[] {
  return mentioned(getTabs().workbookTables ?? []);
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
    tables: mentioned([
      ...openedTables(),
      ...getCatalog().tables.map(({ name, columns }) => ({
        name,
        columns: Object.fromEntries(columns.map((column) => [column.name, column.type])),
      })),
    ]),
    queries,
  });
  // A file that couldn't be opened again would lose the user's work.
  parseWorkbook(text);
  const name = exportFileName("blinkql", new Date(), "workbook");
  downloadBlob(new Blob([text], { type: "application/json" }), name);
  return name;
}

/**
 * Opens each of the workbook's queries in a new tab, without running it. Returns how many there
 * are, and whether a table they were written for isn't loaded.
 */
export async function openWorkbook(file: File): Promise<{ count: number; unmatched: boolean }> {
  checkWorkbookSize(file.size);
  const { tables, queries } = parseWorkbook(await file.text());
  addTabs(
    queries.map(({ chart, ...query }) => ({
      ...query,
      shared: query.sql,
      ...(chart && { chart: { sql: query.sql.trim(), ...chart }, opensInChart: true }),
    })),
  );
  setWorkbookTables(mentioned([...(getTabs().workbookTables ?? []), ...tables]));
  return { count: queries.length, unmatched: needsMatching(mentioned(tables), getCatalog()) };
}
