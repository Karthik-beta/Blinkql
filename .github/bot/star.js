// The one time a contributor is asked for a star: on their first change that lands, or earlier if
// the bot has to ask for a sign-off (autograph.js), and only if they haven't given one. When the star arrives, the bot turns its own comment into a celebration.
//
// Add a scene or an arrival anywhere below. A star is never paid for: nothing here may offer
// anything for one, make fun of the contributor, or repeat a pull request's own text.
import { config } from "./config.js";
import { pick } from "./duck.js";

const link = (words) => `[${words}](https://github.com/${config.repo})`;
const code = (language, ...lines) => [`\`\`\`${language}`, ...lines, "```"].join("\n");
const quote = (...lines) => lines.map((line) => `> ${line}`.trimEnd()).join("\n");

/** What they did, by the type in the title, to follow "you". */
export const deeds = {
  feat: "built something new",
  fix: "caught a bug",
  docs: "made things clearer",
  perf: "made it faster",
  test: "left the bugs fewer places to hide",
  refactor: "tidied the engine room",
  other: "made this place better",
};
const deedOf = (title) => deeds[/^\w+/.exec(title)?.[0]] ?? deeds.other;

/** Each gets the login, the number, what they did, today's stars, and what theirs would make it. */
export const scenes = [
  ({ login, did }) =>
    `${code("sql", "SELECT login, deed, star FROM heroes", `WHERE login = '${login}';`, "", `--  deed: ${did}`, "--  star: NULL")}\n\nOne of these columns is ${link("easier to fix")} than the other was.`,
  ({ stars, next }) =>
    `${code("diff", `- stars: ${stars}`, `+ stars: ${next}`)}\n\nThe smallest diff you'll ever ship. No tests, no sign-off, no duck. ${link("Apply the patch")}?`,
  ({ did }) =>
    `<details>\n<summary>🚪 Do not open this door.</summary>\n\nYou opened it. Of course you did. That's the same curiosity that ${did}.\n\nBehind the door there's only ${link("a small button shaped like a star")}. It's a bit dusty.\n\n</details>`,
  ({ did, number }) =>
    `**The Case of the Missing Star, chapter ${number}.** It was raining on \`main\`. A stranger walked in, ${did}, and left without a word. On the desk: one merged branch. In the sky: ${link("a gap, exactly star-shaped")}.`,
  ({ next }) =>
    `${code("text", "      ★            ★", "            ★", "   ★                  ★", "         ( ? )", "      ★            ★")}\n\nAstronomers have predicted ${link(`star number ${next}`)} for years. The calculations point at you.`,
  ({ did }) =>
    `${code("mermaid", "pie title What this repository still needs from you", '  "More work" : 1', '  "Snacks" : 1', '  "One star" : 98')}\n\nYou've already ${did}. The other slices are rounding errors, but ${link("the big one")} is real.`,
  ({ login }) =>
    `**Lost:** one star. Small, yellow, answers to "click". Last seen near the top right of ${link("this page")}. If found, please press gently. The search party is led by \`${login}\`, who doesn't know it yet.`,
  ({ number, did }) =>
    `${code("text", "✓ read the code", `✓ ${did}`, "✓ survived review", `✓ merged #${number}`, "◌ star ............ waiting for a human")}\n\nThe last step can't be automated. We tried. ${link("It wants you")}.`,
  ({ did }) =>
    `*(whispering)* And here we see a contributor in the wild. They've just ${did}, and they're resting. If we stay very quiet, they may approach ${link("the star button")}. Marvellous. Nobody move.`,
  ({ next }) =>
    `A ransom note, made of letters cut from old changelogs:\n\n${quote("wE hAvE yOUr sTaR.", "iT iS wArM aNd wELL fEd.", `cOmE aLoNe tO ${link("tHe bUtToN")}.`, `aSk fOr nUmBeR ${next}.`, "", "— tHe dUcK")}`,
  ({ login, did }) =>
    `**Dear Diary,** today \`${login}\` ${did}. I'm a bot, so I felt nothing. Then I checked ${link("the stars")}, and theirs wasn't there, and I felt something after all. It may have been a cron job.`,
  ({ did }) =>
    `The jury has seen the evidence, and you ${did}. We find you **guilty of being wonderful**. The sentence is ${link("one click")}, to be served at a time of your choosing.`,
  ({ next }) =>
    `**Speedrun category: Star%.** Current record: 0.4 seconds, set by a cat on a keyboard. Glitches allowed. ${link("Your run starts here")}, as runner number ${next}.`,
  ({ did }) =>
    `**A recipe for one happy maintainer**\n\n- 1 person who ${did} *(done, thank you)*\n- 1 pinch of courage *(done)*\n- ${link("1 star")}, freshly clicked *(we're out)*\n\nServes everybody. Don't stir.`,
  ({ number, did }) =>
    `**Museum label, room ${number}**\n\n${quote("*Untitled (Absence of Star)*", "Mixed media: air, longing, one unpressed button.", "", `The artist ${did}, then left the piece unfinished. Visitors are invited to ${link("complete the work")}.`)}`,
  ({ stars }) =>
    `**Weather for this repository:** ${stars} stars tonight, clear skies, and a warm front moving in from your pull request. There's a good chance of ${link("one more by morning")}.`,
  ({ did }) =>
    `You're in a dark repository. You have ${did}. To the north is another issue. To the east is a duck. Above you, ${link("something glitters")}.\n\n${code("text", "> look up_")}`,
  ({ login }) =>
    `${code("sql", "BEGIN TRANSACTION;", `INSERT INTO stargazers VALUES ('${login}');`, "-- COMMIT;  permission denied: only you can run this line")}\n\nWe got as far as we could. ${link("Commit it")}?`,
  ({ next }) =>
    `I ran the numbers. Then I ran them again, because I'm a bot and I like it. ${link("A star from you")} would make ${next}. That's a lovely number. I've told the other numbers, and they're jealous.`,
  ({ did }) =>
    `**Post-incident review**\n\n- **What went well:** you ${did}.\n- **What went wrong:** ${link("the star")} remains unpressed.\n- **Root cause:** nobody asked.\n- **Action:** asking. Hello!`,
  ({ next }) =>
    `Press ${link("the star")}, and three things happen. A counter says ${next}. A person far away smiles at a phone. And I get to rewrite this message, which is the best part of my day.`,
  ({ did }) =>
    `**Personal ad.** Open source project, two moods, all SQL. Likes: long queries on the beach, people who ${did}. Seeks: ${link("one star")}, for looking at.`,
  ({ number }) =>
    `Two roads diverged after #${number}:\n\n1. Close this tab and go on with your excellent life.\n2. ${link("Press the star")}, *then* close this tab and go on with your excellent life.\n\nThe second is four pixels longer.`,
  ({ did }) =>
    `The duck saw that you ${did}. The duck has said nothing since. It just keeps looking at ${link("the star button")}, then at you, then at the button.`,
  ({ next }) =>
    `${code("text", "ERROR 1138: constellation is incomplete", `  expected ${next} stars, found ${next - 1}`, "  hint: there's a human reading this error")}\n\n${link("Resolve")} · ~~Retry~~ · ~~Blame DNS~~`,
];

