// Decides whom to thank once their work is on main or in a release. Like the helper, it works only
// from the facts it's given, and looks at every recent merge, so a missed event loses nothing.
import {
  askedForStar,
  claims,
  holderAt,
  isOutside,
  isRelease,
  isTeam,
  landing,
  marker,
  sent,
} from "./core.js";
import { labelsFor, post } from "./helper.js";
import * as say from "./messages.js";
import { ask, celebrate } from "./star.js";

const MINUTE = 60_000;

/** The maintainer's last "/thanks …" on a pull request. Nobody else's counts. */
function personalLine(pull, config) {
  const lines = pull.comments
    .filter(({ author }) => isTeam(author, config))
    .map(({ body }) => /^\s*\/thanks\s+([\s\S]+)$/i.exec(body)?.[1].trim());
  return lines.filter(Boolean).at(-1)?.slice(0, 500);
}

/** An open issue in the same area that nobody has taken. */
function nextIssue(pull, facts, now, config) {
  const areas = [...pull.labels, ...labelsFor(pull, config)].filter((label) =>
    config.areaLabels.some(([, area]) => area === label),
  );
  const free = facts.issues.filter(
    ({ number, open, unread, labels, assignees, comments }) =>
      open &&
      !unread &&
      !labels.includes("blocked") &&
      assignees.length === 0 &&
      !holderAt(claims(comments), now) &&
      labels.some((label) => config.offered.includes(label)) &&
      labels.some((label) => areas.includes(label)) &&
      !facts.open.some(({ issues }) => issues.includes(number)),
  );
  return free.map(({ number }) => number).sort((a, b) => a - b)[0];
}

export function thanksPlan(facts, now, config, credited = []) {
  const start = Date.parse(config.start);
  const release = facts.open.find((pull) => isRelease(pull, config))?.number;
  const landed = facts.closed
    .filter(({ created, unread }) => created >= start && !unread)
    .map((pull) => ({ pull, landing: landing(pull, facts.closed, config) }))
    .filter(({ landing }) => landing);
  const plan = [];
  const firsts = contributors(facts.closed, config);

  for (const { pull, landing } of landed) {
    const before = sent(pull.comments, "thanks");
    const personal = personalLine(pull, config);
    // A line written after the merge is added to the message that's there.
    const added = personal && !before?.body.includes(say.personalNote(personal));
    const { login } = pull.author;
    const place = facts.stargazers?.indexOf(login) ?? -1;
    const asked = before?.body.includes(marker("star"));
    if (before && !added && !(asked && place >= 0)) continue;
    // Without the list, an edit could lose the ask or its answer. The next run tries again.
    if (before && facts.stargazers === null) continue;
    const shipped = facts.releases.findLast(({ cut }) => cut >= landing.at);
    // The release pull request appears a moment after the merge, so give it time.
    if (!release && !shipped && now - landing.at < 30 * MINUTE) continue;
    // The ask is made once, turns into thanks when the star arrives, and never comes back.
    const change = { login, number: pull.number, title: pull.title };
    const first = firsts[login] === pull.number && !askedForStar(facts, login);
    const wanted = facts.stargazers && (before ? asked : first);
    let star;
    if (place >= 0 && (asked || before?.body.includes(marker("starred")))) {
      star = marker("starred") + celebrate({ ...change, stars: place + 1 });
    } else if (wanted && place < 0) {
      star = marker("star") + ask({ ...change, stars: facts.stargazers.length });
    }
    const wish = before ? before.body.includes(config.wish) : firsts[login] === pull.number;
    const body = say.thanks(login, {
      ...{ title: pull.title, via: landing.via, credited: landing.credited, release, shipped },
      idea: nextIssue(pull, facts, now, config),
      personal,
      wish: wish ? config.wish : undefined,
      star,
    });
    plan.push(
      before
        ? { type: "edit", number: pull.number, id: before.id, body: marker("thanks") + body }
        : post(pull.number, "thanks", body),
    );
  }

  // Newest first, so each release holds what landed after the one that follows it here.
  facts.releases.forEach(({ tag, name, url, cut, published }, i) => {
    const previous = facts.releases[i + 1];
    if (!previous || published < start) return;
    const inside = landed.filter(({ landing }) => landing.at <= cut && landing.at > previous.cut);
    for (const login of new Set(inside.map(({ pull }) => pull.author.login))) {
      const theirs = inside.map(({ pull }) => pull).filter(({ author }) => author.login === login);
      const key = `release:${tag}`;
      if (theirs.some(({ comments }) => sent(comments, key))) continue;
      const numbers = theirs.map(({ number }) => number).sort((a, b) => a - b);
      plan.push(post(numbers.at(-1), key, say.released(login, { name, url }, numbers)));
    }
  });

  const missing = new Set(landed.map(({ pull }) => pull.author.login));
  for (const login of credited) missing.delete(login);
  const key = `credits:${release}:${[...missing].sort().join(",")}`;
  if (release && missing.size > 0 && !sent(facts.inbox.comments, key)) {
    plan.push({
      type: "alert",
      key,
      body: marker(key) + say.alerts.credits(release, [...missing]),
    });
  }
  return plan;
}

/** Everyone whose work is on main, by the number of their first pull request that got there. */
export function contributors(pulls, config) {
  const first = new Map();
  for (const pull of [...pulls].sort((a, b) => a.number - b.number)) {
    const { login } = pull.author;
    if (!isOutside(pull.author, config) || first.has(login)) continue;
    if (landing(pull, pulls, config)) first.set(login, pull.number);
  }
  return Object.fromEntries(first);
}
