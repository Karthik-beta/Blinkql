// @vitest-environment node
// Runs the site's games in Node's DuckDB: every curse can be lifted, and the mystery has one culprit.
import { readdirSync, readFileSync } from "node:fs";
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { substituteParams } from "@/features/editor/params";
import { decodeShareLink } from "@/features/share/share-link";
import { wordmarkSvgUrl } from "@/site/chrome";
import { fillMuseum, readExhibits } from "./museum";
import { docsPages } from "./pages";
import { renderDocsPage } from "./render";

let connection: DuckDBConnection;
beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
});
afterAll(() => connection.closeSync());

/** Runs SQL that reads the site's files on this checkout's copies. */
async function rows(sql: string) {
  const local = sql.replaceAll("https://blinkql.karthik.nz/", "public/");
  return (await connection.runAndReadAll(local))
    .getRowsJson()
    .map((row) => row.map((value) => (value === null ? null : String(value))));
}

/** The SQL that each "open" link on a page puts in the workbench, by the link's text. */
function openLinks(slug: string): Map<string, string> {
  const html = renderDocsPage({
    page: docsPages.find((page) => page.slug === slug),
    fragment: fillMuseum(readFileSync(`docs/${slug}/index.html`, "utf8")),
    wordmarkSvg: readFileSync(wordmarkSvgUrl, "utf8"),
  });
  const links = html.matchAll(/<a href="\/app\/(#share=[^"]+)">([^<]+)<\/a>/g);
  return new Map(
    [...links].map(([, hash = "", text = ""]) => [text, decodeShareLink(hash)?.sql ?? ""]),
  );
}

describe("the museum", () => {
  const exhibits = readExhibits();

  it("has a plaque for every file", () => {
    const files = readdirSync("public/museum").sort();
    expect(files).toEqual(exhibits.flatMap(({ name }) => [`${name}.csv`, `${name}.json`]));
  });

  it.each(exhibits)("$name: the cure on the page lifts the curse", async (exhibit) => {
    const { name, title, artist, curse, moral, cure, answer, csv } = exhibit;
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    for (const text of [title, artist, curse, moral]) expect(text).toMatch(/\S/);
    expect(csv.length).toBeLessThan(100_000);
    expect(openLinks("museum").get(`Lift the curse of ${title}`)).toBe(cure.join("\n"));
    expect(await rows(cure.join("\n"))).toEqual(answer);
  });
});

describe("the mystery", () => {
  const links = openLinks("mystery");
  const suspects = "'public/mystery/suspects.csv'";
  const present = `SELECT badge FROM 'public/mystery/door_log.csv'
    WHERE seen_at <= TIMESTAMP '2026-10-31 02:17:00'
    GROUP BY badge HAVING arg_max(direction, seen_at) = 'in'`;

  it("opens each piece of evidence", async () => {
    for (const [link, count] of [
      ["Meet the suspects", 8],
      ["Read the door log", 21],
      ["Read the query log", 14],
    ] as const) {
      expect(await rows(links.get(link) ?? ""), link).toHaveLength(count);
    }
  });

  it("needs both hints: several people were there, and several share the habit", async () => {
    const habit = `SELECT DISTINCT login FROM 'public/mystery/query_log.csv'
      WHERE statement LIKE '%;;' AND login != 'shared'`;
    expect((await rows(present)).length).toBeGreaterThan(1);
    expect((await rows(habit)).length).toBeGreaterThan(1);

    const culprits = await rows(`SELECT name FROM ${suspects}
      WHERE badge IN (${present}) AND lower(split_part(name, ' ', 1)) IN (${habit})`);
    expect(culprits).toHaveLength(1);

    const verdict = links.get("Name the culprit") ?? "";
    for (const [name] of await rows(`SELECT name FROM ${suspects}`)) {
      const [[answer] = []] = await rows(substituteParams(verdict, { suspect: ` ${name} ` }));
      expect(answer, String(name)).toMatch(name === culprits[0]?.[0] ? /^Guilty/ : /^Innocent/);
    }
  });
});
