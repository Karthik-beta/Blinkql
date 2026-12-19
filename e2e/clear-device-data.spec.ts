import type { Page } from "@playwright/test";
import { animationsFinished, expect, test } from "./fixtures";

const ENGINE_TIMEOUT = 60_000;
const ACTION = "Clear all data on this device";
const editor = (page: Page) => page.getByRole("textbox", { name: "SQL editor" });
const dialog = (page: Page) => page.getByRole("alertdialog", { name: ACTION });

async function engineReady(page: Page) {
  await expect(page.getByRole("status").filter({ hasText: /^Engine ready/ })).toBeVisible({
    timeout: ENGINE_TIMEOUT,
  });
}

async function openWorkbench(page: Page) {
  await page.goto("/app/");
  await engineReady(page);
}

function waitForWorkbenchReload(page: Page) {
  return page.waitForEvent("framenavigated", {
    predicate: (frame) => frame === page.mainFrame(),
    timeout: ENGINE_TIMEOUT,
  });
}

async function expectEmptyWorkbench(page: Page) {
  // Bring each restarted tab into view because the engine starts after the first paint.
  await page.bringToFront();
  await engineReady(page);
  await expect(editor(page).getByText(/^Write SQL here\./)).toBeVisible({
    timeout: ENGINE_TIMEOUT,
  });
  await expect(page.getByRole("treeitem")).toHaveCount(0);
  await expect(page.getByRole("grid", { name: "Results" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Chart", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(dialog(page)).toBeHidden();
}

function hasStoredFiles(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    try {
      await root.getDirectoryHandle("datasets");
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return false;
      throw error;
    }
  });
}

function databaseCounts(page: Page): Promise<number[]> {
  return page.evaluate(
    () =>
      new Promise<number[]>((resolve, reject) => {
        const open = indexedDB.open("blinkql", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const names = Array.from(db.objectStoreNames);
          const transaction = db.transaction(names);
          const counts = names.map((name) => transaction.objectStore(name).count());
          transaction.oncomplete = () => {
            db.close();
            resolve(counts.map(({ result }) => result));
          };
          transaction.onabort = () => reject(transaction.error);
        };
      }),
  );
}

test("confirms and removes persisted data, then restarts with nothing loaded", async ({
  page,
  browserName,
  makeAxeBuilder,
}) => {
  test.skip(browserName === "webkit", "Playwright's WebKit cannot write kept files in OPFS.");
  test.slow();

  // Seed the released formats before the workbench starts. All data is synthetic.
  await page.goto("/docs/privacy-and-storage/");
  await page.evaluate(async () => {
    const oldTab = { id: "test", name: "Kept query", sql: "SELECT * FROM inventory", params: {} };
    const tabs = JSON.stringify({ tabs: [oldTab], activeId: oldTab.id });
    localStorage.setItem("blinkql-tabs", tabs);
    localStorage.setItem("blinkql-tabs:other-window", tabs);
    localStorage.setItem("blinkql-theme", "light");
    localStorage.setItem("blinkql-tour-seen", "1");
    localStorage.setItem("unrelated-key", "keep");
    sessionStorage.setItem("blinkql-test-tab-id", "old-tab");

    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("datasets", { create: true });
    const csv = "sku,units\nsynthetic,5\n";
    for (const [name, contents] of Object.entries({
      inventory: csv,
      "orphan-file": csv,
      "manifest.json": JSON.stringify([
        {
          name: "inventory",
          fileName: "inventory.csv",
          format: "csv",
          size: csv.length,
          savedAt: 1,
        },
      ]),
    })) {
      const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await stream.write(contents);
      await stream.close();
    }
    await root.getFileHandle("unrelated-file", { create: true });

    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("blinkql", 1);
      open.onerror = () => reject(open.error);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore("history", { keyPath: "id" }).put({
          id: "old-history",
          sql: "SELECT 99",
          ranAt: 1,
          durationMs: 1,
          outcome: "done",
          rowCount: 1,
        });
        db.createObjectStore("saved", { keyPath: "id" }).put({
          id: "old-saved",
          name: "Synthetic saved query",
          sql: "SELECT 99",
          savedAt: 1,
        });
        db.createObjectStore("settings", { keyPath: "id" }).put({ id: "fixture", value: "test" });
      };
      open.onsuccess = () => {
        open.result.close();
        resolve();
      };
    });
  });

  await openWorkbench(page);
  await expect(page.getByRole("treeitem", { name: /^inventory / })).toBeVisible();
  await expect(editor(page)).toHaveText("SELECT * FROM inventory");
  await expect(page.getByRole("list", { name: "Query history" })).toContainText("SELECT 99");
  expect(await databaseCounts(page)).toEqual([1, 1, 1]);
  await page.setViewportSize({ width: 640, height: 800 });
  await page.getByRole("button", { name: "Tables", exact: true }).click();
  await page.getByRole("button", { name: ACTION }).click();
  await expect(dialog(page)).toContainText("query history, saved queries, query tabs");
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await animationsFinished(page);
  expect((await makeAxeBuilder().include('[role="alertdialog"]').analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(editor(page)).toHaveText("SELECT * FROM inventory");
  expect(await databaseCounts(page)).toEqual([1, 1, 1]);
  expect(await hasStoredFiles(page)).toBe(true);

  await page
    .getByRole("region", { name: "Query", exact: true })
    .getByRole("button", { name: /^Run/ })
    .click();
  await expect(page.getByRole("grid", { name: "Results" })).toContainText("synthetic");
  await page.getByRole("button", { name: "Chart", exact: true }).click();

  await page.getByRole("button", { name: "Commands" }).click();
  await page.getByRole("combobox", { name: "Search commands" }).fill(ACTION);
  await page.keyboard.press("Enter");
  await Promise.all([
    waitForWorkbenchReload(page),
    dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click(),
  ]);
  await expectEmptyWorkbench(page);
  expect(await databaseCounts(page)).toEqual([0, 0, 0]);
  expect(await hasStoredFiles(page)).toBe(false);
  expect(
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const unrelated = await root.getFileHandle("unrelated-file");
      return [
        unrelated.name,
        Object.keys(localStorage),
        sessionStorage.getItem("blinkql-test-tab-id"),
      ];
    }),
  ).toEqual(["unrelated-file", ["unrelated-key"], null]);
});

