// Saves the query tabs as a workbook file or link, and opens one as new tabs. Loaded the first time
// any of these is used.
import { getCatalog } from "@/features/catalog/catalog";
import { nameKey } from "@/features/catalog/formats";
import {
  addTabs,
  getTabs,
  mentionedTables,
  setNotebook,
  setWorkbookTables,
} from "@/features/editor/tabs";
import { showNotebook } from "@/features/notebook/view";
import { downloadBlob, exportFileName } from "@/features/results/export";
import { fromBase64url, pageAddress, toBase64url } from "@/features/share/share-link";
import { needsMatching } from "./rerun";
import {
  checkWorkbookSize,
  parseWorkbook,
  serializeWorkbook,
  type WorkbookTable,
} from "./workbook";
import { WORKBOOK_LINK_PREFIX } from "./workbook-files";

/** The longest link offered: fragments can be longer, but chat and mail apps may cut them short. */
export const MAX_LINK_LENGTH = 8000;
/** As for a share link: the version of the fragment, not of the workbook inside it. */
const LINK_START = `${WORKBOOK_LINK_PREFIX}1.`;

/** Combines those of `tables` that SQL finds under one name. A column in both has the later type. */
function combined(tables: readonly WorkbookTable[]): WorkbookTable[] {
  const byName = new Map<string, { name: string; columns: Map<string, [string, string]> }>();
  for (const { name, columns } of tables) {
    const table = byName.get(nameKey(name)) ?? { name, columns: new Map() };
    for (const column of Object.entries(columns)) table.columns.set(nameKey(column[0]), column);
    byName.set(nameKey(name), table);
  }
  return [...byName.values()].map(({ name, columns }) => ({
    name,
    columns: Object.fromEntries(columns.values()),
  }));
}

/** The tables the opened workbooks' queries were written for, as those workbooks describe them. */
export function openedTables(): WorkbookTable[] {
  return combined(mentionedTables(getTabs().workbookTables ?? [], getTabs().tabs));
}

/** The tables the tabs' SQL mentions, as they're loaded or as the opened workbooks describe them. */
function savedTables(): WorkbookTable[] {
  const imported = { ...getCatalog(), created: [] };
  // The SQL may still use a column that the loaded table lacks, and a new file is matched by it.
  const kept = openedTables().filter((table) => needsMatching([table], imported));
  const keptNames = new Set(kept.map(({ name }) => nameKey(name)));
  const loaded = imported.tables
    .filter(({ name }) => !keptNames.has(nameKey(name)))
    .map(({ name, columns }) => ({
      name,
      columns: Object.fromEntries(columns.map((column) => [column.name, column.type])),
    }));
  return [...kept, ...mentionedTables(loaded, getTabs().tabs)];
}

/** Every tab that has SQL or text in it, as a workbook file. Throws if it couldn't be opened. */
function workbookText(): string {
  const { tabs, title, intro } = getTabs();
  const queries = tabs
    .filter(({ sql, text }) => sql.trim() || text?.trim())
    .map(({ name, sql, params, chart, text }) => {
      if (chart?.sql !== sql.trim()) return { name, sql, params, text };
      const { sql: _drawnFrom, ...settings } = chart;
      return { name, sql, params, text, chart: settings };
    });
  const text = serializeWorkbook({ title, intro, tables: savedTables(), queries });
  // A workbook that couldn't be opened again would lose the user's work.
  parseWorkbook(text);
  return text;
}

/** Downloads the tabs as a workbook, and returns the file's name. */
export function saveWorkbook(): string {
  const text = workbookText();
  const name = exportFileName("blinkql", new Date(), "workbook");
  downloadBlob(new Blob([text], { type: "application/json" }), name);
  return name;
}

/** A link that holds the tabs as a workbook, or null if it would be too long. */
export function workbookLink(): string | null {
  const compact = JSON.stringify(JSON.parse(workbookText()));
  const link = pageAddress() + LINK_START + toBase64url(compact);
  return link.length <= MAX_LINK_LENGTH ? link : null;
}

type Opened = { count: number; unmatched: boolean };

/**
 * Opens each of the workbook's queries in a new tab, without running it. Returns how many there
 * are, and whether a table they were written for isn't loaded.
 */
export async function openWorkbook(file: File): Promise<Opened> {
  checkWorkbookSize(file.size);
  return openText(await file.text());
}

/** The same for the workbook in a link's fragment (`location.hash`). */
export function openWorkbookLink(hash: string): Opened {
  const encoded = hash.slice(LINK_START.length);
  // Before decoding, as a file's size is checked before it's read.
  checkWorkbookSize(Math.floor((encoded.length * 3) / 4));
  let text: string;
  try {
    if (!hash.startsWith(LINK_START)) throw new Error("Another version");
    text = fromBase64url(encoded);
  } catch {
    throw new Error("The link is damaged, or it was cut short.");
  }
  return openText(text);
}

function openText(text: string): Opened {
  const { title, intro, tables, queries } = parseWorkbook(text);
  const open = getTabs();
  const isUntitled = !open.title && !open.intro;
  // The open notebook keeps its title and introduction, so the workbook's go with its first query.
  const moved = isUntitled ? [] : [title, intro];
  addTabs(
    queries.map(({ chart, ...query }, i) => ({
      ...query,
      ...(i === 0 && { text: [...moved, query.text].filter(Boolean).join("\n\n") }),
      ...(query.sql.trim() && { shared: query.sql }),
      ...(chart && { chart: { sql: query.sql.trim(), ...chart }, opensInChart: true }),
    })),
  );
  if (isUntitled) setNotebook({ title, intro });
  if (title || intro || queries.some((query) => query.text)) showNotebook();
  const mentioned = mentionedTables(tables, getTabs().tabs);
  setWorkbookTables(combined([...openedTables(), ...mentioned]));
  return { count: queries.length, unmatched: needsMatching(mentioned, getCatalog()) };
}
