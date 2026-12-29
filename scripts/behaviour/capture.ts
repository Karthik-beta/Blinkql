/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Runs the queries in a built app, through its own interface, and records what it did. Nothing here
// repeats the app's logic: whether it asks is whether its dialog appeared, and whether it ran a
// query as a read is which request its engine's worker got.
import { readFile } from "node:fs/promises";
import { type Browser, expect, type Page } from "@playwright/test";
import { RecordBatchReader } from "apache-arrow";
import type { Case } from "./cases.ts";
import type { Answer, Answers } from "./compare.ts";

const TIMEOUT = 30_000;
const ENGINE_TIMEOUT = 60_000;

/** A request to the engine's worker, or its response. */
type Message = {
  id?: number;
  to?: number;
  type: string;
  sql?: string;
  data?: number[];
  error?: string;
};

declare global {
  interface Window {
    behaviour: Message[];
  }
}

/** Keeps every message between the page and its workers in `window.behaviour`. */
function listen() {
  // Enough for any schema here, without copying whole results out of the page.
  const SCHEMA_BYTES = 65_536;
  window.behaviour = [];
  window.Worker = class extends Worker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener("message", ({ data: message }) => {
        if (typeof message?.requestId !== "number") return;
        const { requestId: to, type, data } = message;
        window.behaviour.push({
          to,
          type,
          // A result's bytes start with its schema, which is all that's read from them.
          ...(type.startsWith("QUERY_RESULT") &&
            data?.byteLength > 0 && {
              data: Array.from((data as Uint8Array).subarray(0, SCHEMA_BYTES)),
            }),
          ...(type === "ERROR" && { error: String(data?.message) }),
        });
      });
    }
    override postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions) {
      const { messageId: id, type, data } = (message ?? {}) as Record<string, unknown>;
      if (typeof type === "string") {
        const sql = /^(RUN_QUERY|START_PENDING_QUERY)$/.test(type)
          ? String((data as unknown[])[1])
          : undefined;
        window.behaviour.push({ id: id as number, type, sql });
      }
      super.postMessage(message, options as Transferable[]);
    }
  };
}

const messages = (page: Page) => page.evaluate(() => window.behaviour);
const clear = (page: Page) =>
  page.evaluate(() => {
    window.behaviour.length = 0;
  });

/** The request that ran the query: the first after Run that isn't the app's check of it. */
const runRequest = (log: Message[]) =>
  log.find(({ sql }) => sql !== undefined && !sql.startsWith("SELECT json_serialize_sql("));

/** DuckDB's error type and message, out of the JSON it sends, which a streamed query wraps. */
function engineError(text: string): string {
  try {
    const error = JSON.parse(text);
    const { exception_message: message, exception_type: type } = error;
    return String(message).startsWith("{") ? engineError(message) : `${type}: ${message}`;
  } catch {
    return text;
  }
}

/** The text of the file an export button downloads, or why there is none. */
async function exported(page: Page, format: string): Promise<string> {
  await clear(page);
  const downloads: Promise<string>[] = [];
  const keep = (download: { path(): Promise<string> }) =>
    downloads.push(download.path().then((path) => readFile(path, "utf8")));
  page.on("download", keep);
  try {
    await page.getByRole("button", { name: `Export as ${format}` }).click();
    let failure: string | undefined;
    await expect
      .poll(
        async () => {
          failure = (await messages(page)).find(({ error }) => error)?.error;
          return downloads.length > 0 || failure !== undefined;
        },
        { timeout: TIMEOUT },
      )
      .toBe(true);
    return (await downloads[0]) ?? `no file: ${engineError(failure ?? "")}`;
  } finally {
    page.off("download", keep);
  }
}

