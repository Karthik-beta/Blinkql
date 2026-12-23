// Opening and saving workbooks from the workbench, and what to tell the user about it. The format
// itself loads only when a workbook is first saved or opened.
import { importFiles } from "@/features/catalog/catalog";

export const WORKBOOK_EXTENSION = ".blinkql";

let notice: string | null = null;
const listeners = new Set<() => void>();

/** How the last save or open went, or null once dismissed. */
export function getWorkbookNotice(): string | null {
  return notice;
}

/** Calls `listener` whenever the notice changes; returns a function that unsubscribes. */
export function subscribeToWorkbookNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setWorkbookNotice(next: string | null): void {
  notice = next;
  for (const listener of listeners) listener();
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function saveWorkbook(): Promise<void> {
  try {
    const { saveWorkbook } = await import("./workbook-tabs");
    setWorkbookNotice(`Downloaded ${saveWorkbook()}.`);
  } catch (error) {
    setWorkbookNotice(`Couldn't save the workbook. ${reason(error)}`);
  }
}

async function openWorkbook(file: File): Promise<string> {
  try {
    const { openWorkbook } = await import("./workbook-tabs");
    const count = await openWorkbook(file);
    return `Opened ${count === 1 ? "1 query" : `${count} queries`} from ${file.name}. Run them once their data is loaded.`;
  } catch (error) {
    return `Couldn't open ${file.name}. ${reason(error)}`;
  }
}

/** Opens the workbooks among `files` as query tabs and imports the others as tables. */
export async function openFiles(files: readonly File[]): Promise<void> {
  const isWorkbook = (file: File) => file.name.toLowerCase().endsWith(WORKBOOK_EXTENSION);
  const tables = files.filter((file) => !isWorkbook(file));
  if (tables.length > 0) void importFiles(tables);
  const messages: string[] = [];
  for (const file of files.filter(isWorkbook)) messages.push(await openWorkbook(file));
  if (messages.length > 0) setWorkbookNotice(messages.join(" "));
}
