import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { docsPages, docsPath } from "../../src/docs/pages.ts";
import {
  EXTENSIONS_PATH,
  extensionChecksums,
  extensionsVersion,
} from "../../src/engine/extensions.ts";
import vercel from "../../vercel.json" with { type: "json" };
import { headersFor } from "../headers.ts";

const staticConfig = {
  ...vercel,
  framework: null,
  buildCommand: "",
  installCommand: "",
  outputDirectory: "dist",
};

async function inspectProject(project: string) {
  const files = new Map<string, Buffer<ArrayBuffer>>();
  for (const entry of await readdir(project, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const file = relative(project, path).split(sep).join("/");
    assert(
      file === "vercel.json" || file === "dist" || file.startsWith("dist/"),
      `Unexpected ${file}`,
    );
    assert(!/(^|\/)\./.test(file), `Unexpected hidden path ${file}`);
    if (entry.isDirectory()) continue;
    assert(entry.isFile(), `Expected a regular file at ${file}`);
    files.set(file, await readFile(path));
  }

  const configFile = files.get("vercel.json");
  assert(configFile, "Missing root vercel.json");
  const config = JSON.parse(configFile.toString()) as typeof staticConfig;
  assert(
    isDeepStrictEqual(config, staticConfig),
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
    const bytes = files.get(file);
    assert(bytes, `${path} is missing ${file}`);
    return bytes;
  }

  for (const path of pages) {
    const html = staticFileAt(path).toString();
    const references = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)];
    assert(references.length > 0, `${path} references no built assets`);
    for (const [, asset] of references) {
      assert(asset);
      staticFileAt(asset);
    }
  }

  const serviceWorker = staticFileAt("/sw.js").toString();
  assert(serviceWorker.includes("/app/index.html"), "The service worker lost its app fallback");
  const workbox = serviceWorker.match(/"\.\/(workbox-[a-f0-9]+)"/)?.[1];
  assert(workbox, "The service worker references no Workbox script");
  staticFileAt(`/${workbox}.js`);
  const paths = [...files.keys()]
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

  const manifest = [...files.keys()].sort().map((file) => {
    const bytes = files.get(file);
    assert(bytes);
    return { file, sha: createHash("sha1").update(bytes).digest("hex"), size: bytes.byteLength };
  });
  const summary = `Verified ${pages.length} clean page paths, ${config.redirects.length} redirects and headers at ${pages.length + paths.length} paths.`;
  return { files, manifest, summary };
}

export async function packageArtifact(dist: string, artifact: string) {
  const project = join(artifact, "project");
  await mkdir(project);
  await cp(dist, join(project, "dist"), { recursive: true });
  await writeFile(join(project, "vercel.json"), `${JSON.stringify(staticConfig, null, 2)}\n`);
  const result = await inspectProject(project);
  await writeFile(join(artifact, "manifest.json"), `${JSON.stringify(result.manifest, null, 2)}\n`);
  return result;
}

export async function verifyArtifact(artifact: string) {
  const result = await inspectProject(join(artifact, "project"));
  const manifest = JSON.parse(await readFile(join(artifact, "manifest.json"), "utf8"));
  assert(isDeepStrictEqual(result.manifest, manifest), "Artifact bytes changed");
  return result;
}
