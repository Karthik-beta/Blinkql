// Decides what to say on open pull requests and claimed issues. It works only from the facts it's
// given, so the same facts always give the same plan, and a message that's among them already is
// never planned again.
import {
  claims,
  holderAt,
  isOutside,
  isRelease,
  isTeam,
  lookUp,
  marker,
  sent,
  visible,
} from "./core.js";
import * as say from "./messages.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const post = (number, key, body) => ({
  type: "comment",
  number,
  key,
  body: marker(key) + body,
});

/** Who spoke last, and whether the maintainer ever did. */
function conversation(pull, config) {
  // A command such as /thanks is for the bot, so it's no reply.
  const talk = pull.comments.filter(({ body }) => !body.startsWith("/"));
  const said = [...talk, ...pull.reviews];
  const last = (who) =>
    Math.max(0, ...said.filter(({ author }) => who(author)).map(({ at }) => at));
  const own = pull.pushed.by === pull.author.login ? pull.pushed.at : 0;
  const theirs = Math.max(
    pull.created,
    own,
    last(({ login }) => login === pull.author.login),
  );
  const ours = last((author) => isTeam(author, config));
  // A comment after an approval doesn't take it back.
  const review = pull.reviews
    .filter(({ author, state }) => isTeam(author, config) && state !== "COMMENTED")
    .at(-1);
  return { theirs, ours, approved: review?.state === "APPROVED" };
}

function turnOf(pull, { theirs, ours, approved }, now) {
  if (pull.draft) return "draft";
  if (approved) return "approved";
  if (ours === 0) return now - pull.created > 48 * HOUR ? "late" : "first";
  return theirs > ours ? "ours" : "yours";
}

function checksOf(pull, config) {
  if (pull.waiting) return { state: "waiting" };
  if (pull.running) return { state: "running" };
  if (pull.failed.length === 0) return { state: pull.checked ? "passed" : "none" };
  const failed = pull.failed.map(({ name, step }) => {
    const [meaning = "something went wrong", command] = lookUp(config.fixes, step) ?? [];
    // A pull request can add a check of any name.
    return { name: name.replace(/[^\w ()/.-]/g, "").slice(0, 60), meaning, command };
  });
  return { state: "failed", failed };
}

/**
 * An older open pull request by the same person with the same title, or for the same issue and
 * mostly in the same files. Two halves of one issue are fine.
 */
const duplicateOf = (pull, open) =>
  open.find((other) => {
    if (other.number >= pull.number || other.author.login !== pull.author.login) return false;
    const shared = other.files.filter((file) => pull.files.includes(file)).length;
    const mostly = shared * 2 > Math.min(other.files.length, pull.files.length);
    return (
      other.title === pull.title ||
      (mostly && other.issues.some((issue) => pull.issues.includes(issue)))
    );
  })?.number;

export function labelsFor(pull, config) {
  const type = lookUp(config.typeLabels, /^(\w+)(\([^)]*\))?!?:/.exec(pull.title)?.[1]);
  const areas = config.areaLabels
    .filter(([path]) => pull.files.some((file) => path.test(file)))
    .map(([, label]) => label);
  // A change to everything is about no area in particular.
  return [...new Set([...(type ? [type] : []), ...(areas.length <= 3 ? areas : [])])];
}

function onPull(pull, facts, now, config) {
  const plan = [];
  const { number, author } = pull;
  // Once anybody has labelled it, the labels are theirs to keep.
  const labels = labelsFor(pull, config);
  if (!author.bot && !pull.labelled && pull.labels.length === 0 && labels.length > 0) {
    if (!isRelease(pull, config)) plan.push({ type: "labels", number, labels });
  }
  if (!isOutside(author, config) || pull.unread) return plan;

  const talk = conversation(pull, config);
  const turn = turnOf(pull, talk, now);
  const everyone = [...facts.open, ...facts.closed];
  const earlier = everyone.some((p) => p.number < number && p.author.login === author.login);
  const branch = pull.conflicts
    ? "conflicts"
    : pull.behind > 0
      ? pull.editable
        ? "behind-ours"
        : "behind"
      : "fine";
  const status = sent(pull.comments, "status");
  // Until GitHub knows whether it conflicts, the comment would flicker.
  if (pull.conflicts !== null) {
    const body = say.status(author.login, {
      ...{ first: pull.newcomer && !earlier, turn, due: pull.created + 48 * HOUR, number },
      ...{ checks: checksOf(pull, config), branch, duplicate: duplicateOf(pull, facts.open) },
      visitor: turn === "approved" ? undefined : config.visitor?.(pull),
    });
    if (!status) plan.push(post(number, "status", body));
    else if (status.body.trim() !== (marker("status") + body).trim()) {
      plan.push({ type: "edit", number, id: status.id, body: marker("status") + body });
    }
  }

  const alert = (key, body) => {
    if (!sent(facts.inbox.comments, key))
      plan.push({ type: "alert", key, body: marker(key) + body });
  };
  const once = (key, body) => {
    if (!sent(pull.comments, key)) plan.push(post(number, key, body));
  };
  if (pull.waiting)
    alert(`approve:${number}:${pull.head}`, say.alerts.approve(number, author.login));
  if (turn === "late") once("late", say.late(author.login));
  const since = turn === "late" ? pull.created : talk.theirs;
  if (turn === "late" || (turn === "ours" && now - since > 48 * HOUR)) {
    alert(`late:${number}:${since}`, say.alerts.late(number, author.login, since));
  }
  if (turn === "yours" && now - talk.ours > 14 * DAY) once("reminder", say.reminder(author.login));
  if (turn === "approved" && branch === "behind-ours") {
    alert(`update:${number}:${pull.head}`, say.alerts.update(number, author.login));
  }
  return plan;
}

