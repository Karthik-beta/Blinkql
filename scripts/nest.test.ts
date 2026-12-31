import { expect, it } from "vitest";
import nest from "./nest.json" with { type: "json" };
import { crack, lay } from "./nest.ts";

it("opens for its own answer only, however it's typed", () => {
  const sealed = lay("a round pebble", { text: "🐥 Hello!", clue: "What's next?" });
  expect(crack(sealed, " A round  Pebble. ")).toEqual({ text: "🐥 Hello!", clue: "What's next?" });
  expect(crack(sealed, "a round stone")).toBeUndefined();
  expect(crack(sealed, "")).toBeUndefined();
  expect(Buffer.from(sealed, "base64").toString("latin1")).not.toMatch(/pebble|Hello|next/);
});

it("starts without an answer, and keeps the rest shut", () => {
  const [first, ...others] = nest;
  expect(crack(first ?? "", "")?.clue).toBeTruthy();
  expect(others).toHaveLength(7);
  for (const sealed of others) expect(crack(sealed, "")).toBeUndefined();
});
