// Fills the landing page's <!--landing:…--> placeholders, the <!--site:…--> ones for the chrome it
// shares with the docs, and the <!--templates:…--> lists, at build time (and in the dev server).
// Imported by vite.config.ts, so it runs in Node: no DOM here.
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { fillTemplates, siteTemplates } from "../features/templates/site.ts";
import { renderFooter, renderHeader, siteHeadTags, wordmarkSvgUrl } from "../site/chrome.ts";
import { renderContributors, renderGrid, renderSql, shortVersion } from "./render.ts";
import { sampleOrderCount, sampleQuery } from "./sample.ts";

/** The released version, from package.json, which the release tooling bumps. */
function packageVersion(): string {
  const pkg: { version: string } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  return pkg.version;
}

/** Kept by `pnpm credits`. */
function contributors(): string[] {
  return Object.keys(
    JSON.parse(readFileSync(new URL("../site/contributors.json", import.meta.url), "utf8")),
  );
}

function fragments(): Record<string, string> {
  const version = packageVersion();
  return {
    "site:head": siteHeadTags,
    "site:header": renderHeader(readFileSync(wordmarkSvgUrl, "utf8"), "outside"),
    "site:footer": renderFooter(),
    "landing:sql": renderSql(),
    "landing:grid": renderGrid(),
    "landing:contributors": renderContributors(contributors()),
    "landing:version": shortVersion(version),
    "landing:software-version": version,
    "landing:row-count": String(sampleQuery.rowCount),
    "landing:elapsed-ms": String(sampleQuery.elapsedMs),
    "landing:query-tab": sampleQuery.tab,
    "landing:order-count": sampleOrderCount.toLocaleString("en-GB"),
  };
}

export function landingPage(): Plugin {
  return {
    name: "blinkql:landing-page",
    transformIndexHtml: {
      order: "post",
      async handler(html, ctx) {
        // Only the landing page (index.html at the root), not the workbench in app/.
        if (!/^\/?index\.html$/.test(ctx.path.replace(/^\//, ""))) return html;

        const values = fragments();
        const page = fillTemplates(html, await siteTemplates());
        return page.replace(/<!--((?:landing|site):[\w-]+)-->/g, (placeholder, key: string) => {
          const value = values[key];
          if (value === undefined) throw new Error(`Unknown placeholder ${placeholder}`);
          return value;
        });
      },
    },
  };
}
