// Reads everything the helper decides on, before it decides anything. Any error stops the run, so
// it never acts on half an answer.
import { lacksSignOff } from "../../scripts/sign-off.ts";
import { comment, isOutside, marker, person } from "./core.js";

const COMMENTS = `totalCount nodes { databaseId createdAt body author { __typename login } }`;
const PULL = `
  number title body isDraft createdAt mergedAt baseRefName headRefName isCrossRepository authorAssociation
  author { __typename login }
  labels(first: 50) { nodes { name } }
  files(first: 100) { nodes { path } }
  closingIssuesReferences(first: 10) { nodes { number } }
  comments(first: 100) { ${COMMENTS} }`;

/** Who wrote the commits, to find work that landed through someone else's pull request. */
export const COMMITS = `landed: commits(first: 50) { nodes { commit {
  messageHeadline authors(first: 5) { nodes { user { login } } }
} } }`;
export const toCommits = ({ landed }) =>
  landed.nodes.map(({ commit }) => ({
    headline: commit.messageHeadline,
    authors: commit.authors.nodes.map(({ user }) => user?.login),
  }));

// shortcut: the newest 30 open pull requests and the 50 issues and closed pull requests that
// changed last, read more pages when the repository gets busier than that between two runs.
const QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    open: pullRequests(states: OPEN, first: 30, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes {
        ${PULL}
        headRefOid mergeable maintainerCanModify
        timelineItems(first: 1, itemTypes: [LABELED_EVENT]) { filteredCount }
        reviews(first: 100) { totalCount nodes { state submittedAt author { __typename login } } }
        commits(last: 1) { nodes { commit {
          committedDate author { user { login } }
          statusCheckRollup { contexts(first: 100) { nodes {
            ... on CheckRun { databaseId name status conclusion checkSuite { app { slug } } }
          } } }
        } } }
      }
    }
    closed: pullRequests(
      states: [MERGED, CLOSED], first: 50, orderBy: { field: UPDATED_AT, direction: DESC }
    ) { nodes { ${PULL} ${COMMITS} } }
    releases(first: 5, orderBy: { field: CREATED_AT, direction: DESC }) { nodes {
      name url tagName isDraft isPrerelease publishedAt tagCommit { committedDate }
    } }
    issues(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes {
      number title state createdAt
      labels(first: 50) { nodes { name } }
      assignees(first: 10) { nodes { login } }
      comments(last: 100) { ${COMMENTS} }
    } }
  }
}`;

const names = ({ nodes }) => nodes.map(({ name }) => name);

function toPull(pull) {
  return {
    number: pull.number,
    title: pull.title,
    body: pull.body ?? "",
    draft: pull.isDraft,
    author: person(pull.author),
    newcomer: ["FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE"].includes(pull.authorAssociation),
    created: Date.parse(pull.createdAt),
    merged: pull.mergedAt ? Date.parse(pull.mergedAt) : null,
    base: pull.baseRefName,
    branch: pull.headRefName,
    fork: pull.isCrossRepository,
    labels: names(pull.labels),
    files: pull.files.nodes.map(({ path }) => path),
    issues: pull.closingIssuesReferences.nodes.map(({ number }) => number),
    comments: pull.comments.nodes.map(comment),
    /** With more comments than were read, it can't be known what has been said already. */
    unread: pull.comments.totalCount > pull.comments.nodes.length,
  };
}

/** The newest run of each check, by name. */
function newestChecks(commit) {
  const checks = new Map();
  const nodes = commit.statusCheckRollup?.contexts.nodes ?? [];
  for (const check of nodes.sort((a, b) => a.databaseId - b.databaseId)) {
    if (check.checkSuite?.app?.slug === "github-actions") checks.set(check.name, check);
  }
  return [...checks.values()];
}

function toOpenPull(pull, config) {
  const { commit } = pull.commits.nodes[0];
  const checks = newestChecks(commit).filter(({ name }) => !config.repeats.includes(name));
  return {
    ...toPull(pull),
    head: pull.headRefOid,
    editable: pull.maintainerCanModify,
    /** Null until GitHub has worked it out. */
    conflicts: { CONFLICTING: true, MERGEABLE: false }[pull.mergeable] ?? null,
    labelled: pull.timelineItems.filteredCount > 0,
    reviews: pull.reviews.nodes.map(({ state, submittedAt, author }) => ({
      state,
      at: Date.parse(submittedAt),
      author: person(author),
    })),
    unread:
      pull.comments.totalCount > pull.comments.nodes.length ||
      pull.reviews.totalCount > pull.reviews.nodes.length,
    pushed: { by: commit.author?.user?.login, at: Date.parse(commit.committedDate) },
    running: checks.some(({ status }) => status !== "COMPLETED"),
    checked: checks.length > 0,
    failed: checks
      .filter(({ conclusion }) => ["FAILURE", "TIMED_OUT"].includes(conclusion))
      .map(({ databaseId, name }) => ({ id: databaseId, name, step: null })),
  };
}

/** GraphQL's answer, as the plan reads it. The rest of the facts are added by `readFacts`. */
export const toFacts = ({ open, closed, issues, releases }, config) => ({
  open: open.nodes.map((pull) => ({ ...toOpenPull(pull, config), waiting: false, behind: 0 })),
  closed: closed.nodes.map((pull) => ({ ...toPull(pull), commits: toCommits(pull) })),
  releases: releases.nodes
    .filter(({ isDraft, isPrerelease, tagCommit }) => !isDraft && !isPrerelease && tagCommit)
    .map(({ name, url, tagName, publishedAt, tagCommit }) => ({
      ...{ name, url, tag: tagName, published: Date.parse(publishedAt) },
      /** Everything merged up to then is in it. */
      cut: Date.parse(tagCommit.committedDate),
    })),
  issues: issues.nodes.map((issue) => ({
    number: issue.number,
    title: issue.title,
    open: issue.state === "OPEN",
    labels: names(issue.labels),
    assignees: issue.assignees.nodes.map(({ login }) => login),
    comments: issue.comments.nodes.map(comment),
    unread: issue.comments.totalCount > issue.comments.nodes.length,
  })),
  inbox: { number: null, comments: [] },
});

/** Everyone who starred the repository, or null if that can't be read: then nobody is asked. */
async function stargazers(github) {
  const logins = [];
  try {
    for (let page = 1; ; page++) {
      const found = await github.rest("GET", `stargazers?per_page=100&page=${page}`);
      logins.push(...found.map(({ login }) => login));
      if (found.length < 100) return logins;
    }
  } catch {
    return null;
  }
}

export async function readFacts(github, config) {
  let facts = toFacts(await github.graphql(QUERY), config);
  // A merge makes GitHub work out every pull request's conflicts again, which takes a moment.
  for (
    let tries = 0;
    tries < 3 && facts.open.some(({ conflicts }) => conflicts === null);
    tries++
  ) {
    await github.pause(5000);
    facts = toFacts(await github.graphql(QUERY), config);
  }

  const theirs = facts.open.filter(
    ({ author, created }) => isOutside(author, config) && created >= Date.parse(config.start),
  );
  if (theirs.length > 0) {
    // The runs name no pull request when they come from a fork, so they're matched by commit.
    const runs = await github.rest("GET", "actions/runs?status=action_required&per_page=100");
    const waiting = new Set(runs.workflow_runs.map(({ head_sha }) => head_sha));
    for (const pull of theirs) {
      pull.waiting = waiting.has(pull.head);
      const range = `${encodeURIComponent(pull.base)}...${pull.head}`;
      pull.behind = (await github.rest("GET", `compare/${range}?per_page=1`)).behind_by;
      // shortcut: the first 100 commits, read more pages if a pull request ever has more.
      const commits = await github.rest("GET", `pulls/${pull.number}/commits?per_page=100`);
      const unsigned = commits.filter(lacksSignOff);
      pull.unsigned = unsigned.length;
      /** Signed, but not with the email that the commits were made with. */
      pull.otherEmail =
        unsigned.length > 0 &&
        unsigned.every(({ commit }) => /^signed-off-by: /im.test(commit.message));
      if (pull.running) continue;
      for (const check of pull.failed) {
        const { steps } = await github.rest("GET", `actions/jobs/${check.id}`);
        check.step = steps.find(({ conclusion }) => conclusion === "failure")?.name ?? null;
      }
    }
  }

  if (config.askForStar) facts.stargazers = await stargazers(github);

  // Alerts go to one issue of the bot's own.
  const own = await github.rest(
    "GET",
    "issues?state=all&creator=github-actions%5Bbot%5D&sort=updated&per_page=100",
  );
  const inbox = own.find(({ body }) => body?.startsWith(marker("inbox")));
  if (inbox) {
    // shortcut: an alert that is still true after 100 newer ones is sent again, read more pages
    // if that ever happens.
    const page = Math.max(1, Math.ceil(inbox.comments / 100));
    const pages = [page - 1, page].filter(Boolean);
    const lists = await Promise.all(
      pages.map((n) =>
        github.rest("GET", `issues/${inbox.number}/comments?per_page=100&page=${n}`),
      ),
    );
    facts.inbox = {
      number: inbox.number,
      comments: lists.flat().map(({ id, user, body, created_at }) => ({
        ...{ id, body: body ?? "", at: Date.parse(created_at) },
        author: { login: user?.login.replace("[bot]", "") ?? "ghost", bot: user?.type !== "User" },
      })),
    };
  }
  return facts;
}
