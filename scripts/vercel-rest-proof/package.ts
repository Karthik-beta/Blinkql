import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { docsPages, docsPath } from "../../src/docs/pages.ts";
import {
  EXTENSIONS_PATH,
  extensionChecksums,
  extensionsVersion,
} from "../../src/engine/extensions.ts";
import vercel from "../../vercel.json" with { type: "json" };
import { headersFor } from "../headers.ts";
import { fileReference } from "./file-reference.ts";

const staticConfig = {
  ...vercel,
  framework: null,
  buildCommand: "",
  installCommand: "",
  outputDirectory: "dist",
};

const { values } = parseArgs({ options: { verify: { type: "string" } } });
const artifact = values.verify ?? (await mkdtemp(join(tmpdir(), "blinkql-vercel-rest-")));
const project = join(artifact, "project");
const configPath = join(project, "vercel.json");
const manifestPath = join(artifact, "manifest.json");

if (values.verify === undefined) {
  await mkdir(project);
  await cp(fileURLToPath(new URL("../../dist", import.meta.url)), join(project, "dist"), {
    recursive: true,
  });
  await writeFile(configPath, `${JSON.stringify(staticConfig, null, 2)}\n`);
}

const files = new Set<string>();
for (const entry of await readdir(project, { recursive: true, withFileTypes: true })) {
  const file = relative(project, join(entry.parentPath, entry.name)).split(sep).join("/");
  assert(
    file === "vercel.json" || file === "dist" || file.startsWith("dist/"),
    `Unexpected ${file}`,
  );
  assert(!/(^|\/)\./.test(file), `Unexpected hidden path ${file}`);
  if (entry.isDirectory()) continue;
  assert(entry.isFile(), `Expected a regular file at ${file}`);
  files.add(file);
}

assert(files.has("vercel.json"), "Missing root vercel.json");
const config = JSON.parse(await readFile(configPath, "utf8")) as typeof staticConfig;
assert.deepEqual(
  config,
  staticConfig,
  "Packaged vercel.json differs from Blinkql's static settings",
);
const headerRules = config.headers.map(({ source, headers }) => ({
  source: new RegExp(`^${source}$`),
  headers: Object.fromEntries(headers.map(({ key, value }) => [key, value])),
}));

// The clean page URLs use directory indexes. Keep the explicit /app and /docs redirects.
const pages = ["/", "/app/", docsPath(undefined), ...docsPages.map(docsPath)];
for (const source of ["/app", "/docs"]) {
  assert.deepEqual(
    config.redirects.find((rule) => rule.source === source),
    {
      source,
      destination: `${source}/`,
      permanent: true,
    },
  );
}

function staticFileAt(path: string) {
  const file = `dist${path}${path.endsWith("/") ? "index.html" : ""}`;
  assert(files.has(file), `${path} is missing ${file}`);
  return join(project, file);
}

for (const path of pages) {
  const html = await readFile(staticFileAt(path), "utf8");
  const references = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)];
  assert(references.length > 0, `${path} references no built assets`);
  for (const [, asset] of references) {
    assert(asset);
    staticFileAt(asset);
  }
}

const serviceWorker = await readFile(staticFileAt("/sw.js"), "utf8");
assert(serviceWorker.includes("/app/index.html"), "The service worker lost its app fallback");
const workbox = serviceWorker.match(/"\.\/(workbox-[a-f0-9]+)"/)?.[1];
assert(workbox, "The service worker references no Workbox script");
staticFileAt(`/${workbox}.js`);
const paths = [...files]
  .filter((file) => file.startsWith("dist/"))
  .map((file) => file.slice("dist".length));
for (const variant of ["eh", "mvp"]) {
  assert(
    paths.some((path) => path.startsWith(`/assets/duckdb-${variant}-`) && path.endsWith(".wasm")),
    `Missing DuckDB ${variant} WebAssembly asset`,
  );
  assert(
    paths.some(
      (path) =>
        path.startsWith(`/assets/duckdb-browser-${variant}.worker-`) && path.endsWith(".js"),
    ),
    `Missing DuckDB ${variant} worker`,
  );
}
for (const file of Object.keys(extensionChecksums)) {
  staticFileAt(`${EXTENSIONS_PATH}/${extensionsVersion}/${file}`);
}

for (const path of [...pages, ...paths]) {
  const headers = Object.assign(
    {},
    ...headerRules.filter((rule) => rule.source.test(path)).map((rule) => rule.headers),
  );
  assert.deepEqual(headers, headersFor(path), `Packaged headers differ at ${path}`);
}

const manifest = [];
for (const file of [...files].sort()) {
  manifest.push(fileReference(file, await readFile(join(project, file))));
}
if (values.verify !== undefined) {
  assert.deepEqual(
    manifest,
    JSON.parse(await readFile(manifestPath, "utf8")),
    "Artifact bytes changed",
  );
} else {
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const size = manifest.reduce((total, file) => total + file.size, 0);
process.stdout.write(
  `Verified ${pages.length} clean page paths, ${config.redirects.length} redirects and headers at ${pages.length + paths.length} paths.\n` +
    `Package of ${manifest.length} files (${size} bytes) at ${artifact}\n`,
);
