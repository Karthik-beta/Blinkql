// Rebuilds a published release from its tag and compares every file with the files in the
// release's blinkql-dist.tar.gz, byte for byte. The archive's own bytes hold timestamps, so only
// what it unpacks to is compared. Needs git, tar, pnpm and the Node.js major version in the tag's
// .nvmrc. repeat-build.yml runs it every week.
//
//   pnpm repeat-build                  the newest published release
//   pnpm repeat-build blinkql-vX.Y.Z   that release
//
// It installs and runs that release's own code, as the release workflow did.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = "Karthik-beta/Blinkql";
const ARCHIVE = "blinkql-dist.tar.gz";

export type Files = ReadonlyMap<string, Buffer>;

/** `tag` if it names a release. It goes into a command line and a URL, so nothing else passes. */
export function releaseTag(tag: string): string {
  if (!/^blinkql-v\d+\.\d+\.\d+$/.test(tag)) {
    throw new Error(`${JSON.stringify(tag)} isn't a release tag such as blinkql-v2.1.0`);
  }
  return tag;
}

/** This process's environment, without tokens and what would change the build. */
export function buildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(
    ([name]) => !/^(NODE_ENV$|GH_TOKEN$|GITHUB_TOKEN$|BLINKQL_|VITE_)/i.test(name),
  );
  return { ...Object.fromEntries(kept), LEFTHOOK: "0" };
}

/** Where two text files first differ, or nothing for binary ones (those with a NUL byte). */
export function firstDifference(published: Buffer, rebuilt: Buffer): string | undefined {
  if (published.includes(0) || rebuilt.includes(0)) return;
  let at = 0;
  while (at < published.length && published[at] === rebuilt[at]) at++;
  const line = published.subarray(0, at).toString().split("\n").length;
  // Built files have very long lines, so show a few characters around the byte. Quoted, so that
  // nothing in a file can start a line of the log.
  const around = (file: Buffer) =>
    JSON.stringify(file.subarray(Math.max(0, at - 40), at + 80).toString());
  return `first difference at byte ${at}, line ${line}\n    published ${around(published)}\n    rebuilt   ${around(rebuilt)}`;
}

/** A file's name without Vite's content hash, to match a changed file with its old name. */
const unhashed = (path: string) => path.replace(/-[\w-]{8}(?=\.\w+$)/, "-*");

const digest = (kind: "sha256" | "md5", file: Buffer) =>
  createHash(kind).update(file).digest("hex");

/** The service worker's list of files to keep, in one order. It's written in the order of names. */
const sortPrecache = (text: string) =>
  text.replace(/\{url:"[^"]*",revision:[^{}]*\}(,\{url:"[^"]*",revision:[^{}]*\})*/g, (list) =>
    list
      .split(/(?<=\}),/)
      .sort()
      .join(","),
  );

/**
 * One entry per file that isn't the same in both. None means the rebuild matches.
 *
 * The folder a build runs in changes the hash in some chunks' names, and so every file that names
 * them. Those names, and the service worker's MD5 of such a file, are put back to the published
 * ones first, and the worker's list may be in another order. Everything else must be the same,
 * byte for byte.
 */
export function compare(published: Files, rebuilt: Files): string[] {
  const onlyRebuilt = new Set([...rebuilt.keys()].filter((path) => !published.has(path)));
  const problems: string[] = [];
  const pairs: { path: string; other: string; before: Buffer; after: Buffer }[] = [];
  for (const [path, before] of published) {
    const other = rebuilt.has(path)
      ? path
      : [...onlyRebuilt].find((name) => unhashed(name) === unhashed(path));
    const after = other === undefined ? undefined : rebuilt.get(other);
    if (other === undefined || !after) problems.push(`only in the published archive: ${path}`);
    else {
      onlyRebuilt.delete(other);
      pairs.push({ path, other, before, after });
    }
  }
  for (const path of onlyRebuilt) problems.push(`only in the rebuild: ${path}`);

  const names = new Map<string, string>();
  for (const { path, other, before, after } of pairs) {
    if (path !== other) names.set(basename(other), basename(path));
    if (!before.equals(after)) names.set(digest("md5", after), digest("md5", before));
  }
  for (const { path, other, before, after } of pairs) {
    if (before.equals(after)) continue;
    // One character per byte, so that nothing is lost on the way back.
    let text = after.toString("latin1");
    for (const [from, to] of names) text = text.replaceAll(from, to);
    const restored = Buffer.from(text, "latin1");
    if (before.equals(restored)) continue;
    if (path === "sw.js" && sortPrecache(before.toString("latin1")) === sortPrecache(text)) {
      continue;
    }
    const where = firstDifference(before, restored);
    problems.push(
      `differs: ${path}${path === other ? "" : ` (rebuilt as ${other})`}\n    sha256 ${digest("sha256", before)} published\n    sha256 ${digest("sha256", after)} rebuilt${where ? `\n    ${where}` : ""}`,
    );
  }
  return problems.sort();
}

function readTree(root: string): Files {
  return new Map(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        return [relative(root, file).replaceAll("\\", "/"), readFileSync(file)] as const;
      }),
  );
}

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

async function main(requested: string | undefined): Promise<void> {
  const which = requested === undefined ? "latest" : `tags/${releaseTag(requested)}`;
  // A token isn't needed, but raises GitHub's limit on anonymous requests.
  const token = process.env.GH_TOKEN;
  const release = (await (
    await get(
      `https://api.github.com/repos/${REPO}/releases/${which}`,
      token ? { authorization: `Bearer ${token}` } : {},
    )
  ).json()) as { tag_name: string; assets: { name: string; browser_download_url: string }[] };
  const tag = releaseTag(release.tag_name);
  const asset = release.assets.find(({ name }) => name === ARCHIVE);
  if (!asset) throw new Error(`${tag} has no ${ARCHIVE}`);

  const work = mkdtempSync(join(tmpdir(), "blinkql-repeat-"));
  try {
    const source = join(work, "source");
    const env = buildEnv(process.env);
    const run = (command: string, cwd = source) =>
      execSync(command, { cwd, env, stdio: "inherit" });
    run(`git clone --depth 1 --branch ${tag} https://github.com/${REPO}.git source`, work);

    const node = readFileSync(join(source, ".nvmrc"), "utf8").trim();
    if (!`${process.versions.node}.`.startsWith(`${node}.`)) {
      throw new Error(
        `${tag} was built with Node.js ${node}, and this is ${process.versions.node}`,
      );
    }

    writeFileSync(
      join(work, ARCHIVE),
      Buffer.from(await (await get(asset.browser_download_url)).arrayBuffer()),
    );
    mkdirSync(join(work, "published"));
    run(`tar -xzf ${ARCHIVE} -C published`, work);

    // The commands of release-build.yml. The SBOM stays outside the checkout, as it does there:
    // up to v2.1.0, Tailwind reads every file in the checkout to decide which styles to write.
    run("pnpm install --frozen-lockfile");
    run("pnpm sbom --sbom-format spdx --sbom-type application --out ../project.spdx.json");
    run("node scripts/build-release.ts ../project.spdx.json");

    const published = readTree(join(work, "published"));
    const problems = compare(published, readTree(join(source, "dist")));
    if (problems.length > 0) {
      console.error(
        `\n${tag}: the rebuild doesn't match ${ARCHIVE}.\n\n${problems.join("\n\n")}\n`,
      );
      process.exitCode = 1;
    } else {
      process.stdout.write(`\n${tag}: all ${published.size} files match ${ARCHIVE}.\n`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv[2]);