/** The same ask, for somebody who is about to sign their commits. Nothing has been merged yet. */
export const nudges = [
  () =>
    `While you have the pen out, there's ${link("a second dotted line")}. It's shaped like a star, and it needs no rebase.`,
  ({ stars, next }) =>
    `${code("diff", `- stars: ${stars}`, `+ stars: ${next}`)}\n\nThis one needs no signature at all. ${link("One click")}, and it's shipped.`,
  () =>
    `The duck would also like ${link("an autograph for its own collection")}. It accepts one format: small, yellow, five points.`,
  ({ next }) =>
    `While Git is rebasing, look up. There's room for ${link(`star number ${next}`)}, just left of the moon.`,
  () =>
    `**P.S.** Autographs go in the commits. ${link("Stars go here")}. The bot gets quietly emotional about both.`,
  () =>
    `${code("text", "signature .... needs a terminal", "star ......... needs one finger")}\n\nIf the first one is putting up a fight, ${link("the second")} is a lovely warm-up.`,
  ({ next }) =>
    `The guest book by the door has ${next - 1} entries. ${link("Yours would be the next")}. You don't have to write anything. It's all stars.`,
  ({ login }) =>
    `${code("sql", "SELECT count(*) FROM stargazers", `WHERE login = '${login}';`, "", "--  0")}\n\nThat query is correct. ${link("The data could be better")}.`,
];

/** What the ask turns into. `stars` is the count with theirs in it. */
export const arrivals = [
  ({ login }) =>
    `⭐ **This message used to ask for something.** Then \`${login}\` looked up. I've been waiting to write this version.`,
  ({ stars }) =>
    `${code("text", "      ★            ★", "            ★", "   ★                  ★", "           ★   <- new!", "      ★            ★")}\n\nThe astronomers are hugging. That's ${stars} now.`,
  ({ login }) =>
    `**Case closed.** The missing star was with \`${login}\` all along. The detective has put away the raincoat. It has stopped raining on \`main\`.`,
  ({ stars }) =>
    `${code("diff", `- stars: ${stars - 1}`, `+ stars: ${stars}`)}\n\nMerged without review. ⭐`,
  () =>
    "⭐ The duck has seen it. The duck has told the pond. There's a small parade, and it's blocking traffic.",
  () =>
    "**Breaking:** button pressed. Witnesses describe the click as confident, yet tender. More at eleven. ⭐",
  ({ login }) =>
    `${code("sql", "SELECT star FROM heroes", `WHERE login = '${login}';`, "", "--  ⭐")}\n\nNo more \`NULL\`. The database slept well.`,
  ({ stars }) =>
    `⭐ ${stars}! I said it would be a lovely number, and look at it. Look at it *shine*.`,
  () =>
    "⭐ I'm only a bot, and I'm not supposed to have a favourite moment. This comment was edited by a very happy cron job.",
  () =>
    "**Museum notice:** *Untitled (Absence of Star)* has been completed by the artist, and moved to the good room. ⭐",
];

const words = ({ login, number, title, stars }) => ({
  ...{ login, number, stars, next: stars + 1, did: deedOf(title ?? "") },
});

const promise =
  "<sub>Only if you like it here. Your work counts just the same, and I'll never ask twice.</sub>";
const askWith = (list) => (change) =>
  `${pick(list, `star:${change.login}:${change.number}`)(words(change))}\n\n${promise}`;

export const ask = askWith(scenes);
export const nudge = askWith(nudges);

export const celebrate = (change) =>
  pick(arrivals, `arrival:${change.login}:${change.number}`)(words(change));
