// Fails when a public proof in proofs.json is within 14 days of its date, so that it gets renewed
// instead of going stale. CI's nightly run does this, and nightly-issue.yml reports the failure.
//
//   node scripts/proofs.ts
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export interface Proof {
  name: string;
  evidence: string;
  /** When it was last checked, or null if it never was. */
  checked: string | null;
  /** When it expires, or must be looked at again. */
  due: string;
  /** A file in .github/workflows/, or "by hand". */
  checkedBy: string;
  renew: string;
}

const WARNING_DAYS = 14;

export const readProofs = (): Proof[] =>
  JSON.parse(readFileSync(new URL("proofs.json", import.meta.url), "utf8"));

/** A message for each proof whose date is 14 days away or less, or has passed. */
export function dueProofs(proofs: readonly Proof[], now: Date): string[] {
  const today = Date.parse(now.toISOString().slice(0, 10));
  return proofs.flatMap(({ name, due, renew }) => {
    const days = (Date.parse(due) - today) / 86_400_000;
    // An unreadable date gives NaN, which must be reported too.
    if (days > WARNING_DAYS) return [];
    return [`${name}: due ${due}. To renew it: ${renew} Then update scripts/proofs.json.`];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const messages = dueProofs(readProofs(), new Date());
  for (const message of messages) process.stdout.write(`::error::${message}\n`);
  if (messages.length > 0) process.exitCode = 1;
  else process.stdout.write(`No proof is within ${WARNING_DAYS} days of its date.\n`);
}
