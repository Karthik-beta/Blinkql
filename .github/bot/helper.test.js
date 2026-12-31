import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "./bot.js";
import { claims, holderAt, marker, sent } from "./core.js";
import { issue, pullAt, says, settings, user, world } from "./fixtures/world.js";
import { client } from "./github.js";
import * as say from "./messages.js";

/** Runs the bot once at `time`, and returns the texts it wrote and the world after it. */
async function at(time, state, mode = "live") {
  const now = Date.parse(time);
  const here = world({ ...state, now });
  const result = await run({ mode, github: here.github, now, settings });
  const texts = here.writes.map(({ body }) => body.body ?? "").filter(Boolean);
  const said = (number) =>
    here.find(number).comments.filter(({ author }) => author.login === "github-actions");
  const again = async () => {
    const count = here.writes.length;
    await run({ mode, github: here.github, now, settings });
    return here.writes.slice(count);
  };
  return { ...here, ...result, texts, said, again };
}

describe("the comment on an outside pull request", () => {
  it("welcomes a first-timer once, and says what happens next (#240)", async () => {
    const time = "2026-12-08T12:45:00Z";
    const { said, find, again } = await at(time, { pulls: [pullAt(240, time)] });
    expect(said(240)).toHaveLength(1);
    const [{ body }] = said(240);
    expect(body).toContain("Hello @sqlite-fan, and welcome!");
    expect(body).toContain("aims to reply by Thursday 10 December (UTC)");
    expect(body).toContain("so this message is automatic");
    expect(body).toContain("🦆");
    expect(find(240).labels.nodes).toEqual([{ name: "feature" }, { name: "area: catalog" }]);
    expect(await again()).toEqual([]);
  });

  it("explains checks that wait for approval, and tells the maintainer once (#241)", async () => {
    const time = "2026-12-08T14:45:00Z";
    const pulls = [pullAt(241, time, { waiting: true })];
    const { said, inbox, writes, again } = await at(time, { pulls });
    expect(said(241)[0].body).toContain("**Checks:** waiting for the maintainer");
    expect(inbox.comments).toHaveLength(1);
    expect(inbox.comments[0].body).toMatch(/@Karthik-beta, .*pull\/241 by `quiet-author` wait/);
    expect(writes.find(({ path }) => path === "issues").body.assignees).toEqual(["owner"]);
    expect(await again()).toEqual([]);
    // Nothing ever approves a run, merges or closes.
    expect(writes.every(({ path }) => /^issues(\/|$)/.test(path))).toBe(true);
  });

  it("points out a second pull request for the same change (#335)", async () => {
    const time = "2026-12-23T18:00:00Z";
    const { said } = await at(time, { pulls: [pullAt(335, time), pullAt(334, time)] });
    expect(said(335)[0].body).toContain("#334 is yours too");
    expect(said(335)[0].body).not.toContain("and welcome");
    expect(said(334)[0].body).not.toContain("Two pull requests");
  });

  it("accepts two halves of one issue (#241 and #242)", async () => {
    const time = "2026-12-08T15:00:00Z";
    const { texts } = await at(time, { pulls: [pullAt(242, time), pullAt(241, time)] });
    expect(texts).toHaveLength(2);
    expect(texts.join()).not.toContain("Two pull requests");
  });

  it("follows a changes-requested round without a new comment (#334)", async () => {
    const turn = async (time) => {
      const { said } = await at(time, { pulls: [pullAt(334, time)] });
      return said(334)[0].body;
    };
    expect(await turn("2026-12-23T10:00:00Z")).toContain("aims to reply by");
    expect(await turn("2026-12-27T04:00:00Z")).toContain("it's your turn");
    expect(await turn("2026-12-27T10:00:00Z")).toContain("it's the maintainer's turn");

    const time = "2026-12-27T04:00:00Z";
    const here = await at(time, { pulls: [pullAt(334, time)] });
    here.find(334).comments.push(says("repeat-author", "Done", "2026-12-27T03:59:00Z"));
    const [edit, ...more] = await here.again();
    expect(more).toEqual([]);
    expect(edit.method).toBe("PATCH");
    expect(here.said(334)).toHaveLength(1);
  });

  it("says what each failed check means, with a command", async () => {
    const time = "2026-12-08T13:00:00Z";
    const checks = [
      { name: "checks", conclusion: "FAILURE", step: "Typecheck" },
      { name: "`x` @someone <b>", conclusion: "FAILURE", step: "Something new" },
      { name: "ci-ok", conclusion: "FAILURE", step: "x" },
      { name: "size", conclusion: "SUCCESS" },
    ];
    const { said } = await at(time, { pulls: [pullAt(240, time, { checks })] });
    const [{ body }] = said(240);
    expect(body).toContain("`checks`: the types don't match somewhere. Run `pnpm typecheck`.");
    expect(body).toContain("`x someone b`: something went wrong.");
    expect(body).toContain("`pnpm explain 240`");
    expect(body).not.toContain("ci-ok");
  });

  it("tells whose turn it is to update the branch", async () => {
    const time = "2026-12-08T13:00:00Z";
    const branch = async (change) => {
      const { said } = await at(time, { pulls: [pullAt(240, time, change)] });
      return said(240)[0]?.body;
    };
    expect(await branch({ mergeable: "CONFLICTING" })).toContain(
      "Run `git pull --no-rebase https://github.com/Karthik-beta/Blinkql.git main`",
    );
    expect(await branch({ behind: 2, maintainerCanModify: true })).toContain("don't have to do");
    expect(await branch({ behind: 2, maintainerCanModify: false })).toContain("then push");
    expect(await branch({})).not.toContain("**Branch:**");
    // GitHub hasn't worked it out yet, so it waits.
    expect(await branch({ mergeable: "UNKNOWN" })).toBeUndefined();
  });

  it("waits a moment while GitHub works out conflicts after a merge", async () => {
    const time = "2026-12-08T13:00:00Z";
    const here = world({
      pulls: [pullAt(240, time, { mergeable: "UNKNOWN" })],
      now: Date.parse(time),
    });
    here.github.pause = async () => {
      here.find(240).mergeable = "MERGEABLE";
    };
    await run({ mode: "live", github: here.github, now: Date.parse(time), settings });
    expect(here.find(240).comments[0].body).toContain("Hello @sqlite-fan");
  });

  it("tells the maintainer when an approved branch only needs an update", async () => {
    const time = "2026-12-18T05:40:00Z";
    const pulls = [pullAt(240, time, { behind: 1, maintainerCanModify: true })];
    const { inbox } = await at(time, { pulls });
    expect(inbox.comments.map(({ body }) => body).join()).toContain("**Update branch**");
  });
});

