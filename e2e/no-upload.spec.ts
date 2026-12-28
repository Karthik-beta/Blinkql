// The promise on the front page: your files never leave your computer. This records what the
// workbench sends while it's used and fails on anything but a GET for one of the build's own files,
// or for the one address the test asks it to read. A marker in the data, a column, the file names
// and the SQL must appear nowhere in what's sent.
//
// What it records:
// - HTTP requests from the page and its workers, in all three browsers, including fetch, XHR,
//   EventSource, form posts and navigations.
// - Requests the service worker makes itself, in Chromium only. Playwright can't see them in
//   Firefox or WebKit, so those two runs say nothing about the service worker.
// - Attempts to use WebSocket, WebRTC, EventSource or sendBeacon, and anything the Content Security
//   Policy blocks, in the page and its workers. The service worker isn't watched for these.
//
// What it can't see: the browser's own traffic (DNS lookups, preconnects, its update check of the
// service worker), anything a worker does in the instant before the watch is installed in it, and
// the live site, which is a separate deployment of this build.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import type { BrowserContext, Page, Request } from "@playwright/test";
import initSqlJs from "sql.js";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;
// Letters and digits only, so it reads the same in a URL, a header and a body.
const MARKER = "kqmarker7f3a";
const CHANNEL = "blinkql-channel:";

type Received = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

