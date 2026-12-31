import { expect, it } from "vitest";
import { arrivals, ask, celebrate, deeds, nudge, nudges, scenes } from "./star.js";

const REPO = "https://github.com/Karthik-beta/Blinkql";
const change = (n, title = "feat: x") => ({ login: `person-${n}`, number: n, title, stars: 41 });
const many = (say, title) => Array.from({ length: 2000 }, (_, n) => say(change(n, title)));

it("gives every scene and every arrival a turn, and links each to the repository", () => {
  // Without the name and number, only the scene itself still tells two apart.
  const shapes = (texts) => new Set(texts.map((text) => text.replace(/\d+/g, "")));
  const asks = many(ask);
  expect(shapes(asks).size).toBe(scenes.length);
  expect(shapes(many(celebrate)).size).toBe(arrivals.length);
  const early = many(nudge);
  expect(shapes(early).size).toBe(nudges.length);
  for (const text of [...asks, ...early]) {
    expect(text).toContain(`](${REPO})`);
    expect(text).toContain("counts just the same");
  }
});

it("says the same to the same person about the same change", () => {
  expect(ask(change(7))).toBe(ask(change(7)));
});

it("talks about what they did", () => {
  for (const [type, deed] of Object.entries(deeds)) {
    expect(
      many(ask, `${type}(editor)!: x`).filter((text) => text.includes(deed)).length,
    ).toBeGreaterThan(200);
  }
  expect(many(ask, "Anything else").join()).not.toContain("undefined");
});

it("counts the star it hopes for", () => {
  const texts = many(ask).join("\n");
  expect(texts).toContain("42");
  expect(many(celebrate).join("\n")).toContain("41");
});

it("never repeats a title", () => {
  const title = "feat: @everyone <img src=x>";
  expect([...many(ask, title), ...many(celebrate, title)].join()).not.toMatch(/everyone|<img/);
});

it("closes every block it opens", () => {
  for (const text of [...many(ask), ...many(nudge), ...many(celebrate)]) {
    expect(text.split("```").length % 2).toBe(1);
    expect(text.split("<details>").length).toBe(text.split("</details>").length);
  }
});