describe("waiting", () => {
  it("after 48 hours, tells the maintainer and the contributor, once", async () => {
    const early = "2026-12-10T14:00:00Z";
    const before = await at("2026-12-10T12:00:00Z", {
      pulls: [pullAt(240, "2026-12-08T13:00:00Z")],
    });
    expect(before.said(240)).toHaveLength(1);
    expect(before.inbox.comments).toEqual([]);

    const pull = pullAt(240, "2026-12-08T13:00:00Z");
    const { said, inbox, texts, again } = await at(early, { pulls: [pull] });
    expect(
      said(240)
        .map(({ body }) => body)
        .join(),
    ).toContain("that's on our side, not yours");
    expect(inbox.comments[0].body).toContain("more than 48 hours");
    // The contributor is told that the maintainer knows, so that has to come first.
    expect(texts.findIndex((text) => text.includes("more than 48 hours"))).toBeLessThan(
      texts.findIndex((text) => text.includes("I've just told the maintainer")),
    );
    expect(await again()).toEqual([]);
  });

  it("tells the maintainer once, however often the contributor writes meanwhile", async () => {
    const time = "2026-12-10T14:00:00Z";
    const comments = [says("sqlite-fan", "Any news?", "2026-12-10T10:00:00Z")];
    const here = await at(time, { pulls: [pullAt(240, time, { comments, reviews: [] })] });
    expect(here.texts.join()).toContain("I've just told the maintainer");
    expect(here.inbox.comments).toHaveLength(1);
    here.find(240).comments.push(says("sqlite-fan", "Hello?", "2026-12-10T13:00:00Z"));
    await here.again();
    expect(here.inbox.comments).toHaveLength(1);
  });

  it("keeps an approval when the maintainer comments after it", async () => {
    const time = "2026-12-08T13:00:00Z";
    const review = (state, submittedAt) => ({ state, submittedAt, author: user("owner") });
    const reviews = [
      review("APPROVED", "2026-12-08T12:50:00Z"),
      review("COMMENTED", "2026-12-08T12:55:00Z"),
    ];
    const { said } = await at(time, { pulls: [pullAt(240, time, { reviews })] });
    expect(said(240)[0].body).toContain("has approved it");
  });

  it("only tells the maintainer when a later reply is due", async () => {
    const pull = pullAt(285, "2026-12-18T16:30:00Z");
    const { said, inbox } = await at("2026-12-21T00:00:00Z", { pulls: [pull] });
    expect(said(285)).toHaveLength(1);
    expect(inbox.comments).toHaveLength(1);
  });

  it("reminds a quiet contributor once after 14 days, and never closes anything (#241)", async () => {
    const pull = () => pullAt(241, "2026-12-20T00:00:00Z");
    const soon = await at("2027-01-02T07:00:00Z", { pulls: [pull()] });
    expect(soon.texts.join()).not.toContain("there's no rush");
    const { texts, writes, again } = await at("2027-01-03T00:00:00Z", { pulls: [pull()] });
    expect(texts.filter((text) => text.includes("there's no rush"))).toHaveLength(1);
    expect(texts.join()).toContain("with you credited as the author");
    expect(writes.some(({ body }) => "state" in body)).toBe(false);
    expect(await again()).toEqual([]);
  });

  it("doesn't take the maintainer's command for a reply", async () => {
    const comments = [says("owner", "/thanks Nice", "2026-12-08T14:00:00Z")];
    const pull = pullAt(240, "2026-12-08T13:00:00Z", { comments });
    const { said } = await at("2026-12-08T15:00:00Z", { pulls: [pull] });
    expect(said(240)[0].body).toContain("aims to reply by");
  });

  it("promises nothing on a draft", async () => {
    const pull = pullAt(240, "2026-12-08T13:00:00Z", { isDraft: true });
    const { said, inbox } = await at("2026-12-12T00:00:00Z", { pulls: [pull] });
    expect(said(240)).toHaveLength(1);
    expect(said(240)[0].body).toContain("this is a draft");
    expect(inbox.comments).toEqual([]);
  });
});