/** A server on another port, so another origin, that keeps everything sent to it. */
async function listen(file = "") {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const { method = "", url = "", headers } = request;
      received.push({ method, path: url, headers, body });
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Access-Control-Allow-Headers", "Range");
      response.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length");
      response.setHeader("Accept-Ranges", "bytes");
      const range = /^bytes=(\d+)-(\d*)$/.exec(headers.range ?? "");
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(Number(range[2]), file.length - 1) : file.length - 1;
      if (range) response.setHeader("Content-Range", `bytes ${start}-${end}/${file.length}`);
      const part = file.slice(start, end + 1);
      response.setHeader("Content-Length", part.length);
      response.writeHead(range ? 206 : 200);
      response.end(method === "HEAD" ? undefined : part);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Runs in the page and in each worker: reports the ways out that the workbench never uses. */
function watchChannels(prefix: string) {
  const scope = self as unknown as Record<string, unknown>;
  // biome-ignore lint/suspicious/noConsole: a worker has no other way to tell the test.
  const report = (what: string) => console.debug(`${prefix}${what}`);
  for (const name of ["WebSocket", "EventSource", "RTCPeerConnection"]) {
    const real = scope[name];
    if (typeof real !== "function") continue;
    scope[name] = new Proxy(real, {
      construct(target, args, newTarget) {
        report(name);
        return Reflect.construct(target, args, newTarget);
      },
    });
  }
  const beacon = self.navigator.sendBeacon?.bind(self.navigator);
  if (beacon) {
    self.navigator.sendBeacon = (url, data) => {
      report("sendBeacon");
      return beacon(url, data);
    };
  }
  self.addEventListener("securitypolicyviolation", (event) => {
    const { blockedURI, effectiveDirective } = event as SecurityPolicyViolationEvent;
    // An inline style that's refused was never going to send anything.
    if (blockedURI !== "inline") report(`blocked ${effectiveDirective} ${blockedURI}`);
  });
}

/** Records every request and channel of `context`. Call it before the first navigation. */
async function record(context: BrowserContext, page: Page) {
  const requests: Request[] = [];
  const channels: string[] = [];
  context.on("request", (request) => {
    // blob: and data: addresses are read from memory.
    if (/^(https?|wss?):/.test(request.url())) requests.push(request);
  });
  context.on("console", (message) => {
    const text = message.text();
    if (text.startsWith(CHANNEL)) channels.push(text.slice(CHANNEL.length));
  });
  await context.addInitScript(watchChannels, CHANNEL);
  // Init scripts don't reach workers. A worker that has already gone needs no watching.
  page.on("worker", (worker) => void worker.evaluate(watchChannels, CHANNEL).catch(() => {}));
  return { requests, channels };
}

/** What's wrong with each request that the user didn't ask for, or that carries the marker. */
async function problems(requests: Request[], asked = "") {
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const files = new Set(
    (await readdir(dist, { recursive: true })).map((file) => `/${file.replaceAll("\\", "/")}`),
  );
  return requests.flatMap((request) => {
    const url = new URL(request.url());
    // The browser keeps the part after # to itself: share links carry their query there.
    url.hash = "";
    const body = request.postDataBuffer();
    const sent = [url.href, ...Object.entries(request.headers()).flat(), body?.toString() ?? ""];
    const found: string[] = [];
    if (sent.join("\n").toLowerCase().includes(MARKER)) found.push("carries the marker");
    if (body) found.push("has a body");
    if (url.origin === "http://localhost:4173") {
      const path = url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname;
      if (request.method() !== "GET") found.push("isn't a GET");
      if (!files.has(path)) found.push("isn't a file of the build");
      // The service worker's precache adds a revision to names that carry no hash.
      if (!/^(\?__WB_REVISION__=[0-9a-f]+)?$/.test(url.search)) found.push("has a query string");
    } else if (url.href !== asked || !["GET", "HEAD"].includes(request.method())) {
      found.push("wasn't asked for");
    }
    return found.length > 0 ? [`${request.method()} ${url.href}: ${found.join(", ")}`] : [];
  });
}

async function engineReady(page: Page) {
  await expect(page.getByRole("status").filter({ hasText: /^Engine ready/ })).toBeVisible({
    timeout: ENGINE_TIMEOUT,
  });
}

/** Opens the workbench and waits for its service worker to have fetched what it keeps. */
async function openWorkbench(page: Page) {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await engineReady(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

/** One small file of each format, with the marker in its name and in what it holds. */
async function markedFiles() {
  const row = { [`${MARKER}_col`]: MARKER, minutes: 42 };
  const dir = await mkdtemp(join(tmpdir(), "blinkql-e2e-"));
  const path = (name: string) => join(dir, name).replaceAll("\\", "/");
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  const table = `SELECT '${MARKER}' AS ${MARKER}_col, 42 AS minutes`;
  await connection.run(`COPY (${table}) TO '${path("t.parquet")}' (FORMAT parquet)`);
  await connection.run(`ATTACH '${path("t.duckdb")}' AS marked`);
  await connection.run(`CREATE TABLE marked.${MARKER}_duck AS ${table}`);
  await connection.run("DETACH marked");
  connection.closeSync();
  instance.closeSync();
  const parquet = await readFile(path("t.parquet"));
  const duckdb = await readFile(path("t.duckdb"));
  await rm(dir, { recursive: true });

  const SQL = await initSqlJs();
  const database = new SQL.Database();
  database.run(`CREATE TABLE ${MARKER}_lite (${MARKER}_col TEXT, minutes INTEGER)`);
  database.run(`INSERT INTO ${MARKER}_lite VALUES ('${MARKER}', 42)`);
  const sqlite = Buffer.from(database.export());
  database.close();

  const file = (extension: string, buffer: Buffer) => ({
    name: `${MARKER}_${extension}.${extension}`,
    mimeType: "application/octet-stream",
    buffer,
  });
  return [
    file("csv", Buffer.from(`${MARKER}_col,minutes\n${MARKER},42\n`)),
    file("json", Buffer.from(JSON.stringify([row]))),
    file("parquet", parquet),
    // Its contents are the shared test workbook; only the name carries the marker.
    file("xlsx", await readFile(fileURLToPath(new URL("data/machines.xlsx", import.meta.url)))),
    file("sqlite", sqlite),
    file("duckdb", duckdb),
  ];
}

/** Runs `sql` and waits for `column`, which tells its result from the one before. */
async function run(page: Page, sql: string, column: string) {
  const editor = page.getByRole("textbox", { name: "SQL editor" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(sql);
  await expect(editor).toHaveText(sql);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const results = page.getByRole("grid", { name: "Results" });
  await expect(results).toContainText(column);
  await expect(results).toContainText(MARKER);
}

async function command(page: Page, label: string) {
  await page.getByRole("button", { name: "Commands" }).click();
  await page.getByRole("combobox", { name: "Search commands" }).fill(label);
  await page.keyboard.press("Enter");
}

async function download(page: Page, start: () => Promise<void>) {
  const started = page.waitForEvent("download");
  await start();
  return readFile(await (await started).path());
}

test("sends nothing the user didn't ask for, through files, queries, exports and links", async ({
  page,
  context,
  browserName,
}) => {
  // It starts the engine three times.
  test.setTimeout(180_000);
  const remote = await listen("minutes,rate\n42,2\n");
  const address = `${remote.url}/public_rates.csv`;
  const { requests, channels } = await record(context, page);
  try {
    await openWorkbench(page);
    const files = await markedFiles();
    await page.getByLabel("Import files").setInputFiles(files);
    const tables = page.getByRole("tree", { name: "Tables" });
    for (const { name } of files)
      await expect(tables).toContainText(name, { timeout: ENGINE_TIMEOUT });

    const sql = `SELECT ${MARKER}_col, sum(minutes) AS total, '${MARKER}' AS note FROM ${MARKER}_csv GROUP BY 1`;
    await run(page, sql, "note");
    await page.getByRole("button", { name: "Chart", exact: true }).click();
    await page.getByLabel("Chart type").selectOption("bar");
    await page.getByLabel("X", { exact: true }).selectOption(`${MARKER}_col`);
    await expect(page.getByRole("img", { name: /^Bar chart/ })).toBeVisible();
    for (const format of ["CSV", "Parquet", "Excel", "HTML report"]) {
      await download(page, () => page.getByRole("button", { name: `Export as ${format}` }).click());
    }

    await command(page, "show table");

    // A file the user asks for by address is read while local data is loaded beside it.
    await page.getByRole("button", { name: "Add from URL" }).click();
    const fromUrl = page.getByRole("dialog", { name: "Add a file from a URL" });
    await fromUrl.getByRole("textbox", { name: "URL" }).fill(address);
    await page.keyboard.press("Enter");
    await expect(tables).toContainText("public_rates");
    await run(
      page,
      `SELECT c.${MARKER}_col, c.minutes * r.rate AS rated FROM ${MARKER}_csv AS c JOIN public_rates AS r USING (minutes)`,
      "rated",
    );

    const workbook = await download(page, () => command(page, "save workbook"));
    await page.getByLabel("Open workbook").setInputFiles({
      name: `${MARKER}.blinkql`,
      mimeType: "application/json",
      buffer: workbook,
    });
    await expect(page.getByText(`from ${MARKER}.blinkql`)).toBeVisible();

    await run(page, sql, "note");
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const share = page.getByRole("dialog", { name: "Share query" });
    const link = await share.getByLabel("Link").inputValue();
    await page.goto("about:blank");
    await page.goto(link, { waitUntil: "domcontentloaded" });
    await engineReady(page);
    await expect(page.getByRole("textbox", { name: "SQL editor" })).toHaveText(sql);

    await page.reload();
    await engineReady(page);
    // Playwright's WebKit can't open the file system that keeps imports between visits.
    if (browserName === "webkit") {
      await page.getByLabel("Import files").setInputFiles(files.slice(0, 1));
    }
    await expect(tables).toContainText(`${MARKER}_csv`);
    await run(page, sql, "note");

    const urls = requests.map((request) => request.url());
    // The record holds what the engine's worker fetched, so it isn't watching the page alone.
    expect(urls).toContainEqual(expect.stringContaining("/duckdb-extensions/"));
    expect(urls).toContain(address);
    if (browserName === "chromium") {
      expect(requests.filter((request) => request.serviceWorker())).not.toEqual([]);
    }
    expect(await problems(requests, address)).toEqual([]);
    expect(channels).toEqual([]);
    expect(await context.cookies()).toEqual([]);
    // What the other server got, as it got it.
    expect(remote.received).not.toEqual([]);
    for (const { method, body } of remote.received) {
      expect(["GET", "HEAD", "OPTIONS"]).toContain(method);
      expect(body).toBe("");
    }
    expect(JSON.stringify(remote.received)).not.toContain(MARKER);
  } finally {
    await remote.close();
  }
});

test("catches a leak planted in the page or a worker", async ({ page, context, browserName }) => {
  test.setTimeout(120_000);
  const sink = await listen();
  const { requests, channels } = await record(context, page);
  try {
    await openWorkbench(page);
    // Again, so the service worker controls the page, as on every later visit.
    await page.reload();
    await engineReady(page);
    const engine = page.workers().find((worker) => worker.url().includes("duckdb-browser"));
    if (!engine) throw new Error("The engine's worker isn't running");
    const leak = { url: sink.url, marker: MARKER };

    await page.evaluate(async ({ url, marker }) => {
      await fetch(`${url}/page?d=${marker}`);
      await fetch(`/favicon.svg?d=${marker}`);
      navigator.sendBeacon(`${url}/beacon`, marker);
      try {
        new WebSocket(url.replace("http", "ws")).close();
      } catch {} // Firefox and WebKit don't let the page's policy for http cover ws.
    }, leak);
    await engine.evaluate(async ({ url, marker }) => {
      await fetch(`${url}/worker`, { method: "POST", body: marker });
      try {
        new WebSocket(url.replace("http", "ws")).close();
      } catch {}
    }, leak);
    const expected = ["/page?d=", "/favicon.svg?d=", "/worker:"];
    if (browserName === "chromium") {
      const [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) throw new Error("The service worker isn't running");
      await serviceWorker.evaluate(async ({ url, marker }) => {
        await fetch(`${url}/service-worker?d=${marker}`);
      }, leak);
      expected.push("/service-worker?d=");
    }

    for (const path of expected) {
      await expect
        .poll(() => problems(requests), { message: path })
        .toContainEqual(expect.stringContaining(path));
    }
    await expect
      .poll(() => channels)
      .toEqual(expect.arrayContaining(["WebSocket", "WebSocket", "sendBeacon"]));
    expect(channels.filter((name) => name === "WebSocket")).toHaveLength(2);
    // The leaks were real: they arrived.
    await expect
      .poll(() => sink.received.map(({ path }) => path.split("?")[0]))
      .toEqual(expect.arrayContaining(["/page", "/beacon", "/worker"]));
  } finally {
    await sink.close();
  }
});
