import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { deployPreview } from "./preview.ts";

const artifact = process.argv[2];
assert(artifact && process.argv.length === 3, "Usage: deploy-preview.ts <verified package path>");
const { id, url } = await deployPreview(
  artifact,
  process.env.VERCEL_REST_PREVIEW_PROJECT_ID,
  () => process.env.VERCEL_REST_PREVIEW_TOKEN,
);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `url=${url}\n`);
process.stdout.write(`Ready preview ${id} at ${url}\n`);
