import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;

type Fixture = { name: string; mimeType: string; buffer: Buffer };
let shopDatabase: Fixture;
let plantDatabase: Fixture;
let encryptedDatabase: Fixture;

test.beforeAll(async () => {
  // Real DuckDB databases, written by native DuckDB.
  const dir = await mkdtemp(join(tmpdir(), "blinkql-e2e-"));
  const path = (name: string) => join(dir, name).replaceAll("\\", "/");
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  await connection.run(`ATTACH '${path("shop.duckdb")}' AS shop`);
  await connection.run("CREATE TABLE shop.customers (id INTEGER, name VARCHAR)");
  await connection.run("INSERT INTO shop.customers VALUES (1, 'Asha'), (2, 'Ben')");
  await connection.run(
    'CREATE TABLE shop."Order Items" AS SELECT * FROM (VALUES (10, 1, 12.5), (11, 1, 4.0), (12, 2, 9.25)) AS t(order_id, customer_id, amount)',
  );
  await connection.run(
    'CREATE VIEW shop.big_orders AS SELECT * FROM shop."Order Items" WHERE amount > 5',
  );
  await connection.run(`ATTACH '${path("plant.duckdb")}' AS plant`);
  await connection.run(
    "CREATE TABLE plant.machines AS SELECT range AS id, 'M-0' || range AS name FROM range(1, 4)",
  );
  // Native DuckDB writes encrypted files only with httpfs, which it would download; this test
  // file's encryption needn't be secure, only real.
  await connection.run("SET force_mbedtls_unsafe = 'true'");
  await connection.run(`ATTACH '${path("secret.duckdb")}' AS secret (ENCRYPTION_KEY 'k3y')`);
  await connection.run("CREATE TABLE secret.t AS SELECT 1 AS a");
  for (const database of ["shop", "plant", "secret"]) await connection.run(`DETACH ${database}`);
  connection.closeSync();
  instance.closeSync();
  const read = async (file: string, name = file) => ({
    name,
    mimeType: "application/octet-stream",
    buffer: await readFile(path(file)),
  });
  shopDatabase = await read("shop.duckdb");
  // Named .db, which could be SQLite too, so the file's first bytes have to tell.
  plantDatabase = await read("plant.duckdb", "plant.db");
  encryptedDatabase = await read("secret.duckdb");
  await rm(dir, { recursive: true });
});

async function openWorkbench(page: Page) {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
}

function tables(page: Page) {
  return page.getByRole("tree", { name: "Tables" }).getByRole("treeitem");
}

/**
 * The stored datasets' manifest, or "" before there is one. Read under the lock the workbench
 * writes it under: a write replaces the file, and reading the replaced one fails.
 */
function storedManifest(page: Page): Promise<string> {
  return page.evaluate(() =>
    navigator.locks.request("blinkql-datasets", async () => {
      const root = await navigator.storage.getDirectory();
      try {
        const datasets = await root.getDirectoryHandle("datasets");
        const file = await (await datasets.getFileHandle("manifest.json")).getFile();
        return await file.text();
      } catch (error) {
        if (error instanceof DOMException && error.name === "NotFoundError") return "";
        throw error;
      }
    }),
  );
}

