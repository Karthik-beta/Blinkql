// Everything that belongs to this repository. The other files here are the same in every repository
// that uses the bot.
export const config = {
  repo: "Karthik-beta/Blinkql",
  project: "Blinkql",
  /** Never thanked, welcomed or reminded. The first one is told when something waits for them. */
  team: ["Karthik-beta"],
  /** How a release pull request's branch starts. */
  releaseBranch: "release-please--",
  /** How the branch of a batch starts (scripts/batch.ts). Each change in it passed the gate itself. */
  batchBranch: "batch/",

  /** The helper ignores anything opened, claimed or released before this. The day it merges. */
  start: "2026-12-29",
  /** More messages than this in one run means something is wrong, so none is sent. */
  mostMessages: 10,

  /** The label for each type of pull request title, where one exists. */
  typeLabels: {
    ...{ feat: "feature", fix: "bug", docs: "docs", perf: "perf", test: "tests" },
    ...{ refactor: "chore", chore: "chore", build: "chore", ci: "chore" },
  },
  areaLabels: [
    [/^src\/engine\//, "area: engine"],
    [/^src\/features\/(editor|summarise|clean|compare)\//, "area: editor"],
    [/^src\/features\/catalog\//, "area: catalog"],
    [/^src\/features\/results\//, "area: results"],
    [/^src\/features\/charts\//, "area: charts"],
    [/^src\/features\/(history|share|notebook|workbook)\//, "area: persistence"],
    [/^src\/(app|features\/(commands|tour))\//, "area: app-shell"],
    [/^src\/features\/templates\//, "template"],
    [/^src\/features\/samples\//, "dataset"],
    [/^bench\//, "area: bench"],
    [/^(\.github|scripts)\//, "area: infra"],
  ],

  /** What each failed CI step means, and the command that shows or fixes it. */
  fixes: {
    Typecheck: ["the types don't match somewhere", "pnpm typecheck"],
    "Lint and format (Biome)": ["the code needs formatting or tidying", "pnpm check:fix"],
    "Unit tests with coverage": ["a unit test fails", "pnpm test"],
    Build: ["the app doesn't build", "pnpm build"],
    "Run Playwright": ["a browser test fails", "pnpm test:e2e"],
    "Check bundle budgets": ["a page loads too much JavaScript", "pnpm build && pnpm size"],
    "Run Lighthouse CI": [
      "a page became slower or moves while it loads",
      "pnpm build && pnpm lhci",
    ],
    "Lint PR title": ["the title needs a form like `feat(editor): add a thing`. Edit it here"],
    "Check commits and description for AI attribution": [
      "a commit has no sign-off, or credits a tool",
      "git rebase --signoff origin/main && git push --force-with-lease",
    ],
    "Check the description": ["the description lacks something. The Gate check lists what"],
  },
  /** Where a contributor finds the exact lines that failed. */
  explain: (number) => `\`pnpm explain ${number}\``,
  /** Checks that only repeat what others found. */
  repeats: ["ci-ok"],

  /** Issues that a contributor could be offered next have one of these labels. */
  offered: ["good first issue", "help wanted"],
  site: "https://blinkql.karthik.nz",
  /** Added to the thank-you for a first change, unless they've starred already. */
  starAsk: (login) =>
    `\`SELECT * FROM stargazers WHERE login = '${login}';\` returns no rows. If you enjoyed this, [a star](https://github.com/Karthik-beta/Blinkql) would fix that and help the next contributor find Blinkql. Only if you like: your work counts just the same.`,
  credits: {
    /** Every contributor so far. The site's build and the README's list come from it. */
    list: "src/site/contributors.json",
    update: "pnpm credits",
  },

  gate: {
    /** Until this day the gate only warns: two weeks after it merged. */
    failsFrom: "2027-01-12",
    skipLabel: "gate:skip",
    test: /\.tests?\.[jt]sx?$|\.spec\.ts$/,
    /** Files that change what people see. */
    look: /^(src|app|docs)\/.*\.(tsx|css|html)$|^index\.html$/,
  },
};
