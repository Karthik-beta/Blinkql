// One run of the helper: read everything, plan, then send. It never looks at the event that started
// it, so a run that was missed or cancelled is made up for by the next one.
//
//   BOT_MODE=live GITHUB_TOKEN=… node .github/bot/bot.js     any other BOT_MODE only says what it
//                                                            would have done, in the job summary
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { autographPlan } from "./autograph.js";
import { config } from "./config.js";
import { marker } from "./core.js";
import { readFacts } from "./facts.js";
import { client } from "./github.js";
import { helperPlan } from "./helper.js";
import * as say from "./messages.js";
import { thanksPlan } from "./thanks.js";

async function send(action, facts, github, settings) {
  const { type, number, body } = action;
  if (type === "labels") {
    await github.rest("POST", `issues/${number}/labels`, { labels: action.labels });
  } else if (type === "edit") {
    await github.rest("PATCH", `issues/comments/${action.id}`, { body });
  } else if (type === "comment") {
    await github.rest("POST", `issues/${number}/comments`, { body });
  } else {
    facts.inbox.number ??= (
      await github.rest("POST", "issues", {
        title: say.inboxTitle,
        body: marker("inbox") + say.inbox,
        assignees: settings.team.slice(0, 1),
      })
    ).number;
    await github.rest("POST", `issues/${facts.inbox.number}/comments`, { body });
  }
}

/** One planned action for the job summary, in a code block that nothing in it can close. */
function describe({ type, number, labels, body }) {
  const where = type === "alert" ? "the maintainer's issue" : `#${number}`;
  const text = labels ? labels.join(", ") : body;
  return `### ${type} on ${where}\n\n~~~~~~text\n${text.replaceAll("~~~", "")}\n~~~~~~\n`;
}

/** Does one run, and returns what the job summary should say. */
export async function run({ mode, github, now, credited, settings = config }) {
  const live = mode === "live";
  if (Number.isNaN(Date.parse(settings.start))) throw new Error("The start date isn't a date");
  const facts = await readFacts(github, settings);
  const plan = [
    ...helperPlan(facts, now, settings),
    ...autographPlan(facts, settings),
    ...thanksPlan(facts, now, settings, credited),
  ];
  const messages = plan.filter(({ type }) => type === "comment" || type === "alert").length;
  const tooMany = messages > settings.mostMessages;
  // Alerts go first, because some messages say that the maintainer has been told.
  plan.sort((a, b) => (b.type === "alert") - (a.type === "alert"));
  if (live && !tooMany) {
    let failure;
    for (const action of plan) {
      try {
        await send(action, facts, github, settings);
      } catch (error) {
        // Without its alert, a message could say something untrue. Any other failure is no reason
        // to leave everyone else waiting.
        if (action.type === "alert") throw error;
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }
  const intro = tooMany
    ? `Nothing was sent: ${messages} messages at once is more than ${settings.mostMessages}, so something is probably wrong.`
    : live
      ? `Done: ${plan.length} action(s).`
      : `BOT_MODE isn't "live", so nothing was sent. It would have done ${plan.length} thing(s).`;
  return { text: [intro, "", ...plan.map(describe)].join("\n"), failed: tooMany };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { BOT_MODE: mode, GITHUB_TOKEN: token, GITHUB_STEP_SUMMARY } = process.env;
  const github = client({ token, repo: config.repo });
  const credited = Object.keys(JSON.parse(readFileSync(config.credits.list, "utf8")));
  const { text, failed } = await run({ mode, github, credited, now: Date.now() });
  appendFileSync(GITHUB_STEP_SUMMARY, text);
  if (failed) process.exit(1);
}