function onIssue(issue, facts, now, config, start) {
  const plan = [];
  const once = (key, body) => {
    if (!sent(issue.comments, key)) plan.push(post(issue.number, key, body));
  };
  const all = claims(issue.comments);
  for (const { id, login, at, until, holder } of all) {
    if (at < start || !isOutside({ login }, config)) continue;
    const pulls = facts.open.filter(({ issues }) => issues.includes(issue.number));
    if (issue.open) {
      if (holder?.login === login) once(`claim:${id}`, say.stillYours(login, holder.until));
      else if (holder) once(`claim:${id}`, say.taken(login, holder.login, holder.until));
      else {
        const pull = pulls.find(({ author }) => author.login !== login)?.number;
        const assignee = issue.assignees.find((name) => name !== login);
        // A claim that was never answered in its 7 days is only told that they're over.
        if (now < until) {
          once(`claim:${id}`, say.claimed(login, issue.number, until, { pull, assignee }));
        } else if (!pulls.some(({ author }) => author.login === login) && !holderAt(all, now)) {
          once(`claim-over:${id}`, say.claimOver(login));
        }
      }
    }
    if (holder) continue;
    for (const pull of facts.closed) {
      if (!pull.merged || pull.merged < at || pull.merged >= until) continue;
      if (pull.author.login === login || isRelease(pull, config)) continue;
      const closes = pull.issues.includes(issue.number);
      const names = new RegExp(`\\b(part of|refs|for|see) #${issue.number}\\b`, "i");
      if (closes || names.test(visible(pull.body))) {
        once(`claim-merged:${id}:${pull.number}`, say.claimMerged(login, pull.number, closes));
      }
    }
  }
  return plan;
}

/**
 * Declines a new claim by someone who already holds another issue, or has a pull request open for
 * something else. The refusal is added to the issue's comments, so that the claim no longer counts.
 */
function refusals(facts, now, config, start) {
  const issues = facts.issues.map((issue) => ({ ...issue, comments: [...issue.comments] }));
  const open = issues.filter((issue) => issue.open && !issue.unread);
  const asked = open
    .flatMap((issue) => claims(issue.comments).map((claim) => ({ ...claim, issue })))
    .filter(({ login, at }) => at >= start && isOutside({ login }, config))
    .sort((a, b) => a.at - b.at);
  const plan = [];
  for (const { id, login, at, until, issue } of asked) {
    const answered = sent(issue.comments, `claim:${id}`) || now >= until;
    if (answered || holderAt(claims(issue.comments), at)?.login !== login) continue;
    const held =
      open.find((o) => o !== issue && holderAt(claims(o.comments), at)?.login === login)?.number ??
      facts.open.find((p) => p.author.login === login && !p.issues.includes(issue.number))?.number;
    if (!held) continue;
    const refusal = post(issue.number, `claim-refused:${id}`, say.oneAtATime(login, held));
    plan.push(refusal);
    issue.comments.push({ author: { login: "github-actions", bot: true }, body: refusal.body });
  }
  return { plan, issues };
}

export function helperPlan(facts, now, config) {
  const start = Date.parse(config.start);
  const { plan, issues } = refusals(facts, now, config, start);
  return [
    ...plan,
    ...facts.open
      .filter(({ created }) => created >= start)
      .flatMap((pull) => onPull(pull, facts, now, config)),
    ...issues
      .filter(({ unread }) => !unread)
      .flatMap((issue) => onIssue(issue, facts, now, config, start)),
  ];
}
