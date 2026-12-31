// The docs pages, in reading order: the one source of their order, titles and descriptions (each
// page's meta description and lede). Each page's body is docs/<slug>/index.html, an HTML fragment
// that the build wraps into a full page (./vite-plugin.ts).

export type DocsSection = "Guides" | "Reference" | "Play";

export interface DocsPage {
  slug: string;
  title: string;
  description: string;
  section: DocsSection;
}

export const docsSections: readonly DocsSection[] = ["Guides", "Reference", "Play"];

/** The docs home at /docs/ (docs/index.html), which lists every page below. */
export const docsHome = {
  title: "Docs",
  description:
    "Learn to open your files in Blinkql, query them in SQL, and share what you find, all in your browser.",
};

export const docsPages: readonly DocsPage[] = [
  {
    section: "Guides",
    slug: "get-started",
    title: "Get started",
    description: "Open the workbench, load sample data or your own file, and run your first query.",
  },
  {
    section: "Guides",
    slug: "open-files",
    title: "Open files",
    description:
      "Open CSV, TSV, Excel, Parquet and JSON files and DuckDB and SQLite databases from your computer or a web address, and keep them between visits.",
  },
  {
    section: "Guides",
    slug: "write-queries",
    title: "Write queries",
    description:
      "Write SQL with autocomplete in several query tabs, fill in parameters, format and run it, fix errors and find past queries.",
  },
  {
    section: "Guides",
    slug: "explore-results",
    title: "Explore results",
    description:
      "Sort, filter and search a result, clean up messy columns, summarise or combine tables without writing SQL, and chart what a query returns.",
  },
  {
    section: "Guides",
    slug: "templates",
    title: "Analysis templates",
    description:
      "Run ready-made analyses such as revenue by month, conversion funnels, subscription churn, two-file reconciliation and on-time delivery on sample data or your own files.",
  },
  {
    section: "Guides",
    slug: "notebooks",
    title: "Notebooks",
    description:
      "Put your queries on one page with text, charts and results, build each step on the one before, and export it all as one report.",
  },
  {
    section: "Guides",
    slug: "share-and-export",
    title: "Share and export",
    description:
      "Export results to CSV, Parquet, Excel or JSON, save an analysis as an HTML report, share a query as a link, and save your queries as a workbook.",
  },
  {
    section: "Reference",
    slug: "keyboard-shortcuts",
    title: "Keyboard shortcuts",
    description: "Every keyboard shortcut in the workbench, grouped by where it works.",
  },
  {
    section: "Reference",
    slug: "privacy-and-storage",
    title: "Privacy and storage",
    description:
      "What stays on your computer, what the browser keeps between visits, and how to remove it.",
  },
  {
    section: "Reference",
    slug: "browser-support",
    title: "Browser support and limits",
    description:
      "Which browsers Blinkql supports, how large a file it handles, and what to do when something doesn't work.",
  },
  {
    section: "Reference",
    slug: "trust",
    title: "Trust",
    description:
      "What Blinkql claims about privacy, security and quality, the evidence for each claim and how to check it yourself.",
  },
  {
    section: "Play",
    slug: "museum",
    title: "The Museum of Cursed Data",
    description:
      "The worst files we could make, each with a plaque and the query that lifts its curse. Bring your own.",
  },
  {
    section: "Play",
    slug: "mystery",
    title: "Who dropped the cakes?",
    description:
      "A small murder mystery with no murder: a table is gone, three files hold the evidence, and SQL finds the culprit.",
  },
];

/** The page's address on the site, such as /docs/get-started/. */
export function docsPath(page: DocsPage | undefined): string {
  return page ? `/docs/${page.slug}/` : "/docs/";
}
