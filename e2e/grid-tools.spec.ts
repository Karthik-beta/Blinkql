import type { Page } from "@playwright/test";
import { animationsFinished, expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;
// Two million rows arrive in about 1,000 batches; WebKit on Windows takes a timer tick per batch.
const BIG_RESULT_TIMEOUT = 60_000;

const READINGS =
  "SELECT range AS id, 'M' || (range % 4) AS machine, DATE '2026-01-01' + CAST(range AS INTEGER) AS day FROM range(20)";
const OPTIONS_RESULT = "SELECT 1 AS id";

const grid = (page: Page) => page.getByRole("grid", { name: "Results" });
const header = (page: Page, name: string) => grid(page).getByRole("columnheader", { name });
const chips = (page: Page) =>
  page.getByRole("list", { name: "Sort and filters" }).getByRole("listitem");
const firstRow = (page: Page) => grid(page).getByRole("row").nth(1);

async function runSql(page: Page, sql: string) {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
  await page.getByRole("textbox", { name: "SQL editor" }).click();
  await page.keyboard.type(sql);
  await page.keyboard.press("ControlOrMeta+Enter");
}

test.describe("Sorting, filtering and searching results", () => {
  test("opens the column options with a mouse or keyboard", async ({ page }) => {
    await runSql(page, OPTIONS_RESULT);
    const column = header(page, "id");
    const options = column.getByRole("button", { name: "Column options for id" });
    await expect(options).toHaveCSS("opacity", "0");
    await expect(options).toHaveCSS("width", "24px");
    await expect(options).toHaveCSS("height", "24px");
    await column.hover();
    await expect(options).toHaveCSS("opacity", "1");
    await options.click();
    const menu = page.getByRole("menu", { name: "id column" });
    await expect(menu.getByRole("menuitem", { name: "Sort ascending" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Filter…" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Column statistics" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(options).toBeFocused();
    await expect(column).not.toHaveAttribute("aria-sort");

    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await expect(grid(page)).toBeFocused();
    await expect(options).toHaveCSS("opacity", "1");
    await page.keyboard.press("F2");
    await expect(options).toBeFocused();
    await page.keyboard.press("Space");
    await expect(menu.getByRole("menuitem", { name: "Sort ascending" })).toBeFocused();
  });

  test("sorts by a header, filters and searches the whole result, then clears", async ({
    page,
  }) => {
    await runSql(page, READINGS);
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "21");

    await header(page, "id").getByText("id").click();
    await header(page, "id").getByText("id").click();
    await expect(header(page, "id")).toHaveAttribute("aria-sort", "descending");
    await expect(firstRow(page)).toHaveText(/^19M3/);
    await expect(chips(page)).toHaveText(["Sorted by id, descending"]);

    // By keyboard: the menu of the active column, from its header.
    // Beside its name, which would sort it.
    await header(page, "machine").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("Alt+ArrowDown");
    await page.getByRole("menuitem", { name: "Filter…" }).click();
    const filter = page.getByRole("dialog", { name: "Filter machine" });
    await filter.getByRole("combobox").selectOption("equals");
    await filter.getByRole("textbox", { name: "Value" }).fill("M2");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "6");
    await expect(firstRow(page)).toHaveText(/^18M2/);

    await page.getByRole("searchbox", { name: "Search the results" }).fill("2026-01-03");
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "2");
    await expect(chips(page)).toHaveCount(3);

    // Running the same query again keeps them.
    await page.getByRole("textbox", { name: "SQL editor" }).click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByRole("region", { name: "Query" }).getByText(/^1 row in /)).toBeVisible();
    await expect(chips(page)).toHaveCount(3);

    await page.getByRole("button", { name: "Copy as SQL" }).click();
    await expect(page.getByRole("textbox", { name: "SQL editor" })).toContainText(
      `ORDER BY "id" DESC`,
    );

    await page.getByRole("button", { name: "Clear all", exact: true }).click();
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "21");
    await expect(chips(page)).toHaveCount(0);
    await expect(header(page, "id")).not.toHaveAttribute("aria-sort");
  });

  test("shows a column's statistics and filters on a common value", async ({ page }) => {
    await runSql(page, READINGS);
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "21");
    await header(page, "machine").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Column statistics" }).click();
    const stats = page.getByRole("dialog", { name: "Statistics for machine" });
    await expect(stats.getByRole("definition")).toHaveText(["20", "0", "4"]);
    await stats.getByRole("button", { name: /^Filter on M1\W+5 rows$/ }).click();
    await expect(stats).toBeHidden();
    await expect(chips(page)).toHaveText(["machine is “M1”"]);
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "6");

    await header(page, "day").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Column statistics" }).click();
    const days = page.getByRole("dialog", { name: "Statistics for day" });
    await expect(days.getByRole("definition")).toHaveText([
      "5",
      "0",
      "5",
      "2026-01-02",
      "2026-01-18",
    ]);
    await expect(days.getByRole("table", { name: "Histogram of day" })).toBeAttached();
  });

  test("cleans up a column with steps added to the SQL", async ({ page, makeAxeBuilder }) => {
    await runSql(page, "SELECT * FROM (VALUES (' Ann ', '5'), ('Bob', 'n/a')) AS t(name, qty)");
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "3");
    const editor = page.getByRole("textbox", { name: "SQL editor" });

    await header(page, "name").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Clean up…" }).click();
    const name = page.getByRole("dialog", { name: "Clean up name" });
    await expect(name.getByRole("status")).toHaveText("1 of 2 rows will change.");
    await animationsFinished(page);
    const scan = await makeAxeBuilder().include('[role="dialog"]').analyze();
    expect(scan.violations).toEqual([]);
    await name.getByRole("button", { name: "Add step" }).click();
    await expect(name).toBeHidden();
    await expect(editor).toContainText("-- Trim spaces: name");
    await expect(firstRow(page)).toHaveText(/^Ann5$/);

    await header(page, "qty").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Clean up…" }).click();
    const qty = page.getByRole("dialog", { name: "Clean up qty" });
    await qty.getByLabel("What to do").selectOption("type");
    await expect(qty.getByRole("status")).toHaveText(
      "1 of 2 rows can't be converted and will become NULL, such as “n/a”.",
    );
    await qty.getByRole("button", { name: "Add step" }).click();
    await expect(editor).toContainText("SELECT * FROM step_2");
    await expect(grid(page).getByRole("row").nth(2)).toHaveText(/^BobNULL$/);
  });

  test("sorts two million rows without blocking the page", async ({
    page,
    longWorkDuringQueries,
  }) => {
    await runSql(page, "SELECT range AS n FROM range(2000000)");
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "2000001", {
      timeout: BIG_RESULT_TIMEOUT,
    });
    await header(page, "n").getByText("n", { exact: true }).click();
    await header(page, "n").getByText("n", { exact: true }).click();
    await expect(firstRow(page)).toHaveText("1,999,999", { timeout: BIG_RESULT_TIMEOUT });
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "2000001", {
      timeout: BIG_RESULT_TIMEOUT,
    });
    expect(await longWorkDuringQueries()).toEqual([]);
  });
});

