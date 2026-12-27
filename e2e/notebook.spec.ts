import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;

const notebook = {
  format: "blinkql-workbook",
  version: 1,
  title: "November",
  intro: ["What each shop sold."],
  tables: [],
  queries: [
    {
      name: "Sales",
      sql: ["SELECT i % 3 AS shop, i AS total FROM (SELECT unnest(range(3000)) AS i)"],
    },
    {
      name: "By shop",
      text: ["Shop 2 leads."],
      sql: ["SELECT shop, sum(total)::INT AS total FROM Sales GROUP BY shop ORDER BY shop"],
      chart: { type: "bar", x: "shop", y: "total", aggregate: "sum" },
    },
    { name: "Best", sql: ['SELECT max(total) AS best FROM "By shop"'] },
  ],
};

async function openNotebook(page: Page, book: object = notebook) {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
  await page.locator('input[aria-label="Open workbook"]').setInputFiles({
    name: "november.blinkql",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(book)),
  });
}

test.describe("notebook", () => {
  test("opens a workbook with text, runs it top to bottom and saves it again", async ({ page }) => {
    await openNotebook(page);
    await expect(page.getByRole("textbox", { name: "Notebook title" })).toHaveValue("November");
    await expect(page.getByRole("textbox", { name: "Text before By shop" })).toHaveValue(
      "Shop 2 leads.",
    );

    await page.getByRole("button", { name: "Run all" }).click();
    await expect(page.getByText(/^Ran 3 queries in /)).toBeVisible();
    await expect(page.getByText(/^First 100 of 3,000 rows in /)).toBeVisible();
    const best = page.getByRole("region", { name: "Result of Best" });
    await expect(best.getByRole("cell")).toHaveText("1,500,500");

    await page.getByRole("button", { name: "Move Best up" }).click();
    await expect(page.getByText("Best is now 2 of 3.")).toBeAttached();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Commands" }).click();
    await page.getByRole("option", { name: "Save workbook" }).click();
    const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
    expect(saved).toMatchObject({ title: "November", intro: ["What each shop sold."] });
    expect(saved.queries.map(({ name }: { name: string }) => name)).toEqual([
      "Sales",
      "Best",
      "By shop",
    ]);
  });

  test("draws a query's chart and exports the whole notebook as one report", async ({
    page,
    context,
  }) => {
    await openNotebook(page);
    await page.getByRole("button", { name: "Run all" }).click();
    await expect(
      page.getByRole("img", { name: /^Bar chart of sum\(total\) by shop/ }),
    ).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export report" }).click();
    const html = await readFile(await (await download).path(), "utf8");

    const report = await context.newPage();
    await report.setContent(html);
    await expect(report.getByRole("heading", { level: 1 })).toHaveText("November");
    await expect(report.getByRole("heading", { level: 2 })).toHaveText([
      "Sales",
      "By shop",
      "Best",
    ]);
    await expect(report.getByText("Shop 2 leads.")).toBeVisible();
    await expect(report.getByText("Result: first 1,000 of 3,000 rows")).toBeVisible();
    const chart = report.getByRole("img", { name: /^Bar chart of sum\(total\) by shop/ });
    await expect(chart).toHaveJSProperty("naturalWidth", 1920);
    const { violations } = await new AxeBuilder({ page: report }).analyze();
    expect(violations).toEqual([]);
  });

  test("runs again on a file with another name and renamed columns", async ({ page }) => {
    const book = {
      ...notebook,
      tables: [{ name: "november", columns: { shop: "BIGINT", total: "BIGINT" } }],
      queries: [
        {
          name: "By shop",
          sql: ["SELECT shop, sum(total)::INT AS sold FROM november GROUP BY shop"],
        },
        { name: "Best", sql: ['SELECT max(sold) AS best FROM "By shop"'] },
      ],
    };
    await openNotebook(page, book);
    await page.getByLabel("Import files", { exact: true }).setInputFiles({
      name: "december.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("store,revenue\n1,40\n2,3"),
    });
    await expect(page.getByRole("button", { name: "Forget december" })).toBeVisible();
    await page.getByRole("button", { name: "Match a new file" }).click();
    const matching = page.getByRole("dialog", { name: "Re-run a workbook on a new file" });
    await matching.getByLabel("Table", { exact: true }).selectOption("december");
    await matching.getByLabel("shop", { exact: true }).selectOption("store");
    await matching.getByLabel("total", { exact: true }).selectOption("revenue");
    await matching.getByRole("button", { name: "Use these tables" }).click();
    await expect(matching).toBeHidden();

    await page.getByRole("button", { name: "Run all" }).click();
    await expect(page.getByText(/^Ran 2 queries in /)).toBeVisible();
    const best = page.getByRole("region", { name: "Result of Best" });
    await expect(best.getByRole("cell")).toHaveText("40");
    await expect(page.getByText(/^Out of date/)).toHaveCount(0);
  });

  test("has no accessibility violations, also on a phone", async ({ page, makeAxeBuilder }) => {
    await openNotebook(page);
    await page.getByRole("button", { name: "Run all" }).click();
    await expect(page.getByText(/^Ran 3 queries in /)).toBeVisible();
    expect((await makeAxeBuilder().analyze()).violations).toEqual([]);

    await page.setViewportSize({ width: 375, height: 740 });
    expect((await makeAxeBuilder().analyze()).violations).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});
