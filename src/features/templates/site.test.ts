import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { templates } from "./registry";
import { fillTemplates, type SiteTemplate, siteOrder, siteTemplates } from "./site.ts";

const template = (title: string, order?: number): SiteTemplate => ({
  title,
  order,
  group: "sales",
  docs: "\n<p>What it does.</p>\n",
});

// Relative to the repository root, where Vitest runs.
const landing = readFileSync("index.html", "utf8");
const docs = readFileSync("docs/templates/index.html", "utf8");

describe("the site's template lists", () => {
  it("read the same templates as the workbench's gallery", async () => {
    const titles = (await siteTemplates()).map(({ title }) => title);
    expect(titles.sort()).toEqual(templates.map(({ title }) => title).sort());
  });

  it("show every template exactly once on each page", async () => {
    const site = await siteTemplates();
    const items = [...fillTemplates(landing, site).matchAll(/<li>([^<]*)<\/li>/g)];
    const headings = [...fillTemplates(docs, site).matchAll(/<h3>([^<]*)<\/h3>/g)];
    for (const { title } of templates) {
      expect(
        items.filter(([, item]) => item === title),
        title,
      ).toHaveLength(1);
      expect(
        headings.filter(([, heading]) => heading === title),
        title,
      ).toHaveLength(1);
    }
    expect(headings).toHaveLength(templates.length);
  });

  it("keep a fixed order: numbered templates first, then the rest by title", () => {
    const sorted = [template("B"), template("Z", 2), template("A"), template("Y", 1)];
    expect(sorted.sort(siteOrder).map(({ title }) => title)).toEqual(["Y", "Z", "A", "B"]);
  });

  it("fill list items, docs sections and counts, escaping titles", () => {
    const two = [template("Profit & loss"), template("Returns")];
    expect(fillTemplates("<!--templates:list:sales-->", two)).toMatch(
      /^<li>Profit &amp; loss<\/li>\s+<li>Returns<\/li>$/,
    );
    expect(fillTemplates("<!--templates:docs:production+sales-->", two)).toBe(
      "<h3>Profit &amp; loss</h3>\n<p>What it does.</p>\n\n<h3>Returns</h3>\n<p>What it does.</p>",
    );
    expect(fillTemplates("All <!--templates:count:sales-->", two)).toBe("All two");
  });

  it("reject a placeholder for a group with no templates", () => {
    expect(() => fillTemplates("<!--templates:list:retail-->", [template("A")])).toThrow(
      "No templates for <!--templates:list:retail-->",
    );
  });
});
