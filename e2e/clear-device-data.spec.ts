import type { Page } from "@playwright/test";
import { animationsFinished, expect, test } from "./fixtures";

const ENGINE_TIMEOUT = 60_000;
const ACTION = "Clear all data on this device";
const LOCK = "blinkql-device-storage";
const GENERATION = "blinkql-device-storage-generation";
const TAB_SESSION_KEY = "blinkql-tabs-session";
const editor = (page: Page) => page.getByRole("textbox", { name: "SQL editor" });
const dialog = (page: Page) => page.getByRole("alertdialog", { name: ACTION });

async function engineReady(page: Page) {
  await expect(page.getByRole("status").filter({ hasText: /^Engine ready/ })).toBeVisible({
    timeout: ENGINE_TIMEOUT,
  });
}

async function showWorkbench(page: Page) {
  await page.goto("/app/");
  await page.bringToFront();
}

async function openWorkbench(page: Page) {
  await showWorkbench(page);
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

function deviceLocks(page: Page, kind: "held" | "pending") {
  return page.evaluate(
    async ({ kind, lock }) => {
      const snapshot = await navigator.locks.query();
      return snapshot[kind]?.filter(({ name }) => name === lock).map(({ mode }) => mode);
    },
    { kind, lock: LOCK },
  );
}

function generation(page: Page): Promise<string | null> {
  return page.evaluate((key) => localStorage.getItem(key), GENERATION);
}

function tabSessionId(page: Page): Promise<string | null> {
  return page.evaluate((key) => sessionStorage.getItem(key), TAB_SESSION_KEY);
}

function storedTabSnapshot(page: Page): Promise<string | null> {
  return page.evaluate((key) => {
    const id = sessionStorage.getItem(key);
    return id ? localStorage.getItem(`blinkql-tabs:${id}`) : null;
  }, TAB_SESSION_KEY);
}

function flushTabSave(page: Page) {
  return page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
  });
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
    sessionStorage.setItem("blinkql-tabs-session", "other-window");
    sessionStorage.setItem("blinkql-test-tab-id", "old-tab");
    sessionStorage.setItem("unrelated-session-key", "keep");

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
  expect(await tabSessionId(page)).toBe("other-window");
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
  expect(await tabSessionId(page)).not.toBe("other-window");
  expect(await databaseCounts(page)).toEqual([0, 0, 0]);
  expect(await hasStoredFiles(page)).toBe(false);
  expect(
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const unrelated = await root.getFileHandle("unrelated-file");
      return [
        unrelated.name,
        Object.keys(localStorage).sort(),
        sessionStorage.getItem("blinkql-test-tab-id"),
        sessionStorage.getItem("unrelated-session-key"),
      ];
    }),
  ).toEqual(["unrelated-file", [GENERATION, "unrelated-key"], null, "keep"]);
  expect(await generation(page)).toBeTruthy();
});

test("clears writes made while an older connection blocks IndexedDB deletion", async ({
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
          window.addEventListener(
            "close-test-connection",
            () => {
              // An older editor can flush its pending snapshot on pagehide.
              const tab = { id: "late", name: "Older query", sql: "SELECT 83", params: {} };
              localStorage.setItem(
                "blinkql-tabs:older-window",
                JSON.stringify({ tabs: [tab], activeId: tab.id, savedAt: Date.now() }),
              );
              db.close();
            },
            { once: true },
          );
          const transaction = db.transaction("settings", "readwrite");
          transaction.objectStore("settings").put({ id: "fixture", value: "test" });
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
        };
      }),
  );
  expect(await databaseCounts(page)).toEqual([0, 0, 1]);
  await page.getByRole("button", { name: ACTION }).click();
  await dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click();
  await expect(dialog(page).getByRole("status")).toContainText("Close any other Blinkql tabs");
  await expect(
    dialog(page).getByRole("button", { name: "Clear all data", exact: true }),
  ).toBeDisabled();
  await expect(dialog(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeVisible();
  expect(await deviceLocks(page, "held")).toEqual(["exclusive"]);
  if (!fileStorageUnavailable) {
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const datasets = await root.getDirectoryHandle("datasets", { create: true });
      const file = await datasets.getFileHandle("late-copy", { create: true });
      const writable = await file.createWritable();
      await writable.write("id\n83\n");
      await writable.close();
    });
  }

  const closeConnection = () =>
    page.evaluate(() => window.dispatchEvent(new Event("close-test-connection")));
  if (fileStorageUnavailable) {
    await closeConnection();
    await expect(dialog(page).getByRole("alert")).toHaveText(
      "Blinkql couldn't finish clearing its data. Some data may have been removed. The browser couldn't remove Blinkql's stored file copies.",
    );
    await expect(dialog(page).getByRole("button", { name: "Try again" })).toBeFocused();
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([GENERATION]);
    await expect
      .poll(() => page.evaluate(async () => (await indexedDB.databases()).length))
      .toBe(0);
    return;
  }
  await Promise.all([waitForWorkbenchReload(page), closeConnection()]);
  await expectEmptyWorkbench(page);
  expect(await databaseCounts(page)).toEqual([0, 0, 0]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([GENERATION]);
  expect(await hasStoredFiles(page)).toBe(false);
});

