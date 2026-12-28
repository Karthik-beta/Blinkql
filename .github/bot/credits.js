// Lists everyone whose work is on main, in the README and for the site's build. Run it before a
// release and commit the change like any other: a pull request opened by the bot wouldn't get CI.
//
//   pnpm credits
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { person } from "./core.js";
import { COMMITS, toCommits } from "./facts.js";
import { contributors } from "./thanks.js";

const QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: [MERGED, CLOSED], first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number body createdAt mergedAt baseRefName headRefName isCrossRepository
        author { __typename login } ${COMMITS}
      }
    }
  }
}`;

/** Puts the list between the README's two markers, and changes nothing else. */
export function fillReadme(readme, logins) {
  const parts = /(<!-- contributors:start[^\n]*-->\n)[\s\S]*?(<!-- contributors:end -->)/;
  if (!parts.test(readme)) throw new Error("README.md has no contributors markers");
  const links = logins.map((login) => `[${login}](https://github.com/${login})`);
  const text = `${new Intl.ListFormat("en-GB").format(links)}.`;
  return readme.replace(parts, (_, start, end) => `${start}${text}\n${end}`);
}

function readPulls() {
  const [owner, name] = config.repo.split("/");
  const pulls = [];
  for (let after = null; ; ) {
    const input = JSON.stringify({ query: QUERY, variables: { owner, name, after } });
    const { status, stdout, stderr } = spawnSync("gh", ["api", "graphql", "--input", "-"], {
      ...{ input, encoding: "utf8", maxBuffer: 2 ** 27 },
    });
    if (status !== 0) throw new Error(stderr);
    const { nodes, pageInfo } = JSON.parse(stdout).data.repository.pullRequests;
    pulls.push(
      ...nodes.map((pull) => ({
        number: pull.number,
        body: pull.body ?? "",
        author: person(pull.author),
        created: Date.parse(pull.createdAt),
        merged: pull.mergedAt && Date.parse(pull.mergedAt),
        ...{ base: pull.baseRefName, branch: pull.headRefName, fork: pull.isCrossRepository },
        commits: toCommits(pull),
      })),
    );
    if (!pageInfo.hasNextPage) return pulls;
    after = pageInfo.endCursor;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const list = contributors(readPulls(), config);
  writeFileSync(config.credits.list, `${JSON.stringify(list, null, 2)}\n`);
  writeFileSync("README.md", fillReadme(readFileSync("README.md", "utf8"), Object.keys(list)));
  process.stdout.write(`${Object.keys(list).join("\n")}\n`);
}
