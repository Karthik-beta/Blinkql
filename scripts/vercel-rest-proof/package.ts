import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { packageArtifact, verifyArtifact } from "./artifact.ts";

const { values } = parseArgs({
  options: { output: { type: "string" }, verify: { type: "string" } },
});
assert(
  values.output !== "" &&
    values.verify !== "" &&
    (values.output === undefined || values.verify === undefined),
  "Choose one nonempty path for --output or --verify",
);
const artifact =
  values.verify ?? values.output ?? (await mkdtemp(join(tmpdir(), "blinkql-vercel-rest-")));
if (values.output) await mkdir(artifact);

const { manifest, summary } = values.verify
  ? await verifyArtifact(artifact)
  : await packageArtifact(fileURLToPath(new URL("../../dist", import.meta.url)), artifact);
const size = manifest.reduce((total, file) => total + file.size, 0);
process.stdout.write(
  `${summary}\nPackage of ${manifest.length} files (${size} bytes) at ${artifact}\n`,
);