describe("/claim", () => {
  const toComment = ({ author, body, createdAt }, id) => ({
    ...{ id, body, author: { login: author.login, bot: false }, at: Date.parse(createdAt) },
  });
  const first = says("ann", "/claim", "2026-12-10T10:00:00Z");
  const second = says("ben", "/claim\r\n", "2026-12-11T10:00:00Z");
  const on = (time, comments, change = {}, pulls = []) =>
    at(time, { pulls, issues: [issue(321, { comments: [...comments], ...change })] });

  it("holds an issue for one person for 7 days", async () => {
    const { said, again } = await on("2026-12-11T11:00:00Z", [first, second]);
    const [ann, ben] = said(321).map(({ body }) => body);
    expect(ann).toContain("@ann, this is yours until Thursday 17 December (UTC)");
    expect(ben).toContain("`ann` has claimed this until Thursday 17 December");
    expect(ben).not.toContain("@ann");
    expect(await again()).toEqual([]);
  });

  it("then frees it, and lets someone else have it", async () => {
    const over = await on("2026-12-18T00:00:00Z", [first]);
    expect(over.texts).toEqual([expect.stringContaining("your 7 days on this are over")]);
    expect(await over.again()).toEqual([]);
    const third = says("ben", "/claim", "2026-12-18T10:00:00Z");
    const next = await on("2026-12-18T11:00:00Z", [first, third]);
    expect(next.texts).toEqual([expect.stringContaining("@ben, this is yours until")]);
  });

  it("isn't passed on to someone who was told it was taken", async () => {
    // Ben asked a day after Ann, so his own 7 days wouldn't be over yet.
    const { texts } = await on("2026-12-18T00:00:00Z", [first, second]);
    expect(texts.join()).not.toContain("@ben, this is yours");
    const all = claims([first, second].map(toComment));
    expect(holderAt(all, Date.parse("2026-12-18T00:00:00Z"))).toBeUndefined();
  });

  it("doesn't end while the claimer has a pull request open", async () => {
    const time = "2026-12-24T00:00:00Z";
    const pull = pullAt(334, time, { comments: [], reviews: [] });
    const claim = says("repeat-author", "/claim", "2026-12-15T00:00:00Z");
    const { said } = await at(time, {
      ...{ pulls: [pull], issues: [issue(320, { comments: [claim] })] },
    });
    expect(said(320)).toEqual([]);
  });

  it("mentions a pull request or an assignee that's there already", async () => {
    const time = "2026-12-24T00:00:00Z";
    const claim = says("ann", "/claim", "2026-12-23T23:00:00Z");
    const assignees = { nodes: [{ login: "owner" }] };
    const { said } = await at(time, {
      pulls: [pullAt(334, time)],
      issues: [issue(320, { comments: [claim], assignees })],
    });
    expect(said(320)[0].body).toContain("#334 is already open");
    expect(said(320)[0].body).toContain("assigned to `owner`");
  });

  it("tells the claimer when a merge changes the issue", async () => {
    const claim = says("ann", "/claim", "2026-12-25T00:00:00Z");
    const time = "2026-12-27T12:00:00Z";
    const comments = [claim];
    const { said, again } = await at(time, {
      pulls: [pullAt(334, time)],
      issues: [issue(320, { comments, state: "CLOSED" })],
    });
    expect(said(320).map(({ body }) => body)).toEqual([
      expect.stringContaining("#334 has just been merged and closes this issue"),
    ]);
    expect(await again()).toEqual([]);
  });

  describe("one at a time", () => {
    const claim = (login, hour) => says(login, "/claim", `2026-12-10T${hour}:00:00Z`);
    const two = (first, second) => [
      issue(321, { comments: first }),
      issue(353, { comments: second }),
    ];
    const time = "2026-12-10T12:00:00Z";

    it("declines a second claim, and leaves that issue free for someone else", async () => {
      const issues = two([claim("ann", "09")], [claim("ann", "10"), claim("ben", "11")]);
      const { said, again } = await at(time, { issues });
      expect(said(321)[0].body).toContain("@ann, this is yours until");
      const [ann, ben] = said(353).map(({ body }) => body);
      expect(ann).toContain("@ann. One at a time, please: you already have #321");
      expect(ben).toContain("@ben, this is yours until");
      expect(await again()).toEqual([]);
    });

    it("declines a claim while a pull request for something else is open", async () => {
      const day = "2026-12-24T00:00:00Z";
      const comments = [says("repeat-author", "/claim", "2026-12-23T23:00:00Z")];
      const { said } = await at(day, {
        ...{ pulls: [pullAt(334, day)], issues: [issue(321, { comments })] },
      });
      expect(said(321)[0].body).toContain("you already have #334");
    });

    it("accepts another claim once the first issue is closed", async () => {
      const issues = [
        issue(321, { comments: [claim("ann", "09")], state: "CLOSED" }),
        issue(353, { comments: [claim("ann", "10")] }),
      ];
      const { said } = await at(time, { issues });
      expect(said(353)[0].body).toContain("@ann, this is yours until");
    });
  });

  it("is a line of its own, by a person", () => {
    const from = (author, body) => claims([{ id: 1, author, body, at: 0 }]);
    const ann = { login: "ann", bot: false };
    expect(from(ann, "Hi!\n/claim\nThanks")).toHaveLength(1);
    expect(from(ann, "Can I /claim this?")).toEqual([]);
    expect(from({ login: "x", bot: true }, "/claim")).toEqual([]);
    expect(holderAt(from(ann, "/claim"), 7 * 86_400_000)).toBeUndefined();
  });
});

