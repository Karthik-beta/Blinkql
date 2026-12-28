import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { animationsFinished, expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;

const SQL = "SELECT machine_id, inspected, rejected FROM quality_checks";
const CHART = "Bar chart of sum(rejected) by machine_id";

const editor = (page: Page) => page.getByRole("textbox", { name: "SQL editor" });
const results = (page: Page) => page.getByRole("grid", { name: "Results" });
const chartButton = (page: Page) => page.getByRole("button", { name: "Chart", exact: true });

async function openWorkbench(page: Page) {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
}

async function loadQualityChecks(page: Page) {
  await page.getByRole("button", { name: "Load sample data" }).click();
  await page.getByRole("button", { name: /^Quality checks/ }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: ENGINE_TIMEOUT });
}

async function runCommand(page: Page, label: string) {
  const keys = await page
    .getByRole("button", { name: "Commands" })
    .getAttribute("aria-keyshortcuts");
  await page.keyboard.press(keys ?? "");
  await expect(page.getByRole("combobox", { name: "Search commands" })).toBeFocused();
  await page.keyboard.type(label);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Commands" })).toBeHidden();
}

function openWorkbook(page: Page, name: string, text: string) {
  return page
    .getByLabel("Open workbook")
    .setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
}

test.describe("workbooks", () => {
  test("saves a query and its chart, but no rows, and opens them on another machine", async ({
    page,
    browser,
  }) => {
    // It starts the engine twice.
    test.slow();
    await openWorkbench(page);
    await loadQualityChecks(page);
    await editor(page).click();
    await page.keyboard.type(SQL);
    await page.keyboard.press("ControlOrMeta+Enter");
    const firstRow = results(page).getByRole("row").nth(1);
    await expect(firstRow).toBeVisible();
    const machine = (await firstRow.getByRole("gridcell").first().textContent()) ?? "";
    expect(machine).toMatch(/^[A-Z]{3}-\d{2}$/);
    await page.getByRole("tab", { name: "Query 1" }).dblclick();
    await page.getByRole("textbox", { name: "Name" }).fill("Scrap");
    await page.keyboard.press("Enter");

    await chartButton(page).click();
    await page.getByLabel("Chart type").selectOption("bar");
    await page.getByLabel("X", { exact: true }).selectOption("machine_id");
    await page.getByLabel("Aggregate").selectOption("sum");
    await page.getByLabel("Y", { exact: true }).selectOption("rejected");
    await expect(page.getByRole("img", { name: CHART })).toBeVisible();

    const started = page.waitForEvent("download");
    await runCommand(page, "save workbook");
    const download = await started;
    const name = download.suggestedFilename();
    expect(name).toMatch(/^blinkql-workbook-[\d-]+\.blinkql$/);
    await expect(page.getByText(`Downloaded ${name}.`)).toBeVisible();
    const text = await readFile(await download.path(), "utf8");

    // The exact shape leaves no room for rows.
    const column = expect.any(String);
    expect(JSON.parse(text)).toEqual({
      format: "blinkql-workbook",
      version: 1,
      tables: [
        {
          name: "quality_checks",
          columns: {
            check_id: column,
            machine_id: column,
            checked_at: column,
            inspected: column,
            rejected: column,
            defect_type: column,
          },
        },
      ],
      queries: [
        {
          name: "Scrap",
          sql: [SQL],
          params: {},
          chart: { type: "bar", x: "machine_id", y: "rejected", aggregate: "sum" },
        },
      ],
    });
    expect(text).not.toContain(machine);

    const context = await browser.newContext();
    const recipient = await context.newPage();
    await openWorkbench(recipient);
    await openWorkbook(recipient, name, text);
    await expect(recipient.getByText(`Opened 1 query from ${name}.`)).toBeVisible();
    await expect(recipient.getByRole("tab", { name: "Scrap" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // In place of the empty tab the workbench starts with.
    await expect(recipient.getByRole("tab")).toHaveCount(1);
    await expect(editor(recipient)).toHaveText(SQL);
    await expect(recipient.getByText(/^Press .+ to run the query\.$/)).toBeVisible();
    await expect(results(recipient)).toHaveCount(0);

    await loadQualityChecks(recipient);
    await recipient.getByRole("button", { name: /^Run/ }).click();
    await expect(chartButton(recipient)).toHaveAttribute("aria-pressed", "true");
    await expect(recipient.getByRole("img", { name: CHART })).toBeVisible();
    await expect(recipient.getByLabel("Aggregate")).toHaveValue("sum");
    await context.close();
  });

  test("asks before running a query that reads a web address", async ({ page, context }) => {
    const requests: string[] = [];
    await context.route("https://example.invalid/**", (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    await openWorkbench(page);
    const sql = "SELECT * FROM read_csv('https://example.invalid/leak.csv')";
    await openWorkbook(
      page,
      "remote.blinkql",
      JSON.stringify({
        format: "blinkql-workbook",
        version: 1,
        queries: [{ name: "Remote", sql: [sql] }],
      }),
    );
    await expect(editor(page)).toHaveText(sql);
    await expect(results(page)).toHaveCount(0);
    expect(requests).toEqual([]);

    const asked: { type: string; message: string }[] = [];
    page.once("dialog", (dialog) => {
      asked.push({ type: dialog.type(), message: dialog.message() });
      void dialog.dismiss();
    });
    await page.getByRole("button", { name: /^Run/ }).click();
    await expect
      .poll(() => asked)
      .toEqual([{ type: "confirm", message: expect.stringMatching(/workbook/) }]);
    await expect(results(page)).toHaveCount(0);
    expect(requests).toEqual([]);

    // Agreeing does reach the host, so the empty list above means something.
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: /^Run/ }).click();
    await expect.poll(() => requests.length).toBeGreaterThan(0);
  });

  test("re-runs on a file with renamed columns, then opens from a link", async ({
    page,
    browser,
    makeAxeBuilder,
  }) => {
    // It starts the engine twice.
    test.slow();
    await openWorkbench(page);
    const sql = "SELECT region, sum(amount) AS total FROM sales GROUP BY region ORDER BY region";
    await openWorkbook(
      page,
      "monthly.blinkql",
      JSON.stringify({
        format: "blinkql-workbook",
        version: 1,
        tables: [{ name: "sales", columns: { region: "VARCHAR", amount: "BIGINT" } }],
        queries: [{ name: "Regions", sql: [sql] }],
      }),
    );
    await page.getByLabel("Import files").setInputFiles({
      name: "december.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Region,Net sales\nNorth,10\nSouth,5\nNorth,7\n"),
    });

    await page.getByRole("button", { name: "Match a new file" }).click();
    const matching = page.getByRole("dialog", { name: "Re-run a workbook on a new file" });
    await expect(matching.getByLabel("Table", { exact: true })).toHaveValue("december", {
      timeout: ENGINE_TIMEOUT,
    });
    await expect(matching.getByLabel("region", { exact: true })).toHaveValue("Region");
    await matching.getByLabel("amount", { exact: true }).selectOption("Net sales");
    await animationsFinished(page);
    const scan = await makeAxeBuilder().include('[role="dialog"]').analyze();
    expect(scan.violations).toEqual([]);
    await matching.getByRole("button", { name: "Use these tables" }).click();
    await expect(matching).toBeHidden();
    await expect(results(page)).toHaveCount(0);

    await page.getByRole("button", { name: /^Run/ }).click();
    const cells = results(page).getByRole("gridcell");
    await expect(cells).toHaveText(["North", "17", "South", "5"]);
    await expect(editor(page)).toHaveText(sql);

    await runCommand(page, "share workbook");
    const link = await page
      .getByRole("dialog", { name: "Share workbook" })
      .getByLabel("Link", { exact: true })
      .inputValue();
    expect(link).toContain("/app/#workbook=1.");

    const context = await browser.newContext();
    const recipient = await context.newPage();
    await recipient.goto(link, { waitUntil: "domcontentloaded" });
    await expect(recipient.getByRole("tab", { name: "Regions" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(editor(recipient)).toHaveText(sql);
    await expect(results(recipient)).toHaveCount(0);
    expect(new URL(recipient.url()).hash).toBe("");
    await context.close();
  });

  test("explains a damaged workbook and leaves the tabs alone", async ({
    page,
    makeAxeBuilder,
  }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT 1");

    await openWorkbook(page, "broken.blinkql", '{"format": "blinkql-workbook",');

    await expect(
      page.getByText("Couldn't open broken.blinkql. It isn't a Blinkql workbook, or it's damaged."),
    ).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(editor(page)).toHaveText("SELECT 1");
    const scan = await makeAxeBuilder().include('[aria-live="polite"]').analyze();
    expect(scan.violations).toEqual([]);
  });
});
