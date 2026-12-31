import { describe, expect, it } from "vitest";
import { run } from "./bot.js";
import { marker } from "./core.js";
import { fillReadme } from "./credits.js";
import { issue, pullAt, says, settings, world } from "./fixtures/world.js";
import { contributors } from "./thanks.js";

const release = (name, publishedAt, committedDate) => ({
  ...{ name, tagName: name, url: `https://github.com/o/r/releases/tag/${name}` },
  ...{ isDraft: false, isPrerelease: false, publishedAt, tagCommit: { committedDate } },
});
const v2 = release("v2.0.0", "2026-12-27T06:21:56Z", "2026-12-27T06:19:57Z");
const v21 = release("v2.1.0", "2026-12-27T13:18:32Z", "2026-12-27T13:13:32Z");
const v17 = release("v1.7.0", "2026-12-20T06:00:00Z", "2026-12-20T06:00:00Z");
/** Release #350's pull request while it was open. */
const releasePull = (time) => ({ ...pullAt(350, time), closedAt: null, mergedAt: null });

async function at(time, state, credited = ["repeat-author", "template-author", "shortcut-author"]) {
  const now = Date.parse(time);
  const here = world({ ...state, now });
  const go = () => run({ mode: "live", github: here.github, now, settings, credited });
  await go();
  const said = (number) =>
    here
      .find(number)
      .comments.filter(({ author }) => author.login === "github-actions")
      .map(({ body }) => body);
  const again = async () => {
    const count = here.writes.length;
    await go();
    return here.writes.slice(count);
  };
  return { ...here, said, again };
}

