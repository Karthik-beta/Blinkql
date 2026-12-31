// Checks that a pull request says what a reviewer needs, and reports everything missing at once.
// It only reads. The title, sign-offs and credits have a check of their own (pr-title.yml).
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import {
  claims,
  comment,
  holderAt,
  isOutside,
  isRelease,
  isTeam,
  person,
  visible,
} from "./core.js";
import { client } from "./github.js";

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title body headRefName isCrossRepository
      author { __typename login }
      labels(first: 50) { nodes { name } }
      files(first: 100) { nodes { path } }
      closingIssuesReferences(first: 10) { nodes {
        number comments(last: 100) { nodes { databaseId createdAt body author { __typename login } } }
      } }
    }
    pullRequests(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) { nodes {
      number author { __typename login } closingIssuesReferences(first: 10) { nodes { number } }
    } }
  }
}`;

/** GraphQL's answer, as `problems` reads it. */
export const toFacts = ({ pullRequest: pull, pullRequests }) => ({
  title: pull.title,
  body: visible(pull.body ?? ""),
  branch: pull.headRefName,
  fork: pull.isCrossRepository,
  author: person(pull.author),
  labels: pull.labels.nodes.map(({ name }) => name),
  files: pull.files.nodes.map(({ path }) => path),
  issues: pull.closingIssuesReferences.nodes.map(({ number, comments }) => ({
    number,
    comments: comments.nodes.map(comment),
  })),
  others: pullRequests.nodes
    .filter(({ number }) => number !== pull.number)
    .map((other) => ({
      number: other.number,
      author: person(other.author),
      issues: other.closingIssuesReferences.nodes.map(({ number }) => number),
    })),
});

/** The text under a heading, up to the next one. */
function section(body, heading) {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading}`);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

/** Whether the author wrote "No test: the reason", with more than a word or two after the colon. */
const reason = (body, what) => new RegExp(`^\\W*${what}:[ \\t]*\\S.{9,}`, "im").test(body);
const ticked = (text, label) => new RegExp(`^\\s*[-*] \\[x\\] ${label}`, "im").exec(text);

/** What a pull request lacks, in words for its author. */
export function problems(facts, now, settings = config) {
  const { title, body, author, labels, files, issues, others } = facts;
  const { gate } = settings;
  const isBatch = !facts.fork && facts.branch.startsWith(settings.batchBranch);
  if (author.bot || isRelease(facts, settings) || isBatch) return [];
  if (labels.includes(gate.skipLabel)) {
    return reason(body, "Gate skipped")
      ? []
      : [
          `The \`${gate.skipLabel}\` label needs a line that starts with \`Gate skipped:\` and says why.`,
        ];
  }

  const found = [];
  const type = /^(\w+)(\([^)]*\))?!?:/.exec(title)?.[1];
  if (!/(^|[\s(])#\d+\b|\/issues\/\d+/.test(body) && !reason(body, "No issue")) {
    found.push(
      "Link the issue, for example `Closes #123`. If there isn't one, write `No issue:` and why.",
    );
  }

  const ai = section(body, "ai assistance");
  const used = ticked(ai, "Used:.*[a-z0-9]{2}");
  if (!ticked(ai, "None") && !used) {
    found.push(
      "Under **AI assistance**, tick `None`, or tick `Used` and say which tool and what for.",
    );
  }
  if (!ticked(ai, "I['’]ve read every line")) {
    found.push(
      "Under **AI assistance**, tick `I've read every line` once you have read the whole change.",
    );
  }

  if (type === "fix" && !files.some((path) => gate.test.test(path)) && !reason(body, "No test")) {
    found.push(
      "A fix needs a test that fails without it. If it can't have one, write `No test:` and why.",
    );
  }
  if (
    type === "perf" &&
    !/\d/.test(section(body, "benchmark results")) &&
    !reason(body, "No benchmark")
  ) {
    found.push(
      "Fill in **Benchmark results** with numbers from before and after, or write `No benchmark:` and why.",
    );
  }
  if (isOutside(author, settings)) {
    if (body.includes(gate.duck)) {
      found.push(
        "The 🦆 is still in your description. Read your diff from top to bottom, then delete the duck's line yourself.",
      );
    }
    const tried = section(body, "how i checked it").trim();
    if (files.some((path) => !path.endsWith(".md")) && tried.length < 20) {
      found.push(
        'Under **How I checked it**, say what you ran or clicked, and what you saw. Two lines in your own words is plenty. "Works" makes the duck nervous.',
      );
    }
  }
  const seen = files.some((path) => gate.look.test(path) && !gate.test.test(path));
  const picture = /!\[|<img|<video|https:\/\/\S+/.test(section(body, "screenshots"));
  if (["feat", "fix"].includes(type) && seen && !picture && !reason(body, "No screenshot")) {
    found.push(
      "Add a picture or short recording under **Screenshots**. If nothing looks different, write `No screenshot:` and why.",
    );
  }

  if (isTeam(author, settings)) {
    for (const issue of issues) {
      const open = others.find(
        (other) => isOutside(other.author, settings) && other.issues.includes(issue.number),
      );
      if (open) {
        found.push(
          `#${open.number} by \`${open.author.login}\` is already open for #${issue.number}. Help them finish it, or agree with them first.`,
        );
      }
      const claim = holderAt(claims(issue.comments), now);
      if (claim && isOutside({ login: claim.login }, settings)) {
        found.push(
          `\`${claim.login}\` has claimed #${issue.number} until ${new Date(claim.until).toISOString().slice(0, 10)}. Agree with them first.`,
        );
      }
    }
  }
  return found;
}

/** What the run's summary says. */
export function summary(found, fails) {
  if (found.length === 0)
    return "The description has everything a reviewer needs. 🦆 The duck approves.\n";
  const intro = fails
    ? "Before a review, this pull request needs:"
    : "These would help a reviewer. For now they're only suggestions:";
  const outro = "Edit the description and this check runs again. You don't need to push anything.";
  return [intro, "", ...found.map((line) => `- ${line}`), "", outro, ""].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_TOKEN: token, PR_NUMBER, GITHUB_STEP_SUMMARY } = process.env;
  const github = client({ token, repo: config.repo });
  const now = Date.now();
  const found = problems(toFacts(await github.graphql(QUERY, { number: Number(PR_NUMBER) })), now);
  const fails = now >= Date.parse(config.gate.failsFrom);
  appendFileSync(GITHUB_STEP_SUMMARY, summary(found, fails));
  for (const line of found) {
    process.stdout.write(`::${fails ? "error" : "warning"} title=Description::${line}\n`);
  }
  if (found.length > 0 && fails) process.exit(1);
}