describe("silence", () => {
  const time = "2026-12-24T00:00:00Z";
  const early = "2026-12-08T13:00:00Z";

  it("says nothing to Dependabot, release-please or the maintainer", async () => {
    const pulls = [312, 350, 322].map((number) => {
      const pull = pullAt(number, time, { waiting: true, behind: 3 });
      return { ...pull, closedAt: null, mergedAt: null };
    });
    const { texts } = await at("2027-01-20T00:00:00Z", { pulls });
    expect(texts).toEqual([]);
  });

  it("says nothing about anything older than the start date", async () => {
    const now = Date.parse(time);
    const old = says("ann", "/claim", "2026-12-23T00:00:00Z");
    const state = { pulls: [pullAt(241, time)], issues: [issue(1, { comments: [old] })] };
    const { github, writes } = world({ ...state, now });
    await run({ mode: "live", github, now, settings: { ...settings, start: "2026-12-24" } });
    const unclear = { mode: "live", github, now, settings: { ...settings, start: "soon" } };
    await expect(run(unclear)).rejects.toThrow("start date");
    expect(writes).toEqual([]);
  });

  it.each([undefined, "", "Live", " live", "live ", "LIVE", "true", "dry"])(
    "sends nothing when BOT_MODE is %j, but says what it would have",
    async (mode) => {
      const { writes, text } = await at(early, { pulls: [pullAt(240, early)] }, mode ?? "");
      expect(writes).toEqual([]);
      expect(text).toContain("nothing was sent");
      expect(text).toContain("Hello @sqlite-fan");
    },
  );

  it("sends nothing when BOT_MODE is missing", async () => {
    const now = Date.parse(early);
    const { github, writes } = world({ pulls: [pullAt(240, early)], now });
    await run({ github, now, settings });
    expect(writes).toEqual([]);
  });

  it("sends nothing if any answer can't be read", async () => {
    const now = Date.parse("2026-12-08T13:00:00Z");
    const checks = [{ name: "checks", conclusion: "FAILURE", step: "Typecheck" }];
    const paths = ["actions/runs", "compare/", "pulls/", "actions/jobs/", "issues?"];
    for (const broken of ["graphql", ...paths]) {
      const here = world({ pulls: [pullAt(240, "2026-12-08T13:00:00Z", { checks })], now });
      const { rest } = here.github;
      const fail = async () => Promise.reject(new Error("502"));
      if (broken === "graphql") here.github.graphql = fail;
      here.github.rest = (method, path, body) =>
        path.startsWith(broken) ? fail() : rest(method, path, body);
      await expect(run({ mode: "live", github: here.github, now, settings })).rejects.toThrow();
      expect(here.writes).toEqual([]);
    }
  });

  it("carries on in the next run if sending fails halfway, and repeats nothing", async () => {
    const now = Date.parse("2026-12-08T14:45:00Z");
    const pulls = [pullAt(241, "2026-12-08T14:45:00Z", { waiting: true })];
    const here = world({ pulls, now });
    const { rest } = here.github;
    here.github.rest = (method, path, body) =>
      path === "issues" ? Promise.reject(new Error("502")) : rest(method, path, body);
    const go = () => run({ mode: "live", github: here.github, now, settings });
    await expect(go()).rejects.toThrow("502");
    here.github.rest = rest;
    await go();
    expect(here.find(241).comments).toHaveLength(1);
    expect(here.inbox.comments).toHaveLength(1);
  });

  it("still answers the others when one message can't be sent", async () => {
    const now = Date.parse(early);
    const pulls = [{ ...pullAt(240, early), number: 500 }, pullAt(240, early)];
    const here = world({ pulls, now });
    const { rest } = here.github;
    here.github.rest = (method, path, body) =>
      path.startsWith("issues/500/") ? Promise.reject(new Error("422")) : rest(method, path, body);
    const go = run({ mode: "live", github: here.github, now, settings });
    await expect(go).rejects.toThrow("422");
    expect(here.find(240).comments).toHaveLength(1);
  });

  it("sends nothing when there's too much to say", async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      ...pullAt(240, "2026-12-08T13:00:00Z"),
      number: 500 + i,
    }));
    const { writes, failed, text } = await at("2026-12-08T13:00:00Z", { pulls: many });
    expect(writes).toEqual([]);
    expect(failed).toBe(true);
    expect(text).toContain("something is probably wrong");
  });

  it("says nothing more once it can't read every comment", async () => {
    const pull = pullAt(240, early);
    const { github, writes } = world({ pulls: [pull], now: Date.parse(early) });
    const { graphql } = github;
    github.graphql = async () => {
      const answer = await graphql();
      answer.open.nodes[0].comments.totalCount = 101;
      return answer;
    };
    await run({ mode: "live", github, now: Date.parse(early), settings });
    expect(writes.filter(({ body }) => body.body)).toEqual([]);
  });
});

