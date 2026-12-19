import { createHash } from "node:crypto";

export function fileReference(file: string, bytes: Uint8Array) {
  return { file, sha: createHash("sha1").update(bytes).digest("hex"), size: bytes.byteLength };
}
