// What the gate and the helper both need to know about people, claims and text.

const DAY = 86_400_000;
export const CLAIM_DAYS = 7;

/** Someone who isn't on the team or a bot. A deleted account counts as a bot. */
export const isOutside = (person, { team }) => !person.bot && !team.includes(person.login);
export const isTeam = (person, { team }) => !person.bot && team.includes(person.login);

/** A release pull request. A fork can copy the branch's name, so it has to be this repository's. */
export const isRelease = ({ fork, branch }, { releaseBranch }) =>
  !fork && branch.startsWith(releaseBranch);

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

/** A table's entry for a word that anyone could have written, such as "constructor". */
export const lookUp = (table, word) => (Object.hasOwn(table, word ?? "") ? table[word] : undefined);

/** Text without HTML comments, such as the template's hints. */
export const visible = (text) => text.replace(/<!--[\s\S]*?(-->|$)/g, "");

/** Every message starts with a hidden key, which is the only record that it was sent. */
export const marker = (key) => `<!-- contributor-bot:${key} -->\n`;

/** The bot's message with this key. Only its own count, and only at the start: text can be copied. */
export const sent = (comments, key) =>
  comments.find(
    ({ author, body }) =>
      author.bot && author.login === "github-actions" && body.startsWith(marker(key)),
  );