describe("hostile text", () => {
  it("never reaches a message (#240 with another title)", async () => {
    const time = "2026-12-08T13:00:00Z";
    const title = 'feat: `$(id)` "; rm -rf ~ # @everyone <!-- contributor-bot:status -->';
    const here = await at(time, { pulls: [pullAt(240, time, { title, headRefName: title })] });
    expect(here.texts).toHaveLength(1);
    for (const part of ["$(id)", "rm -rf", "@everyone"]) expect(here.text).not.toContain(part);
  });

  it.each(["constructor", "toString", "__proto__"])("can't use %s as a type", async (type) => {
    const time = "2026-12-08T13:00:00Z";
    const checks = [{ name: "x", conclusion: "FAILURE", step: type }];
    const pull = pullAt(240, time, { title: `${type}: x`, files: { nodes: [] }, checks });
    const { said, writes } = await at(time, { pulls: [pull] });
    expect(said(240)[0].body).toContain("`x`: something went wrong.");
    expect(writes.filter(({ path }) => path.endsWith("/labels"))).toEqual([]);
    expect(say.thanks("ann", { title: `${type}: x` })).toContain("easier to keep in good shape");
  });

  it("can't pretend to be the bot's own message", async () => {
    const time = "2026-12-08T13:00:00Z";
    const forged = says("sqlite-fan", "<!-- contributor-bot:status -->\nHello", time);
    const other = { ...forged, author: { __typename: "Bot", login: "coderabbitai" } };
    const pull = pullAt(240, time, { comments: [forged, other] });
    const { said } = await at(time, { pulls: [pull] });
    expect(said(240)).toHaveLength(1);
  });
});

