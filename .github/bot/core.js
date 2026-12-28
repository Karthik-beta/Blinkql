// What the gate and the helper both need to know about people, claims and text.

const DAY = 86_400_000;
export const CLAIM_DAYS = 7;

/** Someone who isn't on the team or a bot. A deleted account counts as a bot. */
export const isOutside = (person, { team }) => !person.bot && !team.includes(person.login);
export const isTeam = (person, { team }) => !person.bot && team.includes(person.login);

/** GraphQL's author as the rest of the bot uses it. */
export const person = (author) => ({
  login: author?.login ?? "ghost",
  bot: author?.__typename !== "User",
});

export const comment = ({ databaseId, author, body, createdAt }) => ({
  id: databaseId,
  author: person(author),
  body: body ?? "",
  at: Date.parse(createdAt),
});

/**
 * What became of each /claim on an issue, oldest first. An issue is held by one person at a time,
 * for 7 days, and the comments are the only record, so every run works out the same answer.
 */
export function claims(comments) {
  const all = [];
  for (const { id, author, body, at } of comments) {
    if (author.bot || !/^\s*\/claim\s*$/im.test(body)) continue;
    const holder = holderAt(all, at);
    all.push({ id, login: author.login, at, until: at + CLAIM_DAYS * DAY, holder });
  }
  return all;
}

/** The claim that held an issue at a moment. A claim made while another held it never counts. */
export const holderAt = (all, now) =>
  all.find(({ at, until, holder }) => !holder && at <= now && now < until);

/** Text without HTML comments, such as the template's hints. */
export const visible = (text) => text.replace(/<!--[\s\S]*?(-->|$)/g, "");
