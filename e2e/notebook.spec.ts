import { readFile } from "node:fs/promises";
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
    },
    { name: "Best", sql: ['SELECT max(total) AS best FROM "By shop"'] },
  ],
};

async function openNotebook(page: Page) {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
  await page.locator('input[aria-label="Open workbook"]').setInputFiles({
    name: "november.blinkql",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(notebook)),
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
    await page.keyboard.press("ControlOrMeta+K");
    await page.getByRole("option", { name: "Save workbook" }).click();
    const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
    expect(saved).toMatchObject({ title: "November", intro: ["What each shop sold."] });
    expect(saved.queries.map(({ name }: { name: string }) => name)).toEqual([
      "Sales",
      "Best",
      "By shop",
    ]);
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
