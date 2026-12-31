// The exhibits of the Museum of Cursed Data. Each is two files in public/museum/, `<name>.csv` and its
// plaque, `<name>.json`, and appears on the page without editing it. Runs in Node, at build time.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { escapeHtml } from "../site/html.ts";

const museum = join(import.meta.dirname, "../../public/museum");

export interface Exhibit {
  title: string;
  /** The GitHub login of whoever is responsible. */
  artist: string;
  curse: string;
  moral: string;
  /** The SQL that lifts the curse, line by line. */
  cure: string[];
  /** The rows the cure returns, as text. */
  answer: (string | null)[][];
}

/** Every exhibit with its file's name and text, in the order of their names. */
export function readExhibits(): (Exhibit & { name: string; csv: string })[] {
  return readdirSync(museum)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const name = file.slice(0, -".json".length);
      const read = (extension: string) => readFileSync(join(museum, name + extension), "utf8");
      return { ...(JSON.parse(read(".json")) as Exhibit), name, csv: read(".csv") };
    });
}

/** How much of a file the page shows. */
const PREVIEW_LINES = 12;

function plaque({
  title,
  artist,
  curse,
  moral,
  cure,
  name,
  csv,
}: ReturnType<typeof readExhibits>[number]) {
  const lines = csv.trimEnd().split("\n");
  const preview = lines.slice(0, PREVIEW_LINES);
  if (lines.length > preview.length) preview.push("…");
  return `<h3>${escapeHtml(title)}</h3>
<p>Artist: <a href="https://github.com/${escapeHtml(artist)}">${escapeHtml(artist)}</a>. File: <a href="/museum/${name}.csv" download>${name}.csv</a>.</p>
<p>${escapeHtml(curse)}</p>
<pre><code>${escapeHtml(preview.join("\n"))}</code></pre>
<p>${escapeHtml(moral)}</p>
<pre><code class="language-sql">${escapeHtml(cure.join("\n"))}</code></pre>
<!--docs:open:Lift the curse of ${escapeHtml(title)}-->`;
}

/** Hangs every exhibit where the page says `<!--museum:exhibits-->`. */
export function fillMuseum(html: string): string {
  return html.replace("<!--museum:exhibits-->", () => readExhibits().map(plaque).join("\n\n"));
}
