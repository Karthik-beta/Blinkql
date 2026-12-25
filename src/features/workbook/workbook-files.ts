// Opening and saving workbooks from the workbench, and what to tell the user about it. The format
// itself loads only when a workbook is first saved, shared or opened.
import { importFiles } from "@/features/catalog/catalog";
import { pageAddress } from "@/features/share/share-link";

export const WORKBOOK_EXTENSION = ".blinkql";
/** How a workbook link's fragment starts. */
export const WORKBOOK_LINK_PREFIX = "#workbook=";

let notice: string | null = null;
let offersRerun = false;
const listeners = new Set<() => void>();

/** How the last save or open went, or null once dismissed. */
export function getWorkbookNotice(): string | null {
  return notice;
}

/** Whether the notice is about a workbook with tables that aren't loaded. */
export function getOffersRerun(): boolean {
  return offersRerun;
}

/** Calls `listener` whenever the notice changes; returns a function that unsubscribes. */
export function subscribeToWorkbookNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setWorkbookNotice(next: string | null, offerRerun = false): void {
  notice = next;
  offersRerun = offerRerun;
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

type Outcome = { message: string; unmatched: boolean };

/** Runs `open` on the lazily loaded workbook code and says how it went for `source`. */
async function openFrom(
  source: string,
  open: (
    tabs: typeof import("./workbook-tabs"),
  ) => Promise<{ count: number; unmatched: boolean }> | { count: number; unmatched: boolean },
): Promise<Outcome> {
  try {
    const { count, unmatched } = await open(await import("./workbook-tabs"));
    const message =
      count === 1
        ? `Opened 1 query from ${source}. Run it once its data is loaded.`
        : `Opened ${count} queries from ${source}. Run them once their data is loaded.`;
    return { message, unmatched };
  } catch (error) {
    return { message: `Couldn't open ${source}. ${reason(error)}`, unmatched: false };
  }
}

/** Opens the workbook link in the page's address, if there is one, as query tabs. */
export async function openLinkedWorkbook(): Promise<void> {
  const { hash } = location;
  if (!hash.startsWith(WORKBOOK_LINK_PREFIX)) return;
  // As with a share link: a reload mustn't open the queries again.
  history.replaceState(history.state, "", pageAddress());
  const { message, unmatched } = await openFrom("the workbook link", (tabs) =>
    tabs.openWorkbookLink(hash),
  );
  setWorkbookNotice(message, unmatched);
}

/** Opens the workbooks among `files` as query tabs and imports the others as tables. */
export async function openFiles(files: readonly File[]): Promise<void> {
  const isWorkbook = (file: File) => file.name.toLowerCase().endsWith(WORKBOOK_EXTENSION);
  const tables = files.filter((file) => !isWorkbook(file));
  if (tables.length > 0) void importFiles(tables);
  const opened: Outcome[] = [];
  for (const file of files.filter(isWorkbook)) {
    opened.push(await openFrom(file.name, (tabs) => tabs.openWorkbook(file)));
  }
  if (opened.length > 0) {
    setWorkbookNotice(
      opened.map(({ message }) => message).join(" "),
      opened.some(({ unmatched }) => unmatched),
    );
  }
}