async function answer(page: Page, { id, tabs }: Case): Promise<Answer> {
  const tablist = page.getByRole("tablist", { name: "Query tabs" });
  const close = tablist.getByTitle("Close tab");
  while ((await close.count()) > 1) await close.first().click();

  const workbook = {
    format: "blinkql-workbook",
    version: 1,
    queries: tabs.map(({ name, sql, params = {} }) => ({ name, sql: sql.split("\n"), params })),
  };
  await page.getByLabel("Open workbook").setInputFiles({
    name: "queries.blinkql",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(workbook)),
  });
  const own = tablist.getByRole("tab", { name: tabs.at(-1)?.name ?? id, exact: true });
  await own.click();
  await expect(own).toHaveAttribute("aria-selected", "true");

  let asks = false;
  const accept = (dialog: { accept(): Promise<void> }) => {
    asks = true;
    void dialog.accept();
  };
  page.on("dialog", accept);
  const run = page.getByRole("button", { name: "Run", exact: true });
  try {
    await clear(page);
    await run.click();
    await expect
      .poll(async () => runRequest(await messages(page)) !== undefined, { timeout: TIMEOUT })
      .toBe(true);
    await expect(run).toBeEnabled({ timeout: TIMEOUT });
  } finally {
    page.off("dialog", accept);
  }

  const log = await messages(page);
  const request = runRequest(log) as Message;
  const after = log.slice(log.indexOf(request));
  const ran = new Set(
    after
      .filter(({ type }) =>
        /^(RUN_QUERY|START_PENDING_QUERY|POLL_PENDING_QUERY|FETCH_QUERY_RESULTS)$/.test(type),
      )
      .map((message) => message.id),
  );
  const responses = after.filter(({ to }) => to !== undefined && ran.has(to));
  const failure = responses.find(({ error }) => error)?.error;
  const bytes = responses.find(({ data }) => data)?.data;
  // A whole result is an Arrow file: the magic bytes, then the same messages as a stream.
  const file = bytes && String.fromCharCode(...bytes.slice(0, 6)) === "ARROW1";
  const schema =
    bytes && RecordBatchReader.from(new Uint8Array(file ? bytes.slice(8) : bytes)).open().schema;

  const grid = page.getByRole("grid", { name: "Results" });
  // The table arrives a moment after the query ends.
  if (!failure) await expect(grid).toBeVisible({ timeout: TIMEOUT });
  const table = failure
    ? { columns: [], rows: [], rowCount: 0 }
    : await grid.evaluate((element) => ({
        columns: [...element.querySelectorAll('[role="columnheader"]')].map(
          (header) => header.getAttribute("aria-label") ?? "",
        ),
        rows: [...element.querySelectorAll('[role="row"]')]
          .map((row) =>
            // NULL cells have no title; an empty string has an empty one.
            [...row.querySelectorAll('[role="gridcell"]')].map((cell) =>
              cell.getAttribute("title"),
            ),
          )
          .filter((cells) => cells.length > 0),
        rowCount: Number(element.getAttribute("aria-rowcount")) - 1,
      }));
  const files = !failure && table.rowCount > 0;

  return {
    kind: request.type === "START_PENDING_QUERY" ? "read" : "write",
    asks,
    sent: request.sql ?? "",
    ...table,
    types: schema?.fields.map(({ type }) => String(type)) ?? [],
    error: failure ? engineError(failure) : null,
    csv: files ? await exported(page, "CSV") : null,
    json: files ? await exported(page, "JSON") : null,
  };
}

/** What the app at `url` does with each case, in order. */
export async function capture(browser: Browser, url: string, cases: readonly Case[]) {
  const answers: Answers = {};
  const context = await browser.newContext({
    acceptDownloads: true,
    locale: "en-US",
    timezoneId: "UTC",
    // Tall, so the results table renders more of its rows.
    viewport: { width: 1600, height: 3000 },
  });
  await context.addInitScript(listen);
  let page: Page | undefined;
  for (const [i, one] of cases.entries()) {
    try {
      if (!page) {
        page = await context.newPage();
        await page.goto(`${url}/app/`);
        await expect(page.getByRole("status")).toHaveText(/^Engine ready/, {
          timeout: ENGINE_TIMEOUT,
        });
        await expect(page.getByRole("textbox", { name: "SQL editor" })).toBeVisible();
      }
    } catch (error) {
      // An app that doesn't start won't start for the next query either, so stop here.
      const failed = `the app didn't start: ${String(error).split("\n")[0]}`;
      for (const rest of cases.slice(i)) answers[rest.id] = { failed };
      break;
    }
    try {
      answers[one.id] = await answer(page, one);
    } catch (error) {
      answers[one.id] = { failed: String(error).split("\n")[0] ?? "" };
      // A fresh page for the next one. Its tables are gone, so those that need them show it.
      await page?.close();
      page = undefined;
    }
  }
  await context.close();
  return answers;
}