test("keeps a peer's work when clearing times out before it gets exclusive access", async ({
  page,
  context,
}) => {
  test.slow();
  await page.clock.install();
  await showWorkbench(page);
  const peer = await context.newPage();
  await showWorkbench(peer);
  const draft = editor(peer);
  await draft.click();
  await draft.pressSequentially("SELECT 41");
  await expect(draft).toHaveText("SELECT 41");
  await flushTabSave(peer);
  await peer.evaluate(() => {
    history.replaceState(history.state, "", "#synthetic-fragment");
    sessionStorage.setItem("blinkql-test-tab-id", "peer-tab");
  });
  const storedTabs = () => storedTabSnapshot(peer);
  await expect.poll(storedTabs).toContain("SELECT 41");

  // Hold a real lock without an app listener to release it. Trigger the deadline without a sleep.
  await page.evaluate((lock) => {
    const nativeTimeout = AbortSignal.timeout;
    AbortSignal.timeout = (delay) => {
      if (delay !== 30_000) return nativeTimeout(delay);
      const timeout = new AbortController();
      window.addEventListener(
        "abort-test-clear",
        () => timeout.abort(new DOMException("Test deadline reached", "TimeoutError")),
        { once: true },
      );
      return timeout.signal;
    };
    return new Promise<void>((acquired, reject) => {
      void navigator.locks
        .request(lock, { mode: "shared" }, () => {
          acquired();
          return new Promise<void>((release) => {
            window.addEventListener("release-test-lock", () => release(), { once: true });
          });
        })
        .catch(reject);
    });
  }, LOCK);
  await page.getByRole("button", { name: ACTION }).click();
  await peer.bringToFront();
  // Keep the edit pending until the peer handles the reset, even on a slow runner.
  await page.clock.pauseAt(Date.now() + 60_000);
  await draft.press("End");
  await draft.press("Backspace");
  await draft.press("2");
  await expect(draft).toHaveText("SELECT 42");
  expect(await storedTabs()).toContain("SELECT 41");
  await dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click();
  await expect.poll(() => deviceLocks(page, "pending")).toEqual(["exclusive", "shared"]);
  await expect(peer.getByRole("dialog", { name: "Editing paused" })).toBeVisible();
  await peer.keyboard.type("SELECT 43");
  expect(await storedTabs()).toContain("SELECT 42");
  expect(await storedTabs()).not.toContain("SELECT 43");
  await page.clock.resume();
  await Promise.all([waitForWorkbenchReload(peer), peer.reload({ waitUntil: "domcontentloaded" })]);

  await page.evaluate(() => window.dispatchEvent(new Event("abort-test-clear")));
  await expect(dialog(page).getByRole("alert")).toContainText("Close any other Blinkql tabs");
  await page.evaluate(() => window.dispatchEvent(new Event("release-test-lock")));
  await expect.poll(() => deviceLocks(page, "held")).toEqual(["shared", "shared"]);
  await expect.poll(storedTabs).toContain("SELECT 42");
  await expect(draft).toHaveText("SELECT 42");
  expect(
    await peer.evaluate(() => [location.hash, sessionStorage.getItem("blinkql-test-tab-id")]),
  ).toEqual(["#synthetic-fragment", "peer-tab"]);
  expect(await generation(page)).toBeNull();
});

