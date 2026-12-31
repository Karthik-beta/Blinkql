// Asks for a missing sign-off (scripts/sign-off.ts) in a comment of its own, because an edit to the
// status comment notifies nobody. Once every commit is signed, another says thank you. If unsigned
// commits arrive after that, it asks again.
//
// Add a request or a thank-you anywhere below. Each comes before the plain explanation, so it may
// leave out how, but never make fun of the author or repeat a pull request's own text.
import { config } from "./config.js";
import { askedForStar, isOutside, marker, sent } from "./core.js";
import { pick } from "./duck.js";
import { post } from "./helper.js";
import { signed as fromBot } from "./messages.js";
import { celebrate, nudge } from "./star.js";

const code = (language, ...lines) => [`\`\`\`${language}`, ...lines, "```"].join("\n");

export const requests = [
  ({ login }) =>
    `🎸 **Backstage, five minutes to go.** The crowd is humming and the lights are warm. One thing is missing: \`${login}\`'s autograph.`,
  () =>
    "🖼️ **Museum desk.** Your piece arrived in perfect condition. We hang nothing without the artist's signature, and there's a space for it in the corner.",
  ({ login }) =>
    code(
      "sql",
      "SELECT work, signature FROM pull_requests",
      `WHERE author = '${login}';`,
      "",
      "--  work: here, thank you",
      "--  signature: NULL",
    ),
  () =>
    "📦 **Parcel for `main`.** Handle with care. The courier needs a signature, is happy to wait, and has brought a book.",
  () =>
    code(
      "text",
      "PRE-FLIGHT CHECKLIST",
      "✓ wings",
      "✓ snacks",
      "✓ duck, seated, belt fastened",
      "◌ captain's signature",
    ),
  () =>
    "🦆 The Notary Duck has put on the small glasses, inked the stamp, and opened the big book at your page. One line is empty.",
  ({ number }) =>
    `🔍 **The Case of the Unsigned Letter, file ${number}.** "Careful work," said the detective, turning it over. "And no name. We must find whoever wrote this, and thank them."`,
  () =>
    "🎨 Every painting has a little squiggle in the corner. It's the smallest part, it takes a second, and it's the part that says *I made this*.",
  () =>
    "🪄 The spell is written and the candles are lit. Old magic has only one rule: whoever cast it must say their name.",
  () =>
    "> Code drifts like a cloud.\n> The duck holds out a small pen.\n> One line, then blue sky.",
  ({ login }) => code("diff", "  a pull request", `+ signed, ${login}`),
  () =>
    "📚 **From the library.** We'd love to put this on the shelf. The card in the back has a line for the author, and the librarian has already found you a pen.",
  () =>
    "🎬 The credits are rolling, the music swells, and where the name should be, there's a gap. The audience is staying in its seats.",
  () =>
    "🏺 A thousand years from now, somebody digs up this commit and asks who made it. Let's leave them a clue.",
];

/** For commits that are signed, but with another email than their own. */
export const mismatches = [
  () =>
    "🦆 The Notary Duck has held both pages up to the light. Lovely handwriting, twice. Two different email addresses.",
  () =>
    "🔍 **The Case of the Two Addresses.** The letter is signed, and beautifully. But the envelope came from somewhere else, and the detective likes things to match.",
  () => code("diff", "- made by:   you, at one address", "+ signed by: you, at another address"),
  () =>
    "📦 **Parcel for `main`.** It's signed, thank you! The name on the box and the name on the form live in different houses, so the courier is reading the form again.",
  () =>
    "🎭 The plot twist in act three: the author and the signer were the same person all along. Only their email addresses hadn't met.",
];

