# Contributing to Blinkql

Thanks for your interest in Blinkql. Contributions of every size are welcome, and you don't need to write code to make a difference. This file is a summary; the full guide is the [Contributing](https://github.com/Karthik-beta/Blinkql/wiki/Contributing) wiki page.

## Ways to contribute

New to open source? [The ladder](PLAY.md#the-ladder) starts with a step that needs no code, and the [house rules](PLAY.md) hold the games, the wishes and the duck.

- **Send a cursed file** to the [Museum of Cursed Data](https://blinkql.karthik.nz/docs/museum/), with a [form](https://github.com/Karthik-beta/Blinkql/issues/new?template=cursed_data.yml).
- **Report bugs.** Open an [issue](https://github.com/Karthik-beta/Blinkql/issues/new/choose) with steps to reproduce, your browser and, if you can, a small synthetic sample file.
- **Suggest features and use cases.** Start a thread in [Discussions](https://github.com/Karthik-beta/Blinkql/discussions).
- **Run the benchmarks on your hardware.** See [bench/README.md](bench/README.md) and [Performance & Benchmarks](https://github.com/Karthik-beta/Blinkql/wiki/Performance-and-Benchmarks), and share your results.
- **Share sample datasets and analysis templates** from your field: retail and e-commerce, finance, web analytics, logistics, healthcare operations or manufacturing. Synthetic data only.
- **Write code.** Pick an issue labelled [`good first issue`](https://github.com/Karthik-beta/Blinkql/issues?q=is%3Aopen+label%3A%22good+first+issue%22) or [`help wanted`](https://github.com/Karthik-beta/Blinkql/issues?q=is%3Aopen+label%3A%22help+wanted%22).
- **Improve the documentation**, in this repository or the [wiki](https://github.com/Karthik-beta/Blinkql/wiki).
- **Review accessibility.** Try it with a keyboard or a screen reader and report what's hard to use.
- **Review the design and UX** against the [Design Language](https://github.com/Karthik-beta/Blinkql/wiki/Design-Language).

> **Never share real personal or confidential data** in issues, discussions or pull requests. Use synthetic data that reproduces the shape of the problem.

## Using AI tools

You may use AI tools (chat assistants, code completion, coding agents) for any contribution. Two rules apply:

1. **Say so.** Fill in the **AI assistance** section of the pull request template, or the matching field on an issue form: which tool you used and what for, such as "drafted the tests" or "suggested the SQL". "None" is a fine answer. The disclosure lives in the pull request, which the squash commit on `main` links to, so don't add AI co-author trailers to commits; the hooks reject them.
2. **A person stays in charge.** Look through your own diff, try the change yourself, and be ready to talk about what it does and why. You don't have to know every corner of it: say which part you're unsure of, and we'll work it out together. Reply to review comments in your own words. Pull requests opened by an agent with no person behind them, or with an author who can't say what the change does, are closed.

The same goes for issues and comments: check every detail an AI tool wrote for you, especially steps to reproduce, and leave out anything you haven't confirmed. Maintainers review every change by hand, whoever or whatever wrote it.

## Development setup

You need Node.js 26 (the version in `.nvmrc`) and pnpm. Node 26 no longer bundles Corepack, so install pnpm yourself, at the version pinned in `package.json`'s `packageManager` field: `npm install --global pnpm@12.11.2`.

```bash
git clone https://github.com/Karthik-beta/Blinkql.git
cd Blinkql
pnpm install
pnpm dev
```

The dev server starts at http://localhost:5173. `pnpm install` also installs the git hooks.

| Script | What it does |
|---|---|
| `pnpm dev` | Development server with hot reload (Vite) |
| `pnpm typecheck` | TypeScript, strict mode |
| `pnpm lint` | Biome lint rules only, without formatting or import order |
| `pnpm format` | Format every file in place (Biome) |
| `pnpm check` | Biome lint, formatting and import order (`pnpm check:fix` applies fixes) |
| `pnpm preflight` | The quick checks that your changed files need, and a list of what CI adds (`--json` for a report like CI's) |
| `pnpm explain <PR>` | What failed in a pull request's latest checks, and how to reproduce and fix it (needs the [GitHub CLI](https://cli.github.com)) |
| `pnpm behaviour` | What this checkout changes for real queries, compared with `main` ([how](#query-behaviour)); builds both, so it's slow |
| `pnpm land <PR...>` | Maintainer only: update, wait for the checks and squash-merge their own pull requests, one at a time. `--batch` lands 2 to 5 small ones with one CI run, and `--dry-run` shows its plan |
| `pnpm credits` | Maintainer only: list new contributors in the README and on the site, before a release (needs the [GitHub CLI](https://cli.github.com)) |
| `pnpm test` | Unit and integration tests (Vitest) |
| `pnpm test:coverage` | Unit and integration tests with V8 coverage |
| `pnpm test:watch` | Unit and integration tests, rerun as you save (Vitest watch mode) |
| `pnpm test:e2e` | End-to-end tests on Chromium, Firefox and WebKit (Playwright) |
| `pnpm build` | Production build |
| `pnpm repeat-build [tag]` | Rebuild a published release, the newest by default, and compare every file with its archive (needs git, tar and the release's Node.js version) |
| `pnpm preview` | The production build at http://localhost:4173, with production's headers, after `pnpm build` |
| `pnpm size` | Bundle size budgets, after `pnpm build` (size-limit) |
| `pnpm lhci` | LCP and CLS budgets for `/` and `/app/`, after `pnpm build` (Lighthouse CI) |
| `pnpm verify:headers` | Check that a deployment sends the headers in `vercel.json` (`--url <url>` or `--build-output <dir>`) |
| `pnpm bench` | Benchmark suite (see [bench/README.md](bench/README.md)) |
| `pnpm bench:micro` | Micro-benchmarks of hot functions in Node, printed to the terminal (tinybench) |
| `pnpm bench:data` | Generate the benchmark datasets |
| `pnpm bench:smoke` | A short benchmark run against generous ceilings, after `pnpm build` |

**Code style:** follow the lint rules and formatting in [`biome.json`](biome.json). `pnpm check` checks them and `pnpm check:fix` applies fixes.

Before your first `pnpm test:e2e`, download Playwright's browsers with `pnpm exec playwright install`. End-to-end tests run against the production build, which Playwright starts for you.

You don't need to run the full unit, end-to-end, Lighthouse or benchmark suites before opening a pull request: CI runs them. The git hooks run only quick checks. While you work, run just the tests for what you're changing, for example `pnpm test src/features/results` or `pnpm test:e2e e2e/results.spec.ts --project=chromium`.

### Query behaviour

On a pull request that can change what a query answers (the workbench's source, dependencies or build settings), CI builds it and `main`, runs the same queries in both in Chromium, and shows what differs: column names and types, rows, errors, the CSV and JSON exports, whether the app ran the query as a read or a write, and whether it asked first. The queries are every sample and template, plus those in [`scripts/behaviour/cases.ts`](scripts/behaviour/cases.ts).

The check fails on a change unless the pull request's Summary says it's meant, with the query's id or a prefix ending in `*`, and a reason:

```text
Intended query changes (types/*, template/oee): DuckDB 1.5 returns HUGEINT sums
```

A query that moves between read and write, or stops asking before it runs, also needs the new behaviour stated in `cases.ts`. Edit the description, then re-run the job.

### Flaky tests

Every Monday, `flaky-tests.yml` lists the tests that failed at random in the "Flaky tests" issue, and CI's report marks a failure of one as `flaky`. The run still fails. Fix the cause: don't add retries, longer waits or skips. To measure a test, or to show that a fix holds with 50 clean runs, the maintainer starts the Deflake workflow on the branch with the test's name from the issue.

### Unit test coverage

Run `pnpm test:coverage` and open `coverage/index.html` for per-file results or read `coverage/summary.txt` for the totals. The CI run's Summary page shows the totals, and its `unit-test-coverage` artifact contains the HTML report for 14 days.

Coverage measures `.ts` and `.tsx` source under `src/`, including files that no test imports. Test files, test setup and test-only helpers are excluded. The command runs the full Vitest suite, including tests under `bench/` and `scripts/`.

A full `pnpm test:coverage` run at `b2ae48f` measured this baseline on Linux with Node.js 26.15.1 and pnpm 12.11.2. CI enforces each percentage as a global floor. Raise the floors in `vite.config.ts` as tests increase coverage.

| Measure | Baseline and CI floor | Covered / total | What counts as covered |
|---|---:|---:|---|
| Statements | 89.26% | 3,792 / 4,248 | Executable statements that ran |
| Branches | 84.53% | 2,231 / 2,639 | Alternatives in decisions, such as the two sides of an `if`, that ran |
| Functions | 85.23% | 1,068 / 1,253 | Functions that were called |
| Lines | 90.59% | 3,275 / 3,615 | Source lines with an executed statement |

## Workflow

1. **Discuss big changes first.** For anything beyond a small fix, open an issue or a discussion so no effort is wasted. To take an issue, comment `/claim` on it: it's yours for 7 days. One at a time: the bot declines a claim while you hold another issue or have a pull request open for something else.
2. **Fork and branch from `main`**, for example `feat/csv-dialect-override`, `fix/grid-scroll-jump`, `perf/arrow-lazy-cells` or `docs/use-case-logs`.
3. **Commit with [Conventional Commits](https://www.conventionalcommits.org/)**, for example `feat(editor): add schema-aware autocomplete`. The git hooks (Lefthook) reject other commit messages, and messages that credit an AI tool (such as a `Co-authored-by: Claude …` trailer, because AI use is disclosed in the pull request instead; see [Using AI tools](#using-ai-tools)), and run `biome check` on staged files. CI checks every commit in a pull request for AI attribution too.
4. **Sign off every commit** with `git commit -s`. This adds a `Signed-off-by: Your Name <email>` line certifying the [Developer Certificate of Origin](https://developercertificate.org): that you wrote the change or otherwise have the right to submit it under the project's licence. The git hooks and CI check for it. Forgot? The bot notices, and writes the commands for your branch in the pull request.
5. **Open a pull request** and fill in the template. The Gate check lists anything a reviewer would miss. From outside the team it also wants two things only you can do: delete the 🦆 line once you've read your own diff, and say how you checked your change. The maintainer aims to reply within 48 hours. Pull requests are squash-merged, so the PR title must be a Conventional Commit too; CI checks it.
6. **CI must pass**: typecheck, Biome, unit tests and coverage, build, end-to-end tests in all three browsers, and the performance budgets (bundle size, Lighthouse and the benchmark smoke test). A pull request that touches only files that can't affect the app, such as this one or the README, skips everything but the title, commit, licence and Biome checks; [`scripts/change-scope.ts`](scripts/change-scope.ts) lists those files. When CI fails, its Summary page says what failed, how to reproduce it and how to fix it, and its `report` artifact holds the same as JSON. `main` is protected, so every change lands through a pull request.

Releases are automated. [release-please](https://github.com/googleapis/release-please) reads the commit messages on `main` and keeps a release PR open with the next version and its `CHANGELOG.md` entry: `feat` raises the minor version, and `fix` and `perf` raise the patch version. So pick the commit type that describes the change for users, and don't edit `CHANGELOG.md` by hand.

The maintainer can comment `/thanks` with a message on an outside contributor's pull request to add it to the bot's thank-you. The thank-you for a first change also asks for a star, once, unless they've given one or were asked along with a missing sign-off. If the star arrives later, the bot rewrites the message to celebrate. The scenes are in [`star.js`](.github/bot/star.js), and those for a sign-off in [`autograph.js`](.github/bot/autograph.js).

Changes that are hard to reverse, such as a new core dependency or a change to how data flows or is stored, need an [Architecture Decision Record](https://github.com/Karthik-beta/Blinkql/wiki/Architecture-Decision-Records). Start with a discussion, then add the ADR in your pull request.

## Dependencies

Fewer dependencies means less to audit and less to download, so a new one has to earn its place:

- **Choosing.** Prefer the browser platform, then a dependency already in the project, then a new one. A new runtime dependency needs a reason in the pull request (what it replaces or enables, its size, licence, maintenance and security record) and an ADR if it's a core part of the app. Licences must be compatible with MIT.
- **Getting.** pnpm installs exactly what `pnpm-lock.yaml` records (`pnpm install --frozen-lockfile` in CI), and GitHub Actions are pinned to full commit SHAs.
- **Tracking.** Dependabot proposes updates weekly, waiting a few days after each release, and opens security updates as soon as an advisory affects us. CI, CodeQL and [OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/Karthik-beta/Blinkql) run on every change, and `pnpm audit` should report no known vulnerabilities.

## Pull request checklist

- [ ] Tests added or updated for behaviour changes
- [ ] No new `any` without a comment explaining why
- [ ] Screenshots or a short recording for UI changes
- [ ] Performance changes include before and after benchmark numbers ([write-up template](https://github.com/Karthik-beta/Blinkql/wiki/Performance-and-Benchmarks#write-up-template))
- [ ] New interactive UI works by keyboard and is labelled
- [ ] Docs or wiki updated if behaviour changed
- [ ] AI assistance disclosed
- [ ] I've tried this change myself, and I can say what it does and why

## Labels

| Label | Meaning |
|---|---|
| `good first issue` | Small and well scoped, with guidance; ideal for a first contribution |
| `help wanted` | Contributions especially welcome |
| `perf` | Performance work; benchmark results expected |
| `template` | Analysis templates for the use-case packs |
| `dataset` | Sample or benchmark datasets |
| `museum` | Exhibits for the Museum of Cursed Data |
| `a11y` | Accessibility |
| `docs` | Documentation and wiki |
| `discussion` | Needs design discussion before implementation |
| `area: …` | The part of the app a change touches, such as `area: engine` or `area: bench` |

## Code of conduct

Everyone taking part in Blinkql follows the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

Blinkql is [MIT licensed](LICENSE). By contributing, you agree that your contributions are licensed under the same terms.

The repository follows the [REUSE](https://reuse.software) specification: [`REUSE.toml`](REUSE.toml) records the copyright and licence of every file, and CI checks it. New files of your own are covered automatically. If you add a file someone else wrote, such as a vendored file or an image, add an entry for it to `REUSE.toml` with its author and licence, and put its licence text in `LICENSES/` (`reuse download <SPDX-ID>`).