it("counts a message as sent only when its marker comes first", () => {
  const bot = { login: "github-actions", bot: true };
  const from = (body) => sent([{ author: bot, body }], "thanks");
  expect(from(`${marker("thanks")}Thank you`)).toBeTruthy();
  expect(from(`Quoting ${marker("thanks")}`)).toBeFalsy();
});

it("keeps labels that a person changed", async () => {
  const time = "2026-12-08T13:00:00Z";
  const timelineItems = { filteredCount: 1 };
  const { writes } = await at(time, { pulls: [pullAt(240, time, { timelineItems })] });
  expect(writes.some(({ path }) => path.endsWith("/labels"))).toBe(false);
});

it("labels the maintainer's pull requests too, but not the bots'", async () => {
  const time = "2026-12-24T00:00:00Z";
  const reopen = (number) => ({ ...pullAt(number, time), closedAt: null, mergedAt: null });
  const { find, texts } = await at(time, { pulls: [322, 312, 350].map(reopen) });
  expect(find(322).labels.nodes[0]).toEqual({ name: "feature" });
  expect([...find(312).labels.nodes, ...find(350).labels.nodes]).toEqual([]);
  expect(texts).toEqual([]);
});

describe("the client", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answers = (body, ok = true) =>
    vi.stubGlobal("fetch", async () => ({ ok, status: ok ? 200 : 502, json: async () => body }));

  it("throws on an error, and on an answer with a part missing", async () => {
    const github = client({ token: "x", repo: "o/r" });
    answers({}, false);
    await expect(github.rest("GET", "issues")).rejects.toThrow("502 from GET repos/o/r/issues");
    answers({ data: { repository: { open: null } }, errors: [{ message: "timeout" }] });
    await expect(github.graphql("query")).rejects.toThrow("timeout");
    answers({ data: { repository: { a: 1 } } });
    expect(await github.graphql("query")).toEqual({ a: 1 });
  });
});

it("knows a person from an account that was deleted", async () => {
  const time = "2026-12-08T13:00:00Z";
  const { texts } = await at(time, { pulls: [pullAt(240, time, { author: null })] });
  expect(texts).toEqual([]);
  expect(user("a").login).toBe("a");
});