test("rechecks an unreadable storage generation before saving again", async ({ page }) => {
  test.slow();
  await page.addInitScript((marker) => {
    const get = Storage.prototype.getItem;
    let denied = true;
    let blockedReads = 0;
    window.addEventListener("allow-test-generation", () => {
      denied = false;
    });
    Storage.prototype.getItem = function (key) {
      if (denied && this === localStorage && key === marker) {
        document.documentElement.dataset.blockedGenerationReads = String(++blockedReads);
        throw new DOMException("Test generation read denied", "SecurityError");
      }
      return get.call(this, key);
    };
  }, GENERATION);
  await showWorkbench(page);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-blocked-generation-reads", "1");
  const draft = editor(page);
  await draft.click();
  await draft.pressSequentially("SELECT 81");
  await expect(draft).toHaveText("SELECT 81");
  await flushTabSave(page);
  const storedTabs = () => storedTabSnapshot(page);
  await expect.poll(storedTabs).toContain("SELECT 81");
  const originalSession = await tabSessionId(page);

  await page.evaluate(() => {
    // Lost if the page reloads. performance.timeOrigin can differ by a rounding error in WebKit.
    document.documentElement.dataset.testPage = "original";
    history.replaceState(history.state, "", "#synthetic-fragment");
    sessionStorage.setItem("blinkql-test-tab-id", "same-tab");
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
  });
  await expect.poll(() => deviceLocks(page, "held")).toEqual([]);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(root).toHaveAttribute("data-blocked-generation-reads", "2");
  await expect.poll(() => deviceLocks(page, "held")).toEqual([]);
  expect(await tabSessionId(page)).toBe(originalSession);

  await draft.press("End");
  await draft.press("Backspace");
  await draft.press("2");
  await expect(draft).toHaveText("SELECT 82");
  await flushTabSave(page);
  await expect
    .poll(async () => Number(await root.getAttribute("data-blocked-generation-reads")))
    .toBeGreaterThanOrEqual(3);
  await expect.poll(() => deviceLocks(page, "held")).toEqual([]);
  expect(await tabSessionId(page)).toBe(originalSession);
  expect(await storedTabs()).toContain("SELECT 81");

  await page.evaluate(() => window.dispatchEvent(new Event("allow-test-generation")));
  await draft.press("Backspace");
  await draft.press("3");
  await expect(draft).toHaveText("SELECT 83");
  await flushTabSave(page);
  await expect.poll(storedTabs).toContain("SELECT 83");
  expect(await tabSessionId(page)).not.toBe(originalSession);
  expect(
    await page.evaluate(() => [
      document.documentElement.dataset.testPage,
      location.hash,
      sessionStorage.getItem("blinkql-test-tab-id"),
    ]),
  ).toEqual(["original", "#synthetic-fragment", "same-tab"]);
  expect(await generation(page)).toBeNull();
});

