// The .blinkql workbook file: queries with their parameter values, chart settings and the text
// that goes with them, and the names and types of the columns they were written for, never rows. It's JSON, with each query's
// SQL as a list of lines so it reads and diffs line by line. A workbook may come from a stranger,
// so parseWorkbook checks everything and drops fields it doesn't know.
import type { ChartSettings } from "@/features/charts/chart-settings";
import { paramNames } from "@/features/editor/params";
import { readChart } from "@/features/share/share-link";

export type WorkbookTable = {
  name: string;
  /** DuckDB's type for each column, by the column's name. */
  columns: Record<string, string>;
};

export type WorkbookQuery = {
  name: string;
  sql: string;
  params: Record<string, string>;
  chart?: ChartSettings;
  /** Plain text to read before the query, or on its own when the SQL is blank. */
  text?: string;
};

export type Workbook = {
  title?: string;
  intro?: string;
  tables: WorkbookTable[];
  queries: WorkbookQuery[];
};

const FORMAT = "blinkql-workbook";
/** Raised only for a change older versions would misread; they ignore fields they don't know. */
const VERSION = 1;
// Opened queries are saved with the query tabs in local storage, which holds about 5 MB in all.
export const MAX_WORKBOOK_BYTES = 256 * 1024;
const MAX_QUERIES = 100;
const MAX_NAME_LENGTH = 200;

// An ENUM's type lists its values, which come from the data. Quoted names are matched too, as they
// can hold text that looks like one. No text matches in two ways, so hostile types take linear time.
const NAMES_AND_ENUMS = /"(?:[^"]|"")*"|ENUM\('(?:[^']|'')*'(?:, '(?:[^']|'')*')*\)/g;

/** `type` with VARCHAR for each ENUM in it, or for all of it if a value could be left over. */
function withoutEnumValues(type: string): string {
  if (/ENUM\(|'/i.test(type.replace(NAMES_AND_ENUMS, ""))) return "VARCHAR";
  return type.replace(NAMES_AND_ENUMS, (match) => (match.startsWith('"') ? match : "VARCHAR"));
}

/** The values of the parameters `sql` uses; a tab also keeps those of parameters since removed. */
function usedParams(sql: string, params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    paramNames(sql).flatMap((name) =>
      Object.hasOwn(params, name) ? [[name, params[name] as string]] : [],
    ),
  );
}

export function serializeWorkbook({ title, intro, tables, queries }: Workbook): string {
  // JSON leaves out what's undefined, so a workbook without text has no fields for it.
  const lines = (text?: string) => (text?.trim() ? text.split("\n") : undefined);
  const file = {
    format: FORMAT,
    version: VERSION,
    title: title?.trim() || undefined,
    intro: lines(intro),
    tables: tables.map(({ name, columns }) => ({
      name,
      columns: Object.fromEntries(
        Object.entries(columns).map(([column, type]) => [column, withoutEnumValues(type)]),
      ),
    })),
    queries: queries.map(({ name, sql, params, chart, text }) => ({
      name,
      text: lines(text),
      sql: sql.split("\n"),
      params: usedParams(sql, params),
      chart,
    })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isStrings = (value: unknown): value is Record<string, string> =>
  isFields(value) && Object.values(value).every(isString);

/** Text kept as a list of lines, with the line breaks the editor uses, or null if it's damaged. */
function readLines(value: unknown): string | null {
  if (!Array.isArray(value) || !value.every(isString)) return null;
  return value.join("\n").replace(/\r\n?/g, "\n");
}

function readName(value: unknown): string | null {
  if (!isString(value)) return null;
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH) || null;
}

function readTable(value: unknown): WorkbookTable | null {
  if (!isFields(value) || !isString(value.name) || !isStrings(value.columns)) return null;
  return { name: value.name, columns: value.columns };
}

function readQuery(value: unknown): WorkbookQuery | null {
  if (!isFields(value)) return null;
  const name = readName(value.name);
  const { params = {}, chart } = value;
  // As the editor breaks lines, so the SQL still matches its chart once it has been there.
  const sql = readLines(value.sql);
  const text = readLines(value.text ?? []);
  if (!name || sql === null || text === null || !isStrings(params)) return null;
  if (!sql.trim() && !text.trim()) return null;
  const query = { name, sql, params: usedParams(sql, params), ...(text.trim() && { text }) };
  if (chart === undefined) return query;
  const settings = readChart(chart);
  return settings && { ...query, chart: settings };
}

function readAll<T>(values: unknown, kind: string, read: (value: unknown) => T | null): T[] {
  if (!Array.isArray(values)) throw new Error(`It has no list of ${kind}.`);
  return values.map((value, i) => {
    const item = read(value);
    if (!item) throw new Error(`Item ${i + 1} in its list of ${kind} is damaged.`);
    return item;
  });
}

/** Throws unless a workbook of `bytes` is small enough to open. */
export function checkWorkbookSize(bytes: number): void {
  if (bytes > MAX_WORKBOOK_BYTES) {
    throw new Error(`A workbook can be at most ${MAX_WORKBOOK_BYTES / 1024} KB.`);
  }
}

/** The workbook in a .blinkql file's `text`. Throws an error that says what's wrong with it. */
export function parseWorkbook(text: string): Workbook {
  checkWorkbookSize(new TextEncoder().encode(text).length);
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    file = null;
  }
  if (!isFields(file) || file.format !== FORMAT || !Number.isInteger(file.version)) {
    throw new Error("It isn't a Blinkql workbook, or it's damaged.");
  }
  if (file.version !== VERSION) {
    throw new Error(
      `It uses version ${file.version} of the workbook format, and this version of Blinkql reads version ${VERSION}.`,
    );
  }
  const queries = readAll(file.queries, "queries", readQuery);
  if (queries.length === 0) throw new Error("It has no queries.");
  if (queries.length > MAX_QUERIES) {
    throw new Error(`A workbook can hold at most ${MAX_QUERIES} queries.`);
  }
  const title = file.title === undefined ? undefined : readName(file.title);
  const intro = readLines(file.intro ?? []);
  if (title === null || intro === null) throw new Error("Its title or introduction is damaged.");
  return {
    ...(title && { title }),
    ...(intro.trim() && { intro }),
    tables: readAll(file.tables ?? [], "tables", readTable),
    queries,
  };
}
