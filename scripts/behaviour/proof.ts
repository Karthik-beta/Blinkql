// Proves the behaviour check in CI, on a manual run: main against main gives no change twice, three
// planted faults are caught, and a newer DuckDB-Wasm from npm is compared, or reported as not
// comparable. Every build starts from --base-ref.
//
//   node scripts/behaviour/proof.ts [--base-ref origin/main]
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { allCases } from "./cases.ts";
import { compare, markdown, problems, type Result } from "./compare.ts";
import { answersOf, build, checkout, keep } from "./run.ts";

/** A fault put into main's source, and the field that must show it. */
const FAULTS = [
  {
    name: "wrong type",
    file: "src/engine/engine.ts",
    from: '"SET errors_as_json = true"',
    to: '"SET errors_as_json = true; SET integer_division = true"',
    field: "types",
  },
  {
    name: "export bug",
    file: "src/engine/engine.ts",
    from: 'csv: "FORMAT csv"',
    to: `csv: "FORMAT csv, NULLSTR 'NULL'"`,
    field: "csv",
  },
  {
    name: "read/write mistake",
    file: "src/features/share/loaded-tables-only.ts",
    from: "return !parsed.error && onlyTables(parsed);",
    to: "return parsed.error || onlyTables(parsed);",
    field: "asks",
  },
];

function replace(path: string, from: string | RegExp, to: string): void {
  const text = readFileSync(path, "utf8");
  const changed = text.replace(from, () => to);
  if (changed === text) throw new Error(`Nothing to replace in ${path}: the proof is out of date`);
  writeFileSync(path, changed);
}

/** Points main's extension list at the newer engine, so that it can start at all. */
async function useNewerDuckdb(folder: string): Promise<string> {
  execSync("pnpm add @duckdb/duckdb-wasm@latest", { cwd: folder, stdio: "inherit" });
  const require = createRequire(join(folder, "package.json"));
  const dist = join(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs"), "..");
  const duckdb = require(join(dist, "duckdb-node-blocking.cjs"));
  const bundle = (name: string) => ({
    mainModule: join(dist, `duckdb-${name}.wasm`),
    mainWorker: join(dist, `duckdb-node-${name}.worker.cjs`),
  });
  const db = await duckdb.createDuckDB(
    { mvp: bundle("mvp"), eh: bundle("eh") },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  const version: string = db.getVersion();

  const file = join(folder, "src/engine/extensions.ts");
  // The same DuckDB inside means the same extensions.
  if (readFileSync(file, "utf8").includes(`extensionsVersion = "${version}"`)) return version;
  replace(file, /extensionsVersion = "[^"]+"/, `extensionsVersion = "${version}"`);
  for (const [, path = "", old = ""] of readFileSync(file, "utf8").matchAll(
    /"(wasm_\w+\/\w+\.duckdb_extension\.wasm)":\s*"([0-9a-f]{64})"/g,
  )) {
    const response = await fetch(`https://extensions.duckdb.org/${version}/${path}`);
    if (!response.ok) throw new Error(`${response.status} for ${path} of DuckDB ${version}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    replace(file, old, createHash("sha256").update(bytes).digest("hex"));
  }
  return version;
}

const { values } = parseArgs({
  options: { "base-ref": { type: "string", default: "origin/main" } },
});
const say = (text: string) => {
  process.stdout.write(`${text}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};
const cases = await allCases();
const main = checkout(values["base-ref"], "base");
build(main);
const browser = await chromium.launch();
const answer = () => answersOf(browser, main, 5310, cases);
const unfaulted = await answer();
let failures = 0;
const verdict = (name: string, passed: boolean, detail: string) => {
  say(`- ${passed ? "PASS" : "FAIL"} ${name}: ${detail}`);
  if (!passed) failures++;
};
say(`## Proof of the behaviour check, ${cases.length} queries`);

let previous = unfaulted;
for (const round of [1, 2]) {
  const next = await answer();
  const result = compare(cases, previous, next);
  keep(`main-${round}`, result, previous, next);
  const found = problems(cases, next, result, []);
  const clean = result.changes.length + found.length === 0;
  verdict(`main against main, round ${round}`, clean, `${result.changes.length} changes`);
  if (!clean) say(markdown(result, found));
  previous = next;
}

/** Builds main with something changed, and compares it with main as it is. */
async function against(name: string, change: (folder: string) => Promise<void> | void) {
  const folder = checkout(values["base-ref"], "changed");
  await change(folder);
  build(folder);
  const head = await answersOf(browser, folder, 5311, cases);
  const result: Result = compare(cases, unfaulted, head);
  keep(name.replaceAll(/\W+/g, "-"), result, unfaulted, head);
  return { result, failed: problems(cases, head, result, []) };
}

for (const { name, file, from, to, field } of FAULTS) {
  const { result, failed } = await against(name, (folder) => replace(join(folder, file), from, to));
  const caught = result.changes.filter((c) => c.differs.some((d) => d.field === field));
  verdict(
    `planted ${name}`,
    caught.length > 0 && failed.length > 0,
    `${caught.length} queries differ in ${field}, such as ${caught[0]?.id ?? "none"}`,
  );
}

// Not a pass or a fail: it reports what the update would have shown.
try {
  let version = "";
  const { result, failed } = await against("newer DuckDB-Wasm", async (folder) => {
    version = await useNewerDuckdb(folder);
  });
  say(`\n### Newer DuckDB-Wasm, DuckDB ${version}\n`);
  say(markdown(result, failed));
} catch (error) {
  say(`\n### Newer DuckDB-Wasm: not comparable\n\n${String(error).split("\n")[0]}`);
}
await browser.close();
if (failures > 0) process.exitCode = 1;