test("reports a blocked IndexedDB deletion and can retry after the connection closes", async ({
  page,
  browserName,
}) => {
  test.slow();
  await openWorkbench(page);
  expect(await databaseCounts(page)).toEqual([0, 0, 0]);
  await editor(page).fill("SELECT 42");
  const fileStorageUnavailable = browserName === "webkit";
  if (fileStorageUnavailable) {
    // Playwright's WebKit cannot use OPFS. Check the other stores are cleared when the
    // filesystem is inaccessible and that the remaining failure is reported.
    await page.evaluate(() => {
      Object.defineProperty(navigator.storage, "getDirectory", {
        value: () =>
          Promise.reject(new DOMException("File storage is unavailable", "UnknownError")),
      });
    });
  } else {
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const datasets = await root.getDirectoryHandle("datasets", { create: true });
      await datasets.getFileHandle("partial-copy", { create: true });
    });
  }
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        localStorage.setItem("blinkql-theme", "light");
        const open = indexedDB.open("blinkql", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          // Behaves like an older build that has a connection without a versionchange handler.
          const db = open.result;
          window.addEventListener("close-test-connection", () => db.close(), { once: true });
          const transaction = db.transaction("settings", "readwrite");
          transaction.objectStore("settings").put({ id: "fixture", value: "test" });
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
        };
      }),
  );
  await page.getByRole("button", { name: ACTION }).click();
  await dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Close any other Blinkql tabs");
  await expect(dialog(page).getByRole("button", { name: "Try again" })).toBeFocused();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  if (!fileStorageUnavailable) expect(await hasStoredFiles(page)).toBe(false);

  await page.evaluate(() => window.dispatchEvent(new Event("close-test-connection")));
  // The browser's first deletion stays queued until the blocker goes away.
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
  const retry = dialog(page).getByRole("button", { name: "Try again" });
  if (fileStorageUnavailable) {
    await retry.click();
    await expect(dialog(page).getByRole("alert")).toHaveText(
      "Blinkql couldn't finish clearing its data. Some data may have been removed. The browser couldn't remove Blinkql's stored file copies.",
    );
    return;
  }
  await Promise.all([waitForWorkbenchReload(page), retry.click()]);
  await expectEmptyWorkbench(page);
  expect(await databaseCounts(page)).toEqual([0, 0, 0]);
});

