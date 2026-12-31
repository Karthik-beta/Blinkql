// Every word the bot says. Names come from GitHub logins. Titles, comments and other people's text
// are never repeated here as they are.
import { config } from "./config.js";
import { lookUp } from "./core.js";

const { project, repo, team } = config;
const [maintainer] = team;

/** "Thursday 31 December", in UTC. */
export const day = (at) =>
  new Intl.DateTimeFormat("en-GB", {
    ...{ weekday: "long", day: "numeric", month: "long", timeZone: "UTC" },
  })
    .format(at)
    .replace(",", "");

export const signed = (text) =>
  `${text}\n\n<sub>I'm ${project}'s bot, so this message is automatic. People read the replies.</sub>\n`;

const pullMain = `git pull --no-rebase https://github.com/${repo}.git main`;

/** The one comment that is kept up to date. `state` says where the pull request stands. */
export function status(login, { first, turn, due, checks, branch, duplicate, number, visitor }) {
  const hello = first
    ? `Hello @${login}, and welcome! Thank you for your first pull request to ${project}.`
    : `Hello @${login}, thank you for this pull request.`;
  const review = {
    draft: "this is a draft, so nobody will review it until you mark it as ready.",
    first: `the maintainer reviews every pull request, and aims to reply by ${day(due)} (UTC).`,
    late: "the first reply is late, which is on our side. The maintainer has been told.",
    ours: "it's the maintainer's turn.",
    yours: "it's your turn. The maintainer has replied.",
    approved: "the maintainer has approved it. Thank you!",
  }[turn];
  const lines = [`- **Review:** ${review}`];

  if (checks.state === "waiting") {
    lines.push(
      "- **Checks:** waiting for the maintainer. GitHub holds them until someone here approves them. It does this for newcomers, and it says nothing about your work.",
    );
  } else if (checks.state === "running") lines.push("- **Checks:** running.");
  else if (checks.state === "passed") lines.push("- **Checks:** all passed.");
  else if (checks.state === "failed") {
    lines.push("- **Checks:** some failed. Here is what they mean:");
    for (const { name, meaning, command } of checks.failed) {
      lines.push(`  - \`${name}\`: ${meaning}.${command ? ` Run \`${command}\`.` : ""}`);
    }
    lines.push(
      `  - For the exact lines, run ${config.explain(number)} or open the [checks](https://github.com/${repo}/pull/${number}/checks).`,
    );
  }

  if (branch === "conflicts") {
    lines.push(
      `- **Branch:** it conflicts with \`main\`. Run \`${pullMain}\`, fix the files that Git lists, then commit and push. If you get stuck, ask here.`,
    );
  } else if (branch === "behind") {
    lines.push(`- **Branch:** it needs the latest \`main\`. Run \`${pullMain}\`, then push.`);
  } else if (branch === "behind-ours") {
    lines.push(
      "- **Branch:** it needs the latest `main`, but you don't have to do anything. The maintainer can update it for you.",
    );
  }
  if (duplicate) {
    lines.push(
      `- **Two pull requests:** #${duplicate} is yours too, and looks like the same change. Which one should be reviewed? Please close the other.`,
    );
  }
  const text = [
    hello,
    lines.join("\n"),
    ...(visitor ? [visitor] : []),
    "I keep this comment up to date while the pull request is open.",
  ];
  return signed(text.join("\n\n"));
}

export const late = (login) =>
  signed(
    `Hello @${login}. We aim to reply within 48 hours, and we haven't. I'm sorry: that's on our side, not yours. I've just told the maintainer, and you don't need to do anything.`,
  );

export const reminder = (login) =>
  signed(
    `Hello @${login}. There's a reply here for you, and there's no rush. If anything is unclear or you're stuck, ask here and you'll get help.\n\nIf you've run out of time, that's fine too. Say so, and the maintainer can finish it with you, with you credited as the author. This pull request stays open either way.`,
  );

export const claimed = (login, issue, until, { pull, assignee }) =>
  signed(
    [
      `@${login}, this is yours until ${day(until)} (UTC). Put \`Closes #${issue}\` in your pull request, and ask here if anything is unclear.`,
      ...(pull ? [`#${pull} is already open for this issue, so please look at it first.`] : []),
      ...(assignee
        ? [`It's also assigned to \`${assignee}\`, so please agree with them before you start.`]
        : []),
    ].join("\n\n"),
  );

export const oneAtATime = (login, held) =>
  signed(
    `Thank you, @${login}. One at a time, please: you already have #${held}, so this one stays open for someone else. Comment \`/claim\` here again once #${held} is merged or closed.`,
  );

export const stillYours = (login, until) =>
  signed(`@${login}, this is already yours until ${day(until)} (UTC).`);

export const taken = (login, holder, until) =>
  signed(
    `Thank you, @${login}. \`${holder}\` has claimed this until ${day(until)} (UTC). If it's free after that, comment \`/claim\` again. Until then, here are [other issues that need someone](https://github.com/${repo}/issues?q=is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22%2C%22help+wanted%22+-label%3Ablocked).`,
  );

export const claimOver = (login) =>
  signed(
    `@${login}, your 7 days on this are over, so anyone can claim it now. Still working on it? Comment \`/claim\` and it's yours again.`,
  );

export const claimMerged = (login, pull, closed) =>
  signed(
    closed
      ? `@${login}, #${pull} has just been merged and closes this issue, which you had claimed. I'm sorry if you had already started. If your work adds something, please say so here.`
      : `@${login}, #${pull} has just been merged and touches this issue, which you've claimed. Please look at it before you go on, in case it changes what's left to do.`,
  );

/** A title as an unformatted quote: nothing in it can link, mention, hide or format anything. */
function quote(title) {
  const words = title
    .replace(/^\w+(\([^)]*\))?!?:\s*/, "")
    .replace(/[`<>\p{C}]/gu, "")
    .trim();
  return `\`${words.length > 120 ? `${words.slice(0, 120)}…` : words || "your change"}\``;
}

/** What each type of change does for the people who use the project. */
const benefits = {
  feat: "so everyone who uses it can do something new",
  fix: "so nobody else runs into that problem",
  perf: "so it's faster for everyone who uses it",
  docs: "so it's easier for the next person to find their way",
  test: "so that part keeps working for everyone who uses it",
};

/** The maintainer's own words. The rest of the message is the bot's, so these are marked. */
export const personalNote = (text) =>
  [
    `\`${maintainer}\` wrote this for you:`,
    "",
    ...text.split(/\r?\n/).map((line) => `> ${line}`),
  ].join("\n");

export function thanks(
  login,
  { title, via, credited, release, shipped, idea, personal, wish, star },
) {
  const benefit =
    lookUp(benefits, /^\w+/.exec(title)?.[0]) ?? "so it's easier to keep in good shape";
  const lines = [`Thank you, @${login}! ${quote(title)} is now part of ${project}, ${benefit}.`];
  if (star) lines.push(star);
  if (via) {
    const author = credited ? ", with you as the author of your commits" : "";
    lines.push(`It reached \`main\` through #${via}${author}, which is why this one is closed.`);
  }
  if (shipped) lines.push(`It's already out, in [${shipped.name}](${shipped.url}).`);
  else lines.push(`It will ship in the next release${release ? `, #${release}` : ""}.`);
  if (personal) lines.push(personalNote(personal));
  if (idea) {
    lines.push(
      `If you'd like another, #${idea} is free and in the same area. Comment \`/claim\` there to take it.`,
    );
  }
  if (wish) lines.push(wish);
  return signed(lines.join("\n\n"));
}

export const released = (login, { name, url }, pulls) =>
  signed(
    `@${login}, [${name}](${url}) is out, and your work is in it: ${pulls.map((n) => `#${n}`).join(", ")}. Thank you!\n\nYou can use it at ${config.site}. If you don't see it there yet, the site is still updating.`,
  );

// To the maintainer only.
export const inboxTitle = "Contributors are waiting for a reply";
export const inbox = `This is where ${project}'s bot tells @${maintainer} that a contributor is waiting. It adds a comment for each new case, so leave this open or closed as you like, and mute it to stop the notifications.`;

const link = (number) => `https://github.com/${repo}/pull/${number}`;
export const alerts = {
  credits: (number, logins) =>
    `@${maintainer}, ${link(number)} ships work by ${logins.map((login) => `\`${login}\``).join(", ")}, not yet listed as a contributor. Before you merge it, run \`${config.credits.update}\` and open that change as a pull request.`,
  approve: (number, login) =>
    `@${maintainer}, the checks on ${link(number)} by \`${login}\` wait for your approval. Read the change first, above all anything in \`.github/\`, \`scripts/\` or \`package.json\`.`,
  late: (number, login, since) =>
    `@${maintainer}, ${link(number)} by \`${login}\` has waited for your reply since ${day(since)} (UTC), which is more than 48 hours.`,
  update: (number, login) =>
    `@${maintainer}, you approved ${link(number)} by \`${login}\`, but it needs the latest \`main\`. They allow you to edit the branch, so you can press **Update branch**.`,
};
