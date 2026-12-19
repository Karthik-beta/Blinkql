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
        await expectNoSidewaysScroll(page);
        const { violations } = await makeAxeBuilder().analyze();
        expect(violations).toEqual([]);
      });

      test("opens the sheet by touch and restores focus when it closes", async ({
        page,
        makeAxeBuilder,
      }) => {
        // A full-page axe scan takes a while in Firefox.
        test.setTimeout(60_000);
        await page.goto("/app/");

        const open = page.getByRole("button", { name: "Tables" });
        await open.tap();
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
        const { violations } = await makeAxeBuilder().analyze();
        expect(violations).toEqual([]);

        await sheet.getByRole("button", { name: "Close" }).tap();
        await expect(sheet).toBeHidden();
        await expect(open).toBeFocused();

        await open.tap();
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

      test("loads sample data, runs a query and shows its result as a table and a chart", async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.goto("/app/");
        await expect(page.getByRole("status")).toHaveText(/^Engine ready/, {
          timeout: ENGINE_TIMEOUT,
        });

        await page.getByRole("button", { name: "Tables" }).click();
        const sheet = page.getByRole("dialog", { name: "Tables and queries" });
        await sheet.getByRole("button", { name: "Load sample data" }).click();
        const samples = page.getByRole("dialog", { name: "Load sample data" });
        await expectOnScreen(samples, width);
        await samples.getByRole("button", { name: /^Quality checks/ }).click();
        await expect(samples).toBeHidden({ timeout: SAMPLE_TIMEOUT });
        await expect(sheet.getByRole("treeitem", { name: /^quality_checks/ })).toBeVisible();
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
        await expectNoSidewaysScroll(page);

        await page.getByRole("button", { name: "Chart", exact: true }).click();
        const chart = page.getByRole("img", {
          name: /^Bar chart of sum\(rejected\) by machine_id/,
        });
        await expect(chart).toBeVisible({ timeout: SAMPLE_TIMEOUT });
        await expectOnScreen(chart, width);
        await expectOnScreen(page.getByLabel("Chart type"), width);
        await expectNoSidewaysScroll(page);
      });

      test("closes the sheet when a query starts from it, so the result is in view", async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.goto("/app/");
        await expect(page.getByRole("status")).toHaveText(/^Engine ready/, {
          timeout: ENGINE_TIMEOUT,
        });

        const tables = page.getByRole("button", { name: "Tables" });
        await tables.click();
        const sheet = page.getByRole("dialog", { name: "Tables and queries" });
        await sheet.getByRole("button", { name: "Load sample data" }).click();
        const samples = page.getByRole("dialog", { name: "Load sample data" });
        await samples.getByRole("button", { name: /^Plants/ }).click();
        await expect(samples).toBeHidden({ timeout: SAMPLE_TIMEOUT });
        await sheet.getByRole("button", { name: "Show rows of plants" }).click();

        await expect(sheet).toBeHidden();
        await expect(tables).toBeFocused();
        await expect(page.getByRole("grid", { name: "Results" })).toBeVisible({
          timeout: SAMPLE_TIMEOUT,
        });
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
