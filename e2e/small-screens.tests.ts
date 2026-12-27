import type { Locator, Page } from "@playwright/test";
import { animationsFinished, expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;
// Building a sample in the engine, or running a query on it.
const SAMPLE_TIMEOUT = 30_000;

/** The phone and tablet widths in the mobile workbench acceptance criteria. */
const tablet = { name: "tablet", width: 768, height: 1024 };
const screens = [{ name: "phone", width: 375, height: 667 }, tablet];
const desktop = { width: 1280, height: 800 };

/** Fails if the page is wider than the window, so that it would scroll sideways. */
async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const [scrollWidth, innerWidth] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    window.innerWidth,
  ]);
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

/** Fails unless the whole of `locator` is inside the window, left to right. */
async function expectOnScreen(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Not shown");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  return box;
}

async function expectTouchTargets(controls: Locator, width: number) {
  // all() does not wait, so wait for the controls to be drawn before counting them.
  await expect(controls.first()).toBeVisible();
  const targets = await controls.all();
  expect(targets.length, `Touch targets for ${controls}`).toBeGreaterThan(0);
  for (const target of targets) {
    const box = await expectOnScreen(target, width);
    expect(box.width, `${target} width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${target} height`).toBeGreaterThanOrEqual(44);
  }
}

/**
 * Layout tests for phone and tablet widths, for one system colour scheme. Each
 * `small-screens.<scheme>.spec.ts` file applies `colorSchemeOptions()` at the top level (it sets
 * browser launch options, which Playwright only allows there) and then registers these tests.
 */
