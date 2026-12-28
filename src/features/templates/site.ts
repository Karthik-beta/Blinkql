// Fills the template lists on the landing page and the docs templates page, at build time and in the
// dev server, from the `site` export of each file in ./library. A new template appears on both pages
// without editing either. Runs in Node, not in the browser, and Node loads the library files as they
// are, so they can import only types.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { escapeHtml } from "../../site/html.ts";

/** Where the site lists a template, and what the docs say about it. The app's bundle leaves it out. */
export type TemplateSite = {
  /** The section of the docs page. The landing page lists workforce templates under Production. */
  group: "sales" | "data-quality" | "logistics" | "workforce" | "production";
  /** Its place in the group. Templates without one come last, by title. */
  order?: number;
  /** The HTML under its heading on the docs page: a paragraph, then a table of its fields. */
  docs: string;
};

export type SiteTemplate = TemplateSite & { title: string };

const library = join(import.meta.dirname, "library");

/** Sorts templates into the order the site lists them in, whatever order their files are read in. */
export function siteOrder(a: SiteTemplate, b: SiteTemplate): number {
  return (
    (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) ||
    a.title.localeCompare(b.title, "en")
  );
}

/** Every template in ./library, in the site's order. */
export async function siteTemplates(): Promise<SiteTemplate[]> {
  const files = readdirSync(library).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const templates = await Promise.all(
    files.map(async (file) => {
      const path = join(library, file);
      // The query makes the dev server read a file again after it changes. Vitest picks a file's
      // loader by how its address ends, hence the last part.
      const url = `${pathToFileURL(path)}?t=${statSync(path).mtimeMs}&lang.ts`;
      const module: { default?: { title: string }; site?: TemplateSite } = await import(url);
      if (!module.default || !module.site) {
        throw new Error(`${file} must export its template as the default, and \`site\``);
      }
      return { ...module.site, title: module.default.title };
    }),
  );
  return templates.sort(siteOrder);
}

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/**
 * Fills a page's placeholders. Each names one or more groups, joined by "+":
 * `<!--templates:list:…-->` list items, `<!--templates:docs:…-->` docs sections, and
 * `<!--templates:count:…-->` how many there are, in words.
 */
export function fillTemplates(html: string, templates: readonly SiteTemplate[]): string {
  return html.replace(
    /<!--templates:(list|docs|count):([\w+-]+)-->/g,
    (placeholder, kind: string, names: string) => {
      const groups = names.split("+");
      const listed = templates.filter(({ group }) => groups.includes(group));
      if (listed.length === 0) throw new Error(`No templates for ${placeholder}`);
      if (kind === "count") return NUMBERS[listed.length] ?? String(listed.length);
      if (kind === "list") {
        return listed.map(({ title }) => `<li>${escapeHtml(title)}</li>`).join("\n              ");
      }
      return listed
        .map(({ title, docs }) => `<h3>${escapeHtml(title)}</h3>\n${docs.trim()}`)
        .join("\n\n");
    },
  );
}