describe("a thank-you", () => {
  const time = "2026-12-27T12:00:00Z";

  it("says what the change does and where it ships, once (#334)", async () => {
    const pulls = [releasePull(time), pullAt(334, time), pullAt(335, time)];
    const { said, again } = await at(time, { pulls, releases: [v2, v17] });
    expect(said(334)).toHaveLength(1);
    expect(said(334)[0]).toContain(
      "Thank you, @repeat-author! `add new vs returning customers by month` is now part of Blinkql, so everyone who uses it can do something new.",
    );
    expect(said(334)[0]).toContain("It will ship in the next release, #350.");
    // Its duplicate was closed, not landed.
    expect(said(335)).toEqual([]);
    expect(await again()).toEqual([]);
  });

  it("goes to work that landed through another pull request (#279 and #285-#287, by #322)", async () => {
    const then = "2026-12-23T07:30:00Z";
    const pulls = [322, 279, 285, 286, 287, 241, 242].map((number) => pullAt(number, then));
    const { said, again } = await at(then, { pulls: [...pulls, releasePull(then)] });
    for (const number of [279, 285, 286, 287]) {
      const thanks = said(number).filter((text) => text.includes("Thank you, @"));
      expect(thanks).toHaveLength(1);
      expect(thanks[0]).toContain("through #322, with you as the author of your commits");
    }
    // #322 names these two as left out.
    for (const number of [241, 242]) expect(said(number).join()).not.toContain("now part of");
    expect(said(322)).toEqual([]);
    expect(await again()).toEqual([]);
  });

  it("follows an explicit Lands line, but only in the maintainer's own words", async () => {
    const other = (change) => pullAt(334, time, { commits: [], body: "Lands #335", ...change });
    const owner = { __typename: "User", login: "owner" };
    const by = async (change) => {
      const { said } = await at(time, {
        pulls: [pullAt(335, time), other(change), releasePull(time)],
      });
      return said(335).join();
    };
    expect(await by({ author: owner })).toContain("through #334, which is why this one is closed");
    expect(await by({})).toBe("");
    expect(await by({ author: owner, body: "- Lands #1, #2 and #335." })).toContain("now part of");
    for (const body of ["Doesn't land #335", "Lands #1, but not #335", "Lands the fix for #335"]) {
      expect(await by({ author: owner, body })).toBe("");
    }
    // Their commit is in it, but this pull request isn't.
    const commits = (messageHeadline) => [{ messageHeadline, authors: ["repeat-author"] }];
    const mixed = { author: owner, body: "Not included: #335", commits: commits("feat: x") };
    expect(await by(mixed)).toBe("");
    expect(await by({ ...mixed, body: "From #335", commits: commits("feat: x (#9)") })).toBe("");
    expect(await by({ ...mixed, body: "From #335" })).toContain("your commits");
  });

  it("waits a little for the release pull request, then goes without it", async () => {
    const soon = await at(time, { pulls: [pullAt(334, time)] });
    expect(soon.said(334)).toEqual([]);
    const later = await at("2026-12-27T12:30:00Z", { pulls: [pullAt(334, time)] });
    expect(later.said(334)[0]).toContain("It will ship in the next release.");
  });

  describe("the star", () => {
    const thanked = async (change = {}) => {
      const pulls = [releasePull(time), pullAt(334, time)];
      const here = await at(time, { pulls, ...change });
      return { ...here, body: here.said(334)[0] };
    };

    it("is asked for once a first change is in", async () => {
      const { body, again } = await thanked();
      expect(body).toContain("](https://github.com/Karthik-beta/Blinkql)");
      expect(await again()).toEqual([]);
    });

    it("isn't asked of someone who gave one, however far down the list", async () => {
      const others = Array.from({ length: 100 }, (_, n) => `fan-${n}`);
      const { body } = await thanked({ stars: [...others, "repeat-author"] });
      expect(body).toContain("now part of");
      expect(body).not.toContain(marker("star"));
    });

    it("isn't asked again for a later change", async () => {
      const pulls = [releasePull(time), pullAt(334, time)];
      pulls.push({ ...pullAt(334, time), number: 336 });
      const { said } = await at(time, { pulls });
      expect(said(336)[0]).toContain("now part of");
      expect(said(336)[0]).not.toContain(marker("star"));
    });

    it("comes straight after the good news, before the details", async () => {
      const { body } = await thanked();
      const [, second] = body.split("\n\n");
      expect(second).toContain(marker("star"));
      expect(body.indexOf(marker("star"))).toBeLessThan(body.indexOf("It will ship"));
    });

    it("turns into a celebration once the star arrives, and only once", async () => {
      const stars = ["someone-else"];
      const { said, again } = await thanked({ stars });
      stars.push("repeat-author");
      expect((await again()).map(({ method }) => method)).toEqual(["PATCH"]);
      expect(said(334)).toHaveLength(1);
      expect(said(334)[0]).not.toContain(marker("star"));
      expect(said(334)[0]).toContain(marker("starred"));
      expect(await again()).toEqual([]);
      // Taking it back is nobody's business.
      stars.pop();
      expect(await again()).toEqual([]);
    });

    it("waits with an edit until the list can be read again", async () => {
      const { find, github, again } = await thanked();
      const { rest } = github;
      github.rest = async (method, path, body) => {
        if (path.startsWith("stargazers")) throw new Error("403");
        return rest(method, path, body);
      };
      find(334).comments.push(says("owner", "/thanks Nice.", time));
      expect(await again()).toEqual([]);
      github.rest = rest;
      expect(await again()).toHaveLength(1);
    });

    it("isn't asked for when the list can't be read", async () => {
      const pulls = [releasePull(time), pullAt(334, time)];
      const here = world({ pulls, now: Date.parse(time) });
      const { rest } = here.github;
      here.github.rest = async (method, path, body) => {
        if (path.startsWith("stargazers")) throw new Error("403");
        return rest(method, path, body);
      };
      await run({ mode: "live", github: here.github, now: Date.parse(time), settings });
      expect(here.find(334).comments.at(-1).body).toContain("now part of");
      expect(here.find(334).comments.at(-1).body).not.toContain(marker("star"));
    });

    it("stays when the maintainer adds a line", async () => {
      const { find, said, again } = await thanked();
      find(334).comments.push(says("owner", "/thanks Nice.", time));
      await again();
      expect(said(334)[0]).toContain("> Nice.");
      expect(said(334)[0]).toContain(marker("star"));
    });
  });

  it("grants a wish for a first change only, and keeps it when the maintainer adds a line", async () => {
    const pulls = [releasePull(time), pullAt(334, time)];
    pulls.push({ ...pullAt(334, time), number: 336 });
    const { find, said, again } = await at(time, { pulls });
    expect(said(334)[0]).toContain("one wish");
    expect(said(336)[0]).not.toContain("one wish");
    for (const number of [334, 336])
      find(number).comments.push(says("owner", "/thanks Nice.", time));
    await again();
    expect(said(334)[0]).toContain("> Nice.");
    expect(said(334)[0]).toContain("one wish");
    expect(said(336)[0]).not.toContain("one wish");
  });

  it("carries the maintainer's own line, marked as theirs", async () => {
    const comments = [
      says("owner", "/thanks The blank dates were a good catch.\nSee you around", time),
      says("repeat-author", "/thanks myself", time),
    ];
    const pulls = [releasePull(time), pullAt(334, time, { comments })];
    const { said } = await at(time, { pulls });
    expect(said(334)[0]).toContain(
      "`Karthik-beta` wrote this for you:\n\n> The blank dates were a good catch.\n> See you around",
    );
    expect(said(334)[0]).not.toContain("myself");
  });

  it("adds a line that was written after the merge message, once", async () => {
    const pulls = [releasePull(time), pullAt(334, time)];
    const { find, said, again } = await at(time, { pulls });
    find(334).comments.push(says("owner", "/thanks A good catch.\r\nReally", time));
    expect((await again()).map(({ method }) => method)).toEqual(["PATCH"]);
    expect(said(334)).toHaveLength(1);
    expect(said(334)[0]).toContain("> A good catch.\n> Really");
    expect(await again()).toEqual([]);
  });

  it("offers one open issue in the same area that nobody has", async () => {
    const labels = (...names) => ({ labels: { nodes: names.map((name) => ({ name })) } });
    const good = labels("good first issue", "template");
    const offer = async (...issues) => {
      const pulls = [releasePull(time), pullAt(334, time)];
      const { said } = await at(time, { pulls, issues });
      return /#(\d+) is free/.exec(said(334)[0])?.[1];
    };
    const claim = [says("ann", "/claim", "2026-12-26T00:00:00Z")];
    const taken = [
      issue(1, { ...good, assignees: { nodes: [{ login: "ann" }] } }),
      issue(2, { ...good, comments: claim }),
      issue(3, { ...good, state: "CLOSED" }),
      issue(4, labels("good first issue", "area: charts")),
      issue(5, labels("template")),
      issue(6, labels("good first issue", "template", "blocked")),
    ];
    expect(await offer(...taken)).toBeUndefined();
    expect(await offer(...taken, issue(8, good), issue(7, good))).toBe("7");
  });

  it("can't be used to send a hostile title", async () => {
    const title = "feat: `<img src=x>` @everyone [x](https://evil.example) <!--\n--> \u202e";
    const { said } = await at(time, { pulls: [releasePull(time), pullAt(334, time, { title })] });
    const [text] = said(334);
    expect(text).toContain("`img src=x @everyone [x](https://evil.example) !----` is now part");
    // Everything of theirs is in one code span, where GitHub neither links nor mentions.
    expect(text.replace(/`[^`]*`/g, "")).not.toMatch(/everyone\b(?! who)|evil/);
  });

  it("never goes to a bot, the maintainer or an old pull request", async () => {
    const pulls = [312, 322, 350].map((number) => ({
      ...pullAt(number, time),
      ...{ mergedAt: time, closedAt: time },
    }));
    const old = pullAt(334, time, { createdAt: "2026-11-01T00:00:00Z" });
    const { writes } = await at("2026-12-28T00:00:00Z", { pulls: [...pulls, old] });
    expect(writes).toEqual([]);
  });
});

describe("a release message", () => {
  it("tells each person once, on their last pull request in it", async () => {
    const then = "2026-12-23T08:00:00Z";
    const v18 = release("v1.8.0", "2026-12-23T07:50:00Z", "2026-12-23T07:45:00Z");
    const pulls = [322, 279, 285, 286, 287].map((number) => pullAt(number, then));
    const { said, again } = await at(then, { pulls, releases: [v18, v17] });
    const about = (number) => said(number).filter((text) => text.includes("is out"));
    expect(about(287)).toEqual([
      expect.stringContaining("[v1.8.0](https://github.com/o/r/releases/tag/v1.8.0) is out"),
    ]);
    expect(about(287)[0]).toContain("your work is in it: #285, #286, #287");
    expect(about(287)[0]).toContain("https://blinkql.karthik.nz");
    expect([...about(285), ...about(286)]).toEqual([]);
    expect(about(279)).toHaveLength(1);
    expect(await again()).toEqual([]);
  });

  it("only counts what was merged since the release before (#334)", async () => {
    const time = "2026-12-27T14:00:00Z";
    const { said } = await at(time, { pulls: [pullAt(334, time)], releases: [v21, v2, v17] });
    const text = said(334).join();
    const v18 = release("v1.8.0", "2026-12-23T07:50:00Z", "2026-12-23T07:45:00Z");
    const pulls = [322, 287].map((number) => pullAt(number, time));
    const earlier = await at(time, { pulls, releases: [v21, v2, v18, v17] });
    const out = earlier.said(287).filter((body) => body.includes("is out"));
    expect(out).toEqual([expect.stringContaining("[v1.8.0]")]);
    expect(text).toContain("[v2.1.0]");
    expect(text).not.toContain("[v2.0.0](https://github.com/o/r/releases/tag/v2.0.0) is out");
    expect(text).toContain("It's already out, in [v2.1.0]");
  });
});

describe("credits", () => {
  it("reminds the maintainer once when a release has someone new in it", async () => {
    const time = "2026-12-27T12:00:00Z";
    const state = () => ({ pulls: [releasePull(time), pullAt(334, time)] });
    const { inbox, again } = await at(time, state(), []);
    expect(inbox.comments.map(({ body }) => body)).toEqual([
      expect.stringMatching(/pull\/350 ships work by `repeat-author`.*`pnpm credits`/),
    ]);
    expect(await again()).toEqual([]);
    expect((await at(time, state())).inbox.comments).toEqual([]);
    const none = await at("2026-12-27T13:00:00Z", { pulls: [pullAt(334, time)] }, []);
    expect(none.inbox.comments).toEqual([]);
  });

  it("lists people by their first work on main, landed work included", () => {
    const base = { base: "main", branch: "x", fork: true, body: "", commits: [] };
    const by = (login, bot = false) => ({ login, bot });
    const pulls = [
      { ...base, number: 5, author: by("ann"), created: 1, merged: 2 },
      { ...base, number: 2, author: by("ben"), created: 1, merged: null },
      { ...base, number: 3, author: by("owner"), created: 1, merged: 2, body: "Lands #2" },
      { ...base, number: 4, author: by("cat"), created: 1, merged: null },
      { ...base, number: 6, author: by("renovate", true), created: 1, merged: 2 },
      { ...base, number: 7, author: by("dan"), created: 1, merged: 2, base: "other" },
    ];
    expect(contributors(pulls, settings)).toEqual({ ben: 2, ann: 5 });
  });

  it("replaces only the README's list", () => {
    const readme =
      "# A\n<!-- contributors:start, x -->\nold\n<!-- contributors:end -->\n## Licence\n";
    const filled = fillReadme(readme, ["ann", "ben"]);
    expect(filled).toBe(
      "# A\n<!-- contributors:start, x -->\n[ann](https://github.com/ann) and [ben](https://github.com/ben).\n<!-- contributors:end -->\n## Licence\n",
    );
    expect(fillReadme(filled, ["ann", "ben"])).toBe(filled);
    expect(() => fillReadme("# A", [])).toThrow("no contributors markers");
  });
});
