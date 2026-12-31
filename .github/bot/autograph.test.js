import { expect, it } from "vitest";
import { mismatches, requests, thanks } from "./autograph.js";
import { run } from "./bot.js";
import { marker } from "./core.js";
import { pullAt, settings, world } from "./fixtures/world.js";

const time = "2026-12-08T13:00:00Z";
const now = Date.parse(time);
const pull = (change) => pullAt(240, time, { unsigned: 2, headRefName: "fix/dates", ...change });

async function start(change, state = {}) {
  const stars = state.stars ?? [];
  const here = world({ pulls: [pull(change)], ...state, stars, now });
  const go = async () => {
    const count = here.writes.length;
    await run({ mode: "live", github: here.github, now, settings });
    return here.writes
      .slice(count)
      .filter(({ body }) => /^<!-- contributor-bot:sign/.test(body.body));
  };
  const first = await go();
  return { ...here, stars, go, first, text: first[0]?.body.body };
}

it("asks for a missing sign-off once, with commands for that branch and a star", async () => {
  const { first, text, go } = await start();
  expect(first).toHaveLength(1);
  expect(text).toContain("@sqlite-fan");
  expect(text).toContain("2 commits have no sign-off");
  expect(text).toContain("git switch fix/dates\n");
  expect(text).toContain("git rebase --signoff FETCH_HEAD");
  expect(text).toContain(marker("star"));
  expect(await go()).toEqual([]);
});

it("tells a sign-off with another email from none at all (#399)", async () => {
  const { text } = await start({ trailer: "Signed-off-by: Ann <ann@example.org>" });
  expect(text).toContain("2 commits are signed off with a different email");
  expect(text).not.toContain("no sign-off");
  expect(text).not.toContain("ann@example.org");
  expect(text).toContain("git config user.email");
});

it("says nothing about signed commits or a draft", async () => {
  expect((await start({ unsigned: 0 })).first).toEqual([]);
  expect((await start({ isDraft: true })).first).toEqual([]);
});

it("doesn't wait for GitHub to work out conflicts", async () => {
  expect((await start({ mergeable: "UNKNOWN" })).first).toHaveLength(1);
});

it("says thank you in a new comment once they're signed, and asks again if it must", async () => {
  const { find, go } = await start();
  find(240).unsigned = 0;
  const [thankYou, ...more] = await go();
  expect(more).toEqual([]);
  expect(thankYou.method).toBe("POST");
  expect(thankYou.body.body).toContain("Every commit is signed");
  expect(await go()).toEqual([]);

  find(240).unsigned = 1;
  const [again] = await go();
  expect(again.method).toBe("POST");
  expect(again.body.body).toContain("one commit has no sign-off");
  expect(again.body.body).not.toContain(marker("star"));
  expect(await go()).toEqual([]);
  find(240).unsigned = 0;
  expect((await go())[0].body.body).toContain("Every commit is signed");
});

it("celebrates a star whenever it comes, once, even after the merge", async () => {
  const { find, stars, go } = await start();
  Object.assign(find(240), { unsigned: 0, mergedAt: time, closedAt: time });
  await go();
  stars.push("someone-else", "sqlite-fan");
  const [edit, ...more] = await go();
  expect(more).toEqual([]);
  expect(edit.method).toBe("PATCH");
  expect(edit.body.body).toContain("git rebase --signoff");
  expect(edit.body.body).toContain(marker("starred"));
  expect(edit.body.body).not.toContain(marker("star"));
  expect(await go()).toEqual([]);
});

it("asks for no star from somebody who gave one, or when that can't be known", async () => {
  expect((await start({}, { stars: ["sqlite-fan"] })).text).not.toContain(marker("star"));
  const here = world({ pulls: [pull()], now });
  const { rest } = here.github;
  here.github.rest = async (method, path, body) => {
    if (path.startsWith("stargazers")) throw new Error("403");
    return rest(method, path, body);
  };
  await run({ mode: "live", github: here.github, now, settings });
  const text = here.writes.map(({ body }) => body.body).join();
  expect(text).toContain("no sign-off");
  expect(text).not.toContain(marker("star"));
});

it("asks each person for a star only once, wherever that was", async () => {
  const two = [pull(), { ...pull(), number: 500 }];
  const both = await start({}, { pulls: two });
  const asks = both.writes.filter(({ body }) => body.body?.includes(marker("star")));
  expect(both.first).toHaveLength(2);
  expect(asks).toHaveLength(1);

  // The thank-you for the same change doesn't ask again.
  const { find, github, writes } = await start();
  Object.assign(find(240), { unsigned: 0, mergedAt: time, closedAt: time });
  await run({ mode: "live", github, now: now + 3_600_000, settings });
  const thankYou = writes.map(({ body }) => body.body ?? "").find((t) => t.includes("now part of"));
  expect(thankYou).toBeDefined();
  expect(thankYou).not.toContain(marker("star"));
});

it.each(["x; rm -rf ~", "$(id)", "`id`", "--help", "@everyone", "a\nb"])(
  "never repeats the branch name %j",
  async (headRefName) => {
    const { text } = await start({ headRefName });
    expect(text).toContain("git switch your-branch\n");
    expect(text).not.toContain(headRefName);
  },
);

it("closes every block it opens", () => {
  for (const say of [...requests, ...mismatches, ...thanks]) {
    const text = say({ login: "ann", number: 7 });
    expect(text.split("```").length % 2).toBe(1);
    expect(text).not.toContain("undefined");
  }
});
