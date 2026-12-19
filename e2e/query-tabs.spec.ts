import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;
const TAB_SESSION_KEY = "blinkql-tabs-session";

const editor = (page: Page) => page.getByRole("textbox", { name: "SQL editor" });
const summary = (page: Page) => page.getByRole("region", { name: "Query" }).getByText(/ in \d/);
const tab = (page: Page, name: string) => page.getByRole("tab", { name });

async function openWorkbench(page: Page) {
  await page.goto("/app/");
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
}

async function editAndWaitForSave(page: Page, sql: string) {
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(sql);
  await expect(editor(page)).toHaveText(sql);
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const id = sessionStorage.getItem(key);
        return localStorage.getItem(id ? `blinkql-tabs:${id}` : "blinkql-tabs") ?? "";
      }, TAB_SESSION_KEY),
    )
    .toContain(sql);
}

async function expectRestoredSql(page: Page, sql: string) {
  const input = editor(page);
  await input.waitFor();
  await expect(input).toHaveText(sql);
}

test.describe("query tabs, parameters and formatting", () => {
  test("keeps each tab's query across a reload and switches with the keyboard", async ({
    page,
  }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT 1 AS first");

    await page.getByRole("button", { name: "New tab" }).click();
    await expect(tab(page, "Query 2")).toHaveAttribute("aria-selected", "true");
    await editor(page).click();
    await page.keyboard.type("SELECT 2 AS second");
    await tab(page, "Query 2").dblclick();
    await page.getByRole("textbox", { name: "Name" }).fill("Second");
    await page.keyboard.press("Enter");
    await expect(tab(page, "Second")).toBeVisible();

    await page.reload();
    await expect(tab(page, "Second")).toHaveAttribute("aria-selected", "true");
    await expect(editor(page)).toHaveText("SELECT 2 AS second");

    await editor(page).click();
    await page.keyboard.press("Alt+PageUp");
    await expect(tab(page, "Query 1")).toHaveAttribute("aria-selected", "true");
    await expect(editor(page)).toHaveText("SELECT 1 AS first");
    await expect(editor(page)).toBeFocused();

    await tab(page, "Query 1").focus();
    await page.keyboard.press("ArrowRight");
    await expect(tab(page, "Second")).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(editor(page)).toHaveText("SELECT 1 AS first");
  });

  test("copies recent work into a new window and keeps both windows' edits", async ({
    page,
    context,
  }) => {
    await page.goto("/app/");
    await editAndWaitForSave(page, "SELECT 1");

    const second = await context.newPage();
    await second.goto("/app/");
    await expectRestoredSql(second, "SELECT 1");
    await editAndWaitForSave(second, "SELECT 2");
    await second.reload();
    await expectRestoredSql(second, "SELECT 2");

    await page.reload();
    await expectRestoredSql(page, "SELECT 1");
  });

  test("migrates the legacy shared tabs into the current window", async ({ page }) => {
    const query = { id: "legacy", name: "Kept query", sql: "SELECT $n", params: { n: "2" } };
    const legacy = { tabs: [query], activeId: query.id };
    await page.goto("/docs/privacy-and-storage/");
    await page.evaluate(
      (value) => localStorage.setItem("blinkql-tabs", JSON.stringify(value)),
      legacy,
    );

    await page.goto("/app/");
    await expectRestoredSql(page, query.sql);
    await expect(tab(page, query.name)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("textbox", { name: "$n" })).toHaveValue("2");
    expect(
      await page.evaluate((key) => {
        const id = sessionStorage.getItem(key);
        const own = id && localStorage.getItem(`blinkql-tabs:${id}`);
        return [localStorage.getItem("blinkql-tabs"), own && JSON.parse(own)];
      }, TAB_SESSION_KEY),
    ).toEqual([null, { ...legacy, savedAt: expect.any(Number) }]);
  });

  test("gives a duplicate its own id even when the original cannot answer", async ({
    page,
    context,
  }) => {
    // A backgrounded original may miss the BroadcastChannel probe.
    await page.addInitScript(() =>
      Object.defineProperty(window, "BroadcastChannel", { value: undefined }),
    );
    await page.goto("/app/");
    await editAndWaitForSave(page, "SELECT 'original'");
    const originalId = await page.evaluate((key) => sessionStorage.getItem(key), TAB_SESSION_KEY);
    if (!originalId) throw new Error("The original window has no query-tab id");

    const duplicate = await context.newPage();
    // Duplicating a browser tab copies sessionStorage. Recreate that starting state in Playwright.
    await duplicate.addInitScript(
      ({ key, id }) => {
        if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, id);
      },
      { key: TAB_SESSION_KEY, id: originalId },
    );
    await duplicate.goto("/app/");
    await expectRestoredSql(duplicate, "SELECT 'original'");
    const duplicateId = await duplicate.evaluate(
      (key) => sessionStorage.getItem(key),
      TAB_SESSION_KEY,
    );
    expect(duplicateId).toEqual(expect.any(String));
    expect(duplicateId).not.toBe(originalId);
    await editAndWaitForSave(duplicate, "SELECT 'duplicate'");
    await duplicate.reload();
    await expectRestoredSql(duplicate, "SELECT 'duplicate'");

    await page.reload();
    await expectRestoredSql(page, "SELECT 'original'");
    expect(await page.evaluate((key) => sessionStorage.getItem(key), TAB_SESSION_KEY)).toBe(
      originalId,
    );
  });

  test("runs a query with parameter values as literals", async ({ page }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT $label AS label, $n * 2 AS twice");

    await page.getByRole("textbox", { name: "$label" }).fill("it's'); DROP TABLE x; --");
    await page.getByRole("textbox", { name: "$n" }).fill("21");
    await page.getByRole("textbox", { name: "$n" }).press("Enter");

    await expect(summary(page)).toHaveText(/^1 row in /);
    await expect(page.getByRole("gridcell", { name: "it's'); DROP TABLE x; --" })).toBeVisible();
    await expect(page.getByRole("gridcell", { name: "42" })).toBeVisible();
  });

  test("formats the SQL with Shift+Alt+F, undone in one step", async ({ page }) => {
    await page.goto("/app/");
    await editor(page).click();
    await page.keyboard.type("select a,b from t");

    await page.keyboard.press("Shift+Alt+F");
    await expect(page.locator(".cm-line")).toHaveText(["select", "  a,", "  b", "from", "  t"]);
    await page.keyboard.press("ControlOrMeta+Z");
    await expect(editor(page)).toHaveText("select a,b from t");
  });

  test("has no accessibility violations with tabs and parameters", async ({
    page,
    makeAxeBuilder,
  }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT $plant");
    await page.getByRole("button", { name: "New tab" }).click();

    const { violations } = await makeAxeBuilder().analyze();
    expect(violations).toEqual([]);
  });
});