export const thanks = [
  ({ login }) =>
    `🎸 **Signed!** \`${login}\` came out for an encore, and the crowd has gone home happy.`,
  () => "🖼️ **Signed.** The label is up, the light is on, and somebody is already nodding at it.",
  ({ login }) =>
    `${code("sql", "SELECT signature FROM pull_requests", `WHERE author = '${login}';`, "", "--  signature: ✍️")}\n\nNo more \`NULL\`.`,
  () => "📦 **Signed for.** The courier was sorry to go. It was getting to the good chapter.",
  () =>
    "🦆 *Stamp.* The Notary Duck closes the big book, and takes off the small glasses. All done.",
  () => '🔍 **Case closed.** "It was the author all along," said the detective. It usually is.',
  () => "🪄 The name was spoken, and every candle turned green.",
  () => "🎬 The gap in the credits is filled. Somebody in row four is crying a little.",
];

/** A branch name is the author's own text, so only a plain one is repeated. */
const branchName = (branch) => (/^\w[\w./-]{0,99}$/.test(branch) ? branch : "your-branch");

function request({ login, number, branch, unsigned, otherEmail, round }) {
  const [what, has, is] =
    unsigned === 1 ? ["one commit", "has", "is"] : [`${unsigned} commits`, "have", "are"];
  const problem = otherEmail
    ? `${what} ${is} signed off with a different email from the one in the commit itself, so the check can't tell that it's you.`
    : `${what} ${has} no sign-off.`;
  return [
    `@${login}, there's something here that only you can fix: ${problem}`,
    pick(
      otherEmail ? mismatches : requests,
      `request:${login}:${number}:${round}`,
    )({ login, number }),
    "**What it is:** a `Signed-off-by` line in each commit, with the same email as the commit. It says that you wrote the change, or have the right to submit it ([the full text](https://developercertificate.org) is short). Nobody can sign for you, and it can't be merged without it.",
    "**How to add it:** in the clone you pushed from, run these. They also bring your branch up to date.",
    code(
      "sh",
      `git fetch https://github.com/${config.repo}.git main`,
      `git switch ${branchName(branch)}`,
      "# Sign with the email that your commits already have",
      'git config user.email "$(git log -1 --no-merges --format=%ae)"',
      "git rebase --signoff FETCH_HEAD",
      "git push --force-with-lease",
    ),
    "If Git stops halfway or says something strange, paste it here and you'll get help. Next time, `git commit -s` signs as you go.",
  ].join("\n\n");
}

/** How many times the bot has sent this kind of message here. */
function rounds(comments, kind) {
  let count = 0;
  while (sent(comments, `${kind}:${count + 1}`)) count++;
  return count;
}

export function autographPlan(facts, config) {
  const plan = [];
  const asking = new Set();
  for (const pull of [...facts.open, ...facts.closed]) {
    const { number, author, comments, unsigned } = pull;
    const { login } = author;
    if (!isOutside(author, config) || pull.unread) continue;
    if (pull.created < Date.parse(config.start)) continue;
    const place = facts.stargazers?.indexOf(login) ?? -1;
    const change = { login, number, stars: facts.stargazers?.length };

    // The message that asked for a star is the one that celebrates it, even after the merge.
    const ask = sent(comments, "sign-off:1");
    const [before, asked] = ask?.body.split(marker("star")) ?? [];
    if (asked && place >= 0) {
      const star = marker("starred") + celebrate({ ...change, stars: place + 1 });
      plan.push({ type: "edit", number, id: ask.id, body: before + fromBot(star) });
    }

    if (!facts.open.includes(pull)) continue;
    const requested = rounds(comments, "sign-off");
    const thanked = rounds(comments, "signed");
    if (unsigned === 0 && requested > thanked) {
      const thankYou = pick(thanks, `signed:${login}:${number}:${requested}`)({ login });
      const text = `${thankYou}\n\nEvery commit is signed. Thank you, @${login}.`;
      plan.push(post(number, `signed:${thanked + 1}`, fromBot(text)));
    } else if (unsigned > 0 && requested === thanked && !pull.draft) {
      const parts = [request({ ...pull, login, round: requested + 1 })];
      if (facts.stargazers && place < 0 && !asking.has(login) && !askedForStar(facts, login)) {
        asking.add(login);
        parts.push("---", marker("star") + nudge(change));
      }
      plan.push(post(number, `sign-off:${requested + 1}`, fromBot(parts.join("\n\n"))));
    }
  }
  return plan;
}