export function smallScreenTests(colorScheme: "light" | "dark") {
  for (const { name, width, height } of screens) {
    test.describe(`${name} at ${width} × ${height} (${colorScheme})`, () => {
      test.use({ viewport: { width, height }, hasTouch: true });

      test("fits the top bar and the workspace without scrolling sideways", async ({
        page,
        makeAxeBuilder,
      }) => {
        test.setTimeout(60_000);
        await page.goto("/app/");
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);

        // The sidebar waits behind the Tables button, so the workspace has the whole width.
        await expect(page.getByRole("complementary", { name: "Tables" })).toBeHidden();
        const banner = page.getByRole("banner");
        const controls = [
          banner.getByRole("button", { name: "Tables" }),
          banner.getByRole("img", { name: "Blinkql" }).filter({ visible: true }),
          banner.getByRole("button", { name: /^Commands/ }),
          banner.getByRole("button", { name: "Templates" }),
        ];
        let previousRight = 0;
        for (const control of controls) {
          const box = await expectOnScreen(control, width);
          expect(box.x).toBeGreaterThanOrEqual(previousRight);
          previousRight = box.x + box.width;
        }
        await expectOnScreen(page.getByRole("button", { name: /^Run/ }), width);
        await expectOnScreen(page.getByRole("button", { name: "Export as HTML report" }), width);
        await expectOnScreen(page.getByRole("button", { name: "Share" }), width);
        await expectOnScreen(page.getByRole("textbox", { name: "SQL editor" }), width);
        const workspace = page.getByRole("main", { name: "Workspace" });
        await expectTouchTargets(banner.getByRole("button"), width);
        await expectTouchTargets(workspace.getByRole("button"), width);
        await expectTouchTargets(workspace.getByRole("tab"), width);
        await expectNoSidewaysScroll(page);
        const { violations } = await makeAxeBuilder().analyze();
        expect(violations).toEqual([]);

        await banner.getByRole("button", { name: /^Commands/ }).tap();
        const commands = page.getByRole("dialog", { name: "Commands" });
        await expect(commands).toBeVisible();
        await animationsFinished(page);
        await expectTouchTargets(commands.getByRole("combobox"), width);
        await expectTouchTargets(commands.getByRole("option", { name: "New query tab" }), width);
        await page.keyboard.press("Escape");
        await expect(commands).toBeHidden();

        await workspace
          .getByRole("button", { name: "New tab" })
          .tap({ position: { x: 36, y: 36 } });
        const tab = workspace.getByRole("tab", { name: "Query 2" });
        const close = tab.getByTitle("Close tab");
        const tabBox = await expectOnScreen(tab, width);
        const closeBox = await expectOnScreen(close, width);
        expect(closeBox.x - tabBox.x).toBeGreaterThanOrEqual(44);
        await expectTouchTargets(close, width);
        await close.tap({ position: { x: 36, y: 36 } });
        await expect(tab).toBeHidden();
      });

      test("opens the sheet by touch and restores focus when it closes", async ({
        page,
        makeAxeBuilder,
      }) => {
        // A full-page axe scan takes a while in Firefox.
        test.setTimeout(60_000);
        await page.goto("/app/");

        const open = page.getByRole("button", { name: "Tables" });
        await expectTouchTargets(open, width);
        await open.tap({ position: { x: 20, y: 36 } });
        const sheet = page.getByRole("dialog", { name: "Tables and queries" });
        await expect(sheet).toBeVisible();
        await expect(sheet.getByRole("complementary", { name: "Tables" })).toBeVisible();
        await expect(sheet.getByRole("region", { name: "Queries" })).toBeVisible();
        await animationsFinished(page);
        // A strip of the page stays in view beside the sheet, where a click closes it.
        const box = await sheet.boundingBox();
        if (!box) throw new Error("Sheet not shown");
        expect(box.x).toBe(0);
        expect(box.width).toBeLessThanOrEqual(width - 48);
        await expectTouchTargets(sheet.getByRole("button"), width);
        await expectTouchTargets(sheet.getByRole("searchbox", { name: "Search history" }), width);
        const { violations } = await makeAxeBuilder().analyze();
        expect(violations).toEqual([]);

        await sheet.getByRole("button", { name: "Close" }).tap({ position: { x: 20, y: 36 } });
        await expect(sheet).toBeHidden();
        await expect(open).toBeFocused();

        await open.press("Enter");
        await expect(sheet).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
        await expect(open).toBeFocused();

        await open.tap();
        await expect(sheet).toBeVisible();
        await animationsFinished(page);
        await page.mouse.click(width - 16, height / 2);
        await expect(sheet).toBeHidden();
        await expect(open).toBeFocused();
      });

      test("dismisses only the nested dialog when pressing its backdrop", async ({ page }) => {
        await page.goto("/app/");

        const tables = page.getByRole("button", { name: "Tables" });
        await tables.tap();
        const sheet = page.getByRole("dialog", { name: "Tables and queries" });
        await sheet.getByRole("button", { name: "Load sample data" }).tap();
        const samples = page.getByRole("dialog", { name: "Load sample data" });
        await expect(samples).toBeVisible();
        await animationsFinished(page);

        const point = { x: width - 8, y: height / 2 };
        const backdrop = await page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("data-slot"),
          point,
        );
        expect(backdrop).toBe("dialog-backdrop");
        await page.mouse.click(point.x, point.y);
        await expect(samples).toBeHidden();
        await expect(sheet).toBeVisible();

        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
        await expect(tables).toBeFocused();
      });

      test("loads sample data, runs a query and shows its result as a table and a chart", async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.goto("/app/", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("status")).toHaveText(/^Engine ready/, {
          timeout: ENGINE_TIMEOUT,
        });

        await page.getByRole("button", { name: "Tables" }).click();
        const sheet = page.getByRole("dialog", { name: "Tables and queries" });
        await sheet.getByRole("button", { name: "Load sample data" }).click();
        const samples = page.getByRole("dialog", { name: "Load sample data" });
        await expect(samples).toBeVisible();
        await animationsFinished(page);
        await expectOnScreen(samples, width);
        await expectTouchTargets(samples.getByRole("button"), width);
        await samples.getByRole("button", { name: /^Quality checks/ }).click();
        await expect(samples).toBeHidden({ timeout: SAMPLE_TIMEOUT });
        const table = sheet.getByRole("treeitem", { name: /^quality_checks/ });
        await expect(table).toBeVisible();
        await animationsFinished(page);
        const showColumns = table.getByTitle("Show columns and their statistics");
        await expectTouchTargets(showColumns, width);
        await expectTouchTargets(table.getByRole("button"), width);
        await showColumns.tap({ position: { x: 36, y: 36 } });
        await expect(table).toHaveAttribute("aria-expanded", "true");
        await expectTouchTargets(table.getByRole("treeitem").first(), width);
        await sheet.getByRole("button", { name: "Close" }).click();
        await expect(sheet).toBeHidden();

        const editor = page.getByRole("textbox", { name: "SQL editor" });
        await editor.click();
        await page.keyboard.type(
          "SELECT machine_id, sum(rejected) AS rejected FROM quality_checks GROUP BY 1",
        );
        await expectOnScreen(editor, width);
        await page.getByRole("button", { name: /^Run/ }).click();
        const grid = page.getByRole("grid", { name: "Results" });
        await expect(grid).toHaveAttribute("aria-rowcount", "9", { timeout: SAMPLE_TIMEOUT });
        const queryBox = await expectOnScreen(page.getByRole("region", { name: "Query" }), width);
        const gridBox = await expectOnScreen(grid, width);
        expect(gridBox.y).toBeGreaterThanOrEqual(queryBox.y + queryBox.height);
        await expectTouchTargets(
          page.getByRole("searchbox", { name: "Search the results" }),
          width,
        );
        await expectNoSidewaysScroll(page);

        await page.getByRole("button", { name: "Chart", exact: true }).click();
        const chart = page.getByRole("img", {
          name: /^Bar chart of sum\(rejected\) by machine_id/,
        });
        await expect(chart).toBeVisible({ timeout: SAMPLE_TIMEOUT });
        const chartBox = await expectOnScreen(chart, width);
        expect(chartBox.height).toBeGreaterThanOrEqual(200);
        const chartPanel = page.getByRole("region", { name: "Chart" });
        await expectTouchTargets(chartPanel.getByRole("combobox"), width);
        await expectTouchTargets(chartPanel.getByRole("button"), width);
        await expectNoSidewaysScroll(page);
      });

      test("closes the sheet when a query starts from it, so the result is in view", async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.goto("/app/", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("status")).toHaveText(/^Engine ready/, {
          timeout: ENGINE_TIMEOUT,
        });

        const tables = page.getByRole("button", { name: "Tables" });
        await tables.click();
        const sheet = page.getByRole("dialog", { name: "Tables and queries" });
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser"),
          sheet.getByRole("button", { name: "Import files" }).tap({ position: { x: 36, y: 36 } }),
        ]);
        await chooser.setFiles({
          name: "readings.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("id,reading\n1,10\n2,12\n"),
        });
        const table = sheet.getByRole("treeitem", { name: /^readings/ });
        await expect(table).toBeVisible({ timeout: SAMPLE_TIMEOUT });
        await expect(
          table.getByRole("button", { name: "Convert readings to Parquet" }),
        ).toBeVisible();
        await expectTouchTargets(table.getByRole("button"), width);
        await table
          .getByRole("button", { name: "Show rows of readings" })
          .tap({ position: { x: 36, y: 36 } });

        await expect(sheet).toBeHidden();
        await expect(tables).toBeFocused();
        await expect(page.getByRole("grid", { name: "Results" })).toHaveAttribute(
          "aria-rowcount",
          "3",
          { timeout: SAMPLE_TIMEOUT },
        );
      });
    });
  }

  test.describe(`resizing the workbench (${colorScheme})`, () => {
    test("closes the sheet on widening and moves focus off the disappearing controls", async ({
      page,
    }) => {
      await page.setViewportSize(tablet);
      await page.goto("/app/");

      const tables = page.getByRole("button", { name: "Tables" });
      const sheet = page.getByRole("dialog", { name: "Tables and queries" });
      const sidebar = page.getByRole("complementary", { name: "Tables" });
      const workspace = page.getByRole("main", { name: "Workspace" });
      await tables.press("Enter");
      await expect(sheet.getByRole("button", { name: "Close" })).toBeFocused();

      await page.setViewportSize(desktop);
      await expect(sheet).toBeHidden();
      await expect(sidebar).toBeVisible();
      await expect(workspace).toBeFocused();
      await expect(workspace.getByRole("button", { name: "Run", exact: true })).toHaveCSS(
        "height",
        "28px",
      );

      await page.setViewportSize(tablet);
      await expect(tables).toHaveAttribute("aria-expanded", "false");
      await expect(sidebar).toBeHidden();

      await tables.focus();
      await page.setViewportSize(desktop);
      await expect(sidebar).toBeVisible();
      await expect(workspace).toBeFocused();
    });

    test("moves focus to Tables when narrowing hides the focused sidebar", async ({ page }) => {
      await page.setViewportSize(desktop);
      await page.goto("/app/");

      const queries = page.getByRole("region", { name: "Queries" });
      const history = queries.getByRole("button", { name: "History" });
      await history.focus();
      await expect(history).toBeFocused();

      await page.setViewportSize(tablet);
      await expect(queries).toBeHidden();
      await expect(page.getByRole("button", { name: "Tables" })).toBeFocused();
    });
  });
}
