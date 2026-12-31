// Asks for a missing sign-off (scripts/sign-off.ts) in a comment of its own, because an edit to the
// status comment notifies nobody. Once every commit is signed, the same comment says thank you.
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

function request({ login, number, branch, unsigned, otherEmail }) {
  const [what, has, is] =
    unsigned === 1 ? ["one commit", "has", "is"] : [`${unsigned} commits`, "have", "are"];
  const problem = otherEmail
    ? `${what} ${is} signed off with a different email from the one in the commit itself, so the check can't tell that it's you.`
    : `${what} ${has} no sign-off.`;
  return [
    `@${login}, there's something here that only you can fix: ${problem}`,
    pick(otherEmail ? mismatches : requests, `request:${login}:${number}`)({ login, number }),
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

export function autographPlan(facts, config) {
  const plan = [];
  const asking = new Set();
  for (const pull of [...facts.open, ...facts.closed]) {
    const { number, author, unsigned = 0 } = pull;
    const { login } = author;
    const isOpen = facts.open.includes(pull);
    if (!isOutside(author, config) || pull.unread) continue;
    if (pull.created < Date.parse(config.start) || !(isOpen || pull.merged)) continue;

    const before = sent(pull.comments, "sign-off");
    const signed = unsigned === 0;
    if (!before && (signed || pull.draft)) continue;
    // Without the list, an edit could lose the ask for a star or its answer.
    if (before && facts.stargazers === null) continue;
    const place = facts.stargazers?.indexOf(login) ?? -1;
    const waiting = before?.body.includes(marker("star"));
    const same = before?.body.includes(marker("signed")) === signed;
    if (before && same && !(waiting && place >= 0)) continue;

    const change = { login, number, stars: facts.stargazers?.length };
    let star;
    if (before?.body.includes(marker("starred")) || (waiting && place >= 0)) {
      star = marker("starred") + celebrate({ ...change, stars: place + 1 || change.stars });
    } else if (
      waiting ||
      (!before &&
        facts.stargazers &&
        place < 0 &&
        !asking.has(login) &&
        !askedForStar(facts, login))
    ) {
      asking.add(login);
      star = marker("star") + nudge(change);
    }
    const text = signed
      ? `${marker("signed")}${pick(thanks, `signed:${login}:${number}`)({ login })}\n\nEvery commit is signed. Thank you, @${login}.`
      : request({ ...pull, login });
    const body = fromBot([text, ...(star ? ["---", star] : [])].join("\n\n"));
    if (before) {
      plan.push({ type: "edit", number, id: before.id, body: marker("sign-off") + body });
    } else plan.push(post(number, "sign-off", body));
  }
  return plan;
}
