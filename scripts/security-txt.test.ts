// @vitest-environment node
// security.txt (RFC 9116) is ignored once it expires. This fails 60 days before, and the nightly
// run then opens an issue. To fix it, check the file still holds and move Expires on.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const DAY = 24 * 60 * 60 * 1000;

it("says where to report privately, and won't expire soon", () => {
  const text = readFileSync("public/.well-known/security.txt", "utf8");
  expect(text).toMatch(
    /^Contact: https:\/\/github\.com\/Karthik-beta\/Blinkql\/security\/advisories\/new$/m,
  );
  const expires = Date.parse(/^Expires: (.+)$/m.exec(text)?.[1] ?? "");
  expect(expires - Date.now()).toBeGreaterThan(60 * DAY);
  // RFC 9116 recommends less than a year ahead.
  expect(expires - Date.now()).toBeLessThan(366 * DAY);
});
