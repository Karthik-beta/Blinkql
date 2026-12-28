// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { dueProofs, type Proof, readProofs } from "./proofs.ts";

const proof: Proof = {
  name: "A proof",
  evidence: "https://example.com",
  checked: null,
  due: "2027-03-15",
  checkedBy: "by hand",
  renew: "Look again.",
};
const on = (day: string, due = proof.due) => dueProofs([{ ...proof, due }], new Date(day));

it("says nothing 15 days before the date", () => {
  expect(on("2027-02-28T23:59:59Z")).toEqual([]);
});

it("names the proof and how to renew it from 14 days before, and after", () => {
  const message =
    "A proof: due 2027-03-15. To renew it: Look again. Then update scripts/proofs.json.";
  expect(on("2027-03-01T00:00:00Z")).toEqual([message]);
  expect(on("2027-04-01T00:00:00Z")).toEqual([message]);
});

it("reports a date it can't read", () => {
  expect(on("2027-01-01", "soon")).toHaveLength(1);
});

it("has complete entries, checked by workflows that exist", () => {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  for (const entry of readProofs()) {
    expect(entry.name && entry.renew, entry.name).toBeTruthy();
    expect(entry.evidence, entry.name).toMatch(/^https:\/\//);
    expect(entry.due, entry.name).toMatch(day);
    if (entry.checked !== null) expect(entry.checked, entry.name).toMatch(day);
    if (entry.checkedBy !== "by hand") {
      expect(existsSync(`.github/workflows/${entry.checkedBy}`), entry.name).toBe(true);
    }
  }
});

it("gives security.txt the date the file expires", () => {
  const file = readFileSync("public/.well-known/security.txt", "utf8");
  const entry = readProofs().find(({ name }) => name === "security.txt");
  expect(file).toContain(`Expires: ${entry?.due}T`);
});
