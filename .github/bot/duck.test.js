import { expect, it } from "vitest";
import {
  cheer,
  cheers,
  ducks,
  goodbyes,
  questions,
  questionsFor,
  specialDucks,
  visit,
} from "./duck.js";

const pull = (change) => ({
  ...{ number: 1, head: "abc", title: "feat: x", files: [], created: Date.parse("2026-06-15") },
  ...change,
});

it("sends the same duck for the same push, and usually another for the next", () => {
  expect(visit(pull())).toBe(visit(pull()));
  const pushes = Array.from({ length: 200 }, (_, n) => visit(pull({ head: `push-${n}` })));
  expect(new Set(pushes).size).toBeGreaterThan(180);
});

it("gives every duck, question, goodbye and cheer a turn", () => {
  const visits = Array.from({ length: 3000 }, (_, n) => visit(pull({ number: n }))).join("\n");
  for (const [name] of ducks) expect(visits).toContain(`**${name}:**`);
  for (const question of questionsFor(pull())) expect(visits).toContain(`> ${question}`);
  for (const goodbye of goodbyes) expect(visits).toContain(goodbye);
  const cheered = Array.from({ length: 300 }, (_, n) => cheer(n));
  expect(new Set(cheered)).toEqual(new Set(cheers));
});

it("asks about the kind of change it sees", () => {
  const keyboard = "Can you reach it with only the keyboard?";
  const nulls = "What does the query say when a column is full of NULLs?";
  expect(questionsFor(pull({ files: ["src/app/App.tsx"] }))).toContain(keyboard);
  const template = questionsFor(pull({ files: ["src/features/templates/library/a.ts"] }));
  expect(template).toContain(nulls);
  expect(template).not.toContain(keyboard);
  for (const { type, files } of questions) expect(Boolean(type) !== Boolean(files)).toBe(true);
});

it("keeps some days for special ducks", () => {
  for (const [day, [name]] of Object.entries(specialDucks)) {
    expect(visit(pull({ created: Date.parse(`2027-${day}T12:00:00Z`) }))).toContain(`**${name}:**`);
  }
});

it("never repeats a pull request's own words", () => {
  const hostile = "feat: @everyone <img src=x>";
  expect(visit(pull({ title: hostile, files: [hostile] }))).not.toMatch(/everyone|<img/);
});
