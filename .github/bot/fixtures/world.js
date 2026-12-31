// A small GitHub for the tests: it answers what the bot reads and remembers what it writes. The
// pull requests in pulls.json are real ones, by number, with made-up people and no text of theirs.
import { config } from "../config.js";
import pulls from "./pulls.json" with { type: "json" };

export const settings = { ...config, team: ["owner"], start: "2026-12-01" };
export const user = (login) => ({ __typename: "User", login });
const BOT = { __typename: "Bot", login: "github-actions" };
const connection = (nodes) => ({ totalCount: nodes.length, nodes });
const before = (time, at) => at !== null && Date.parse(at) <= Date.parse(time);

/** A pull request as it was at `time`. */
export function pullAt(number, time, change = {}) {
  const pull = structuredClone(pulls[number]);
  const past = (list, key) => list.filter((item) => before(time, item[key]));
  return {
    ...pull,
    mergedAt: before(time, pull.mergedAt) ? pull.mergedAt : null,
    closedAt: before(time, pull.closedAt) ? pull.closedAt : null,
    comments: past(pull.comments, "createdAt"),
    reviews: past(pull.reviews, "submittedAt"),
    // The last push that is known, if it had happened by then.
    pushed: before(time, pull.pushed.at) ? pull.pushed : { by: null, at: pull.createdAt },
    timelineItems: { filteredCount: 0 },
    labels: { nodes: [] },
    ...{ mergeable: "MERGEABLE", checks: [], waiting: false, behind: 0, unsigned: 0 },
    ...change,
  };
}

export const issue = (number, change = {}) => ({
  ...{ number, title: "An issue", state: "OPEN", createdAt: "2026-12-01T00:00:00Z" },
  ...{ labels: { nodes: [] }, assignees: { nodes: [] }, comments: [] },
  ...change,
});

export const says = (login, body, createdAt) => ({ author: user(login), body, createdAt });

export function world({ pulls = [], issues = [], releases = [], stars = [], now }) {
  let id = 1000;
  const inbox = { number: 900, comments: [], body: null };
  const writes = [];
  const all = () => [...pulls, ...issues, inbox];
  const find = (number) => all().find((item) => item.number === Number(number));
  for (const item of all()) for (const comment of item.comments) comment.databaseId ??= id++;

  const toGraphql = (pull) => ({
    ...pull,
    headRefOid: `${pull.number}`.padStart(40, "a"),
    comments: connection(pull.comments),
    reviews: connection(pull.reviews),
    commits: connection([
      {
        commit: {
          committedDate: pull.pushed.at,
          author: { user: pull.pushed.by && { login: pull.pushed.by } },
          statusCheckRollup: {
            contexts: {
              nodes: pull.checks.map(({ name, conclusion }, i) => ({
                ...{ databaseId: pull.number * 100 + i, name, conclusion },
                status: conclusion ? "COMPLETED" : "IN_PROGRESS",
                checkSuite: { app: { slug: "github-actions" } },
              })),
            },
          },
        },
      },
    ]),
    landed: connection(
      pull.commits.map(({ messageHeadline, authors }) => ({
        commit: {
          messageHeadline,
          authors: { nodes: authors.map((login) => ({ user: login && { login } })) },
        },
      })),
    ),
  });

  const github = {
    pause: async () => {},
    async graphql() {
      const isOpen = ({ closedAt }) => closedAt === null;
      return {
        open: { nodes: pulls.filter(isOpen).map(toGraphql) },
        closed: { nodes: pulls.filter((pull) => !isOpen(pull)).map(toGraphql) },
        issues: { nodes: issues.map((i) => ({ ...i, comments: connection(i.comments) })) },
        releases: { nodes: releases },
      };
    },
    async rest(method, path, body) {
      const [, kind, number] = /^(\w+)\/?(\d+)?/.exec(path) ?? [];
      if (method === "GET") {
        if (path.startsWith("actions/runs?")) {
          const held = pulls.filter(({ waiting }) => waiting).map(toGraphql);
          return { workflow_runs: held.map(({ headRefOid }) => ({ head_sha: headRefOid })) };
        }
        if (path.startsWith("compare/")) {
          const pull = pulls.find((p) => path.includes(toGraphql(p).headRefOid));
          return { behind_by: pull.behind };
        }
        if (/^pulls\/\d+\/commits\?/.test(path)) {
          const pull = pulls.find((p) => path.startsWith(`pulls/${p.number}/`));
          const count = pull.unsigned;
          const commit = {
            message: `fix: x\n\n${pull.trailer ?? ""}`,
            author: { email: "a@example.com" },
          };
          return Array.from({ length: count }, () => ({ author: null, parents: [{}], commit }));
        }
        const job = /^actions\/jobs\/(\d+)$/.exec(path)?.[1];
        if (job) {
          const check = find(Math.floor(job / 100)).checks[job % 100];
          return { steps: [{ name: check.step, conclusion: "failure" }] };
        }
        if (path.startsWith("stargazers?")) {
          const page = Number(/page=(\d+)$/.exec(path)[1]);
          return stars.slice((page - 1) * 100, page * 100).map((login) => ({ login }));
        }
        if (path.startsWith("issues?")) {
          return inbox.body === null
            ? []
            : [{ number: inbox.number, body: inbox.body, comments: inbox.comments.length }];
        }
        if (Number(number) === inbox.number) {
          return inbox.comments.map(({ databaseId, body, createdAt }) => ({
            ...{ id: databaseId, body, created_at: createdAt },
            user: { login: "github-actions[bot]", type: "Bot" },
          }));
        }
        throw new Error(`Unexpected: GET ${path}`);
      }
      writes.push({ method, path, body });
      if (path === "issues") {
        inbox.body = body.body;
        return { number: inbox.number };
      }
      if (path.endsWith("/labels")) {
        find(number).labels.nodes.push(...body.labels.map((name) => ({ name })));
        find(number).timelineItems.filteredCount++;
      } else if (method === "PATCH") {
        const target = path.split("/").at(-1);
        const comments = all().flatMap((item) => item.comments);
        comments.find(({ databaseId }) => `${databaseId}` === target).body = body.body;
      } else if (kind === "issues" && path.endsWith("/comments")) {
        const createdAt = new Date(now).toISOString();
        find(number).comments.push({ ...{ databaseId: id++, author: BOT, createdAt }, ...body });
      } else throw new Error(`Unexpected: ${method} ${path}`);
      return {};
    },
  };
  return { github, writes, inbox, find };
}