async function runSql(page: Page, sql: string) {
  await page.getByRole("textbox", { name: "SQL editor" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(sql);
  await page.keyboard.press("ControlOrMeta+Enter");
}

const cells = (page: Page) =>
  page.getByRole("grid", { name: "Results" }).getByRole("row").getByRole("gridcell");

test.describe("database files", () => {
  test("imports every table of a DuckDB database, read-only", async ({ page }) => {
    await openWorkbench(page);

    await page.getByLabel("Import files").setInputFiles(shopDatabase);

    await expect(tables(page)).toHaveText([
      /^order_items DuckDB · 3 columns · [\d.]+ KB · shop\.duckdb$/,
      /^big_orders DuckDB · 3 columns/,
      /^customers DuckDB · 2 columns/,
    ]);
    await expect(page.getByRole("alert")).toHaveCount(0);

    await runSql(
      page,
      "SELECT name, sum(amount) AS total FROM customers JOIN order_items ON id = customer_id GROUP BY name ORDER BY name",
    );
    await expect(cells(page)).toHaveText(["Asha", "16.50", "Ben", "9.25"]);

    await runSql(page, "INSERT INTO shop.customers VALUES (3, 'Cleo')");
    await expect(page.getByText(/read-only/i).first()).toBeVisible();
  });

  test("keeps DuckDB table names and only the tables still in use between visits", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName === "webkit",
      "Playwright's WebKit can't open the Origin Private File System; see persistence.spec.ts.",
    );
    // It starts the engine twice.
    test.slow();
    await openWorkbench(page);
    await runSql(page, "CREATE TABLE customers AS SELECT 1 AS id");
    await expect(tables(page)).toHaveText([/^customers SQL table/]);
    await page.getByLabel("Import files").setInputFiles(shopDatabase);
    await expect(tables(page).filter({ hasText: /^customers_2 DuckDB/ })).toBeVisible();
    // The copy is kept in the background.
    const manifest = () => storedManifest(page);
    await expect.poll(manifest).toContain('"name":"shop.duckdb"');
    await page.getByRole("button", { name: "Forget order_items" }).click();
    await expect.poll(manifest).not.toContain('"name":"order_items"');

    await page.reload();
    await expect(tables(page)).toHaveText([/^big_orders DuckDB/, /^customers_2 DuckDB/], {
      timeout: ENGINE_TIMEOUT,
    });
    await runSql(page, "SELECT name FROM customers_2 ORDER BY id");
    await expect(cells(page)).toHaveText(["Asha", "Ben"]);
  });

  test("waits for a DuckDB manifest update to finish before clearing device data", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === "webkit", "Playwright's WebKit cannot write kept files in OPFS.");
    await openWorkbench(page);
    await page.getByLabel("Import files").setInputFiles(shopDatabase);
    await expect.poll(() => storedManifest(page)).toContain('"name":"shop.duckdb"');

    await page.evaluate(() => {
      const close = FileSystemWritableFileStream.prototype.close;
      FileSystemWritableFileStream.prototype.close = async function () {
        await new Promise<void>((release) => {
          window.addEventListener("finish-test-manifest", () => release(), { once: true });
          document.documentElement.dataset.manifestClose = "waiting";
        });
        await close.call(this);
      };
    });
    await page.getByRole("button", { name: "Forget order_items" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-manifest-close", "waiting");

    await page.getByRole("button", { name: "Clear all data on this device" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Clear all data", exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { pending } = await navigator.locks.query();
          return pending?.some(
            ({ name, mode }) => name === "blinkql-device-storage" && mode === "exclusive",
          );
        }),
      )
      .toBe(true);
    expect(
      await page.evaluate(() => localStorage.getItem("blinkql-device-storage-generation")),
    ).toBeNull();

    await Promise.all([
      page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame() }),
      page.evaluate(() => window.dispatchEvent(new Event("finish-test-manifest"))),
    ]);
    await expect(page.getByText(/^No tables yet/)).toBeVisible();
    expect(await storedManifest(page)).toBe("");
  });

  test("imports a DuckDB database named .db", async ({ page }) => {
    await openWorkbench(page);

    await page.getByLabel("Import files").setInputFiles(plantDatabase);

    await expect(tables(page)).toHaveText([
      /^machines DuckDB · 2 columns · [\d.]+ KB · plant\.db$/,
    ]);
    await runSql(page, "SELECT name FROM machines ORDER BY id");
    await expect(cells(page)).toHaveText(["M-01", "M-02", "M-03"]);
  });

  test("explains which databases it can't read", async ({ page }) => {
    await openWorkbench(page);
    const file = (name: string, text: string) => ({
      name,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(text),
    });

    await page
      .getByLabel("Import files")
      .setInputFiles([
        encryptedDatabase,
        file("broken.duckdb", "hello"),
        file("old.db", "SQLite format 3\0"),
        file("shop.sqlite", "SQLite format 3\0"),
      ]);

    const alert = page.getByRole("alert");
    // The last two are only a SQLite file's first bytes.
    for (const name of ["secret.duckdb", "broken.duckdb", "old.db", "shop.sqlite"]) {
      await expect(alert).toContainText(
        `Couldn't import ${name}: The database can't be read. It may be encrypted`,
      );
    }
    await expect(page.getByRole("tree", { name: "Tables" })).toHaveCount(0);
  });
});
