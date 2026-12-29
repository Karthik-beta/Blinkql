import { readFileSync, writeFileSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { basename, resolve } from "node:path";
import { build, type Plugin } from "vite";
import {
  EXTENSIONS_PATH,
  extensionChecksums,
  extensionsVersion,
} from "../src/engine/extensions.ts";

type SpdxPackage = { SPDXID: string; name: string; versionInfo: string };
type SpdxRelationship = {
  spdxElementId: string;
  relationshipType: string;
  relatedSpdxElement: string;
};

const projectPath = process.argv[2];
if (!projectPath) throw new Error("Usage: node scripts/build-release.ts <pnpm SPDX JSON file>");
const project: { SPDXID: string; packages: SpdxPackage[]; relationships: SpdxRelationship[] } =
  JSON.parse(readFileSync(projectPath, "utf8"));
const describesApp = project.relationships.find(
  (relation) =>
    relation.spdxElementId === project.SPDXID && relation.relationshipType === "DESCRIBES",
);
const app = project.packages.find((entry) => entry.SPDXID === describesApp?.relatedSpdxElement);
if (!describesApp || !app)
  throw new Error("pnpm's SPDX document must describe the Blinkql package");

const manifests = new Set<string>();
function recordPackage(file: string) {
  // Use the innermost node_modules so pnpm's virtual store and scoped packages resolve correctly.
  if (file.startsWith("\0")) return;
  const path = resolve(file).replaceAll("\\", "/");
  const marker = "/node_modules/";
  const index = path.lastIndexOf(marker);
  if (index === -1) return;
  const beginning = index + marker.length;
  const packageName = path.slice(beginning).match(/^(@[^/]+\/)?[^/]+/)?.[0];
  if (packageName) manifests.add(`${path.slice(0, beginning)}${packageName}/package.json`);
}

function recordBundledPackages(): Plugin {
  return {
    name: "blinkql:release-sbom",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type === "asset") {
            for (const file of output.originalFileNames) recordPackage(file);
          } else {
            for (const [file, module] of Object.entries(output.modules)) {
              if (module.renderedLength > 0) recordPackage(file);
            }
          }
        }
      },
    },
  };
}

await build({
  plugins: [recordBundledPackages()],
  worker: { plugins: () => [recordBundledPackages()] },
});

// These stylesheet imports are inlined by Tailwind before Vite records the emitted CSS.
for (const name of ["tailwindcss", "tw-animate-css", "shadcn"]) {
  const manifest = findPackageJSON(name, import.meta.url);
  if (!manifest) throw new Error(`Missing package.json for bundled stylesheet ${name}`);
  manifests.add(manifest);
}

// Workbox builds its service worker separately from Vite (see src/app/vite-plugin.ts).
const require = createRequire(import.meta.url);
const pwaRequire = createRequire(require.resolve("vite-plugin-pwa"));
const workboxRequire = createRequire(pwaRequire.resolve("workbox-build"));
for (const name of [
  "workbox-core",
  "workbox-precaching",
  "workbox-routing",
  "workbox-strategies",
]) {
  recordPackage(workboxRequire.resolve(name));
}

const installed = new Set<string>();
for (const manifest of manifests) {
  const { name, version } = JSON.parse(readFileSync(manifest, "utf8"));
  installed.add(`${name}@${version}`);
}
const byNameAndVersion = new Map(
  project.packages.map((entry) => [`${entry.name}@${entry.versionInfo}`, entry]),
);
const bundled = [...installed].sort().map((key) => {
  const entry = byNameAndVersion.get(key);
  if (!entry) throw new Error(`${key} was bundled but is missing from pnpm's SPDX document`);
  return entry;
});

// These downloaded WASM files are emitted into dist after the build verifies their hashes.
const extensions = Object.entries(extensionChecksums).map(([file, sha256]) => ({
  SPDXID: `SPDXRef-DuckDB-${file.replaceAll(/[^a-zA-Z0-9.-]/g, "-")}`,
  name: basename(file),
  versionInfo: extensionsVersion,
  packageFileName: `${EXTENSIONS_PATH.slice(1)}/${extensionsVersion}/${file}`,
  downloadLocation: `https://extensions.duckdb.org/${extensionsVersion}/${file}`,
  checksums: [{ algorithm: "SHA256", checksumValue: sha256 }],
  filesAnalyzed: false,
  licenseConcluded: "NOASSERTION",
  licenseDeclared: "NOASSERTION",
  copyrightText: "NOASSERTION",
}));
const contents = [...bundled, ...extensions];
const sbom = {
  ...project,
  packages: [
    { ...app, packageFileName: "blinkql-dist.tar.gz", externalRefs: undefined },
    ...contents,
  ],
  relationships: [
    describesApp,
    ...contents.map((entry) => ({
      spdxElementId: app.SPDXID,
      relationshipType: "CONTAINS",
      relatedSpdxElement: entry.SPDXID,
    })),
  ],
};
writeFileSync("blinkql-dist.spdx.json", `${JSON.stringify(sbom, null, 2)}\n`);
