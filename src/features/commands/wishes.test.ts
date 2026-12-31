import { expect, it } from "vitest";
import { wishes } from "./wishes";

it.each([...wishes])("%s can be typed, and fits in the palette", (words, { reply, by }) => {
  // The palette trims what's typed and ignores its case.
  expect(words).toBe(words.trim().toLowerCase());
  expect(words).not.toBe("");
  expect(by).not.toBe("");
  expect(reply.length).toBeLessThanOrEqual(120);
});