test("requires a new confirmation before retrying a partially completed clear", async ({
  page,
  context,
  browserName,
}) => {
  test.slow();
  await showWorkbench(page);
  await page.evaluate((fileStorageUnavailable) => {
    if (fileStorageUnavailable) {
      // Exercise local and session storage in the absence of OPFS support.
      Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined });
    }
    localStorage.setItem("blinkql-test-local", "synthetic preference");
    sessionStorage.setItem("blinkql-test-session", "synthetic session");
    const remove = Storage.prototype.removeItem;
    let fail = true;
    window.addEventListener("allow-test-removal", () => {
      fail = false;
    });
    Storage.prototype.removeItem = function (key: string) {
      if (fail && this === localStorage && key === "blinkql-test-local") {
        throw new DOMException("Test local storage removal failed", "SecurityError");
      }
      return remove.call(this, key);
    };
  }, browserName === "webkit");
  const clear = dialog(page).getByRole("button", { name: "Clear all data", exact: true });
  const retry = dialog(page).getByRole("button", { name: "Try again" });
  await page.getByRole("button", { name: ACTION }).click();
  await clear.click();
  await expect(dialog(page).getByRole("alert")).toContainText("Test local storage removal failed");
  await expect(retry).toBeFocused();
  const firstReset = await generation(page);
  expect(firstReset).toBeTruthy();
  expect(
    await page.evaluate(() => [
      localStorage.getItem("blinkql-test-local"),
      sessionStorage.getItem("blinkql-test-session"),
    ]),
  ).toEqual(["synthetic preference", null]);

  const peer = await context.newPage();
  await showWorkbench(peer);
  await editor(peer).click();
  await editor(peer).pressSequentially("SELECT 77 AS new_work");
  await expect(editor(peer)).toHaveText("SELECT 77 AS new_work");
  await flushTabSave(peer);
  const storedTabs = () => storedTabSnapshot(peer);
  await expect.poll(storedTabs).toContain("SELECT 77 AS new_work");

  await retry.click();
  await expect(dialog(page)).toContainText(
    "This also clears any work saved since the last attempt.",
  );
  const cancel = dialog(page).getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(retry).toBeFocused();
  expect(await generation(page)).toBe(firstReset);
  expect(await storedTabs()).toContain("SELECT 77 AS new_work");

  await page.evaluate(() => window.dispatchEvent(new Event("allow-test-removal")));
  await retry.click();
  await Promise.all([waitForWorkbenchReload(page), waitForWorkbenchReload(peer), clear.click()]);
  await expectEmptyWorkbench(page);
  await expectEmptyWorkbench(peer);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([GENERATION]);
  expect(await generation(page)).not.toBe(firstReset);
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
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([GENERATION]);
  expect(await hasStoredFiles(page)).toBe(false);
});

test("reopens a cached workbench when another tab cleared its data", async ({
  page,
  context,
  browserName,
}) => {
  test.slow();
  if (browserName === "webkit") {
    // Exercise cache recovery without OPFS in Playwright's WebKit.
    await context.addInitScript(() => {
      Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined });
    });
  }
  await openWorkbench(page);
  const cached = await context.newPage();
  await openWorkbench(cached);
  const draft = editor(cached);
  await draft.click();
  await draft.pressSequentially("SELECT 99 AS old_data");
  await expect(draft).toHaveText("SELECT 99 AS old_data");

  // A real browser may discard a history entry instead of caching it. Simulate both
  // lifecycle events with persisted set so the same document returns to the workbench.
  const transition = (type: "pagehide" | "pageshow") =>
    cached.evaluate(
      (event) => window.dispatchEvent(new PageTransitionEvent(event, { persisted: true })),
      type,
    );
  const heldLocks = () => deviceLocks(page, "held");
  const originalPage = await cached.evaluate(() => performance.timeOrigin);
  await transition("pagehide");
  await expect.poll(heldLocks).toEqual(["shared"]);
  expect(await generation(page)).toBeNull();
  await transition("pageshow");
  await expect.poll(heldLocks).toEqual(["shared", "shared"]);
  await expect(editor(cached)).toHaveText("SELECT 99 AS old_data");
  expect(await cached.evaluate(() => performance.timeOrigin)).toBe(originalPage);
  expect(await generation(page)).toBeNull();
  await cached.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => databaseCounts(cached)).toEqual([1, 0, 0]);

  await transition("pagehide");
  await expect.poll(heldLocks).toEqual(["shared"]);
  await cached.evaluate(() => sessionStorage.setItem("blinkql-test-tab-id", "cached-tab"));
  await page.getByRole("button", { name: ACTION }).click();
  await Promise.all([
    waitForWorkbenchReload(page),
    dialog(page).getByRole("button", { name: "Clear all data", exact: true }).click(),
  ]);
  await expectEmptyWorkbench(page);
  expect(await generation(page)).toBeTruthy();
  await expect(editor(cached)).toHaveText("SELECT 99 AS old_data");

  await Promise.all([waitForWorkbenchReload(cached), transition("pageshow")]);
  await expectEmptyWorkbench(cached);
  expect(await cached.evaluate(() => Object.keys(localStorage))).toEqual([GENERATION]);
  expect(await cached.evaluate(() => sessionStorage.getItem("blinkql-test-tab-id"))).toBeNull();
});