test("drains a peer's in-flight file write and reloads both workbenches", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Playwright's WebKit cannot write kept files in OPFS.");
  test.slow();
  await openWorkbench(page);
  const peer = await context.newPage();
  await openWorkbench(peer);
  await peer.evaluate(() => {
    const create = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async function (options) {
      if (this.name === "in_flight") {
        await new Promise<void>((resolve) => {
          window.addEventListener("finish-test-write", () => resolve(), { once: true });
          document.documentElement.dataset.testWrite = "waiting";
        });
      }
      return create.call(this, options);
    };
    sessionStorage.setItem("blinkql-test-tab-id", "peer-tab");
  });
  await peer.getByLabel("Import files").setInputFiles({
    name: "in_flight.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("sku,units\nsynthetic,1\n"),
  });
  await expect(peer.locator("html")).toHaveAttribute("data-test-write", "waiting");
  await editor(peer).fill("SELECT * FROM in_flight");

  await page.getByRole("button", { name: ACTION }).click();
  await dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click();
  await expect(dialog(page).getByRole("status")).toHaveText("Clearing data…");
  await Promise.all([
    waitForWorkbenchReload(page),
    waitForWorkbenchReload(peer),
    peer.evaluate(() => window.dispatchEvent(new Event("finish-test-write"))),
  ]);

  await expectEmptyWorkbench(page);
  await expectEmptyWorkbench(peer);
  expect(await peer.evaluate(() => sessionStorage.getItem("blinkql-test-tab-id"))).toBeNull();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  expect(await hasStoredFiles(page)).toBe(false);
});

test("reopens a cached workbench when another tab cleared its data", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Playwright's WebKit cannot clear its private filesystem.");
  test.slow();
  await openWorkbench(page);
  const cached = await context.newPage();
  await openWorkbench(cached);
  await editor(cached).fill("SELECT 99 AS old_data");

  // A real browser may discard a history entry instead of caching it. Simulate both
  // lifecycle events with persisted set so the same document returns to the workbench.
  const transition = (type: "pagehide" | "pageshow") =>
    cached.evaluate(
      (event) => window.dispatchEvent(new PageTransitionEvent(event, { persisted: true })),
      type,
    );
  const heldLocks = () =>
    page.evaluate(async () => {
      const { held } = await navigator.locks.query();
      return held?.filter(({ name }) => name === "blinkql-device-storage").length;
    });
  const originalPage = await cached.evaluate(() => performance.timeOrigin);
  await transition("pagehide");
  await expect.poll(heldLocks).toBe(1);
  await transition("pageshow");
  await expect.poll(heldLocks).toBe(2);
  await expect(editor(cached)).toHaveText("SELECT 99 AS old_data");
  expect(await cached.evaluate(() => performance.timeOrigin)).toBe(originalPage);
  await cached.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => databaseCounts(cached)).toEqual([1, 0, 0]);

  await transition("pagehide");
  await expect.poll(heldLocks).toBe(1);
  await cached.evaluate(() => sessionStorage.setItem("blinkql-test-tab-id", "cached-tab"));
  await page.getByRole("button", { name: ACTION }).click();
  await Promise.all([
    waitForWorkbenchReload(page),
    dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click(),
  ]);
  await expectEmptyWorkbench(page);
  await expect(editor(cached)).toHaveText("SELECT 99 AS old_data");

  await Promise.all([waitForWorkbenchReload(cached), transition("pageshow")]);
  await expectEmptyWorkbench(cached);
  expect(await cached.evaluate(() => Object.keys(localStorage))).toEqual([]);
  expect(await cached.evaluate(() => sessionStorage.getItem("blinkql-test-tab-id"))).toBeNull();
});