test.describe("Column options on a touchscreen", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

  test("shows the column options before any interaction and opens them with a tap", async ({
    page,
  }) => {
    await runSql(page, OPTIONS_RESULT);
    const column = header(page, "id");
    const options = column.getByRole("button", { name: "Column options for id" });
    await expect(options).toHaveCSS("opacity", "1");
    const target = await options.evaluate((button) => {
      const { left, top, width, height } = button.getBoundingClientRect();
      const corners = [
        [left + 0.5, top + 0.5],
        [left + 43.5, top + 0.5],
        [left + 0.5, top + 43.5],
        [left + 43.5, top + 43.5],
      ] as const;
      return {
        width,
        height,
        hitsCorners: corners.every(([x, y]) => button.contains(document.elementFromPoint(x, y))),
      };
    });
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.hitsCorners).toBe(true);

    // This corner is beyond the desktop button's hit area.
    await options.tap({ position: { x: 42, y: 42 } });
    const menu = page.getByRole("menu", { name: "id column" });
    await expect(menu.getByRole("menuitem", { name: "Filter…" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(options).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(grid(page)).toBeFocused();
    const width = await column.evaluate((element) => element.getBoundingClientRect().width);
    await page.keyboard.press("Alt+ArrowRight");
    await expect
      .poll(() => column.evaluate((element) => element.getBoundingClientRect().width))
      .toBeGreaterThan(width);
  });
});
