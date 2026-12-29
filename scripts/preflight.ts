// Runs the quick checks that the files you changed need, before you push: Biome on those files,
// the type check, and the unit tests beside them. Whole suites, browser tests, budgets and
// benchmarks run only in CI, and it lists the ones that will.
//
//   pnpm preflight            --json prints the same JSON as CI's report.json
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { isTrivial } from "./change-scope.ts";
import { type Annotation, type FailedJob, failures, markdown, report } from "./ci-report.ts";

/** Biome's file types that this repository has. */
const FORMATTED = /\.(ts|tsx|js|jsx|mjs|cjs|json|jsonc|css)$/;
const TYPED = /\.(ts|tsx)$|^tsconfig.*\.json$|^(package\.json|pnpm-lock\.yaml)$/;

export interface Check {
  /** The CI step that does the same. */
  step: string;
  /** A script in node_modules and its arguments. */
  run: string[];
}

/** The checks for the changed files. `exists` says whether a path is still there. */
export function checksFor(changed: readonly string[], exists: (path: string) => boolean): Check[] {
  const files = changed.filter(exists);
  const formatted = files.filter((path) => FORMATTED.test(path));
  const tests = new Set(
    files.flatMap((path) => {
      if (/\.test\.([jt]s|tsx)$/.test(path)) return [path];
      const base = path.replace(/\.([jt]s|tsx)$/, "");
      return base === path
        ? []
        : ["ts", "tsx", "js"].map((end) => `${base}.test.${end}`).filter(exists);
    }),
  );
  const checks: Check[] = [];
  if (changed.some((path) => TYPED.test(path))) {
    checks.push({
      step: "Typecheck",
      run: ["typescript/bin/tsc", "-b", "--pretty", "false"],
    });
  }
  if (formatted.length > 0) {
    checks.push({
      step: "Lint and format (Biome)",
      run: [
        ...["@biomejs/biome/bin/biome", "ci", "--reporter=github"],
        ...["--no-errors-on-unmatched", ...formatted],
      ],
    });
  }
  if (tests.size > 0) {
    checks.push({
      step: "Unit tests with coverage",
      run: ["vitest/vitest.mjs", "run", "--reporter=github-actions", ...tests],
    });
  }
  return checks;
}

/** What CI does for these files that preflight doesn't. */
export function leftToCi(changed: readonly string[]): string[] {
  const always = ["copyright and licence of every file", "pull request title and sign-offs"];
  if (changed.length === 0 || isTrivial(changed)) return always;
  return [
    ...always,
    "every unit test, with the coverage floors",
    "production build",
    "browser tests in Chromium, Firefox and WebKit",
    "bundle budgets, Lighthouse and the benchmark smoke test",
  ];
}

const decode = (text: string) =>
  text
    .replace(/%0D/gi, "")
    .replace(/%0A/gi, "\n")
    .replace(/%3A/gi, ":")
    .replace(/%2C/gi, ",")
    .replace(/%25/g, "%");

/** The annotations in a tool's output: workflow commands, or tsc's `file(line,column): error`. */
export function annotationsIn(output: string, cwd: string): Annotation[] {
  return output.split(/\r?\n/).flatMap((line): Annotation[] => {
    const tsc = /^(\S[^(]*)\((\d+),\d+\): error (TS\d+: .*)$/.exec(line);
    const command = /^::error ([^:]*)::(.*)$/.exec(line.trim());
    if (!tsc && !command) return [];
    const fields = Object.fromEntries(
      (command?.[1] ?? "").split(",").map((field) => {
        const at = field.indexOf("=");
        return [field.slice(0, at).trim(), decode(field.slice(at + 1))];
      }),
    );
    const file = tsc?.[1] ?? fields.file ?? "";
    const path = (isAbsolute(file) ? relative(cwd, file) : file).replaceAll("\\", "/");
    return [
      {
        path: path || ".github",
        start_line: Number(tsc?.[2] ?? fields.line ?? 1),
        annotation_level: "failure",
        title: fields.title ?? null,
        message: tsc?.[3] ?? decode(command?.[2] ?? ""),
      },
    ];
  });
}

const git = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync("git", args, { encoding: "utf8" });
  if (status !== 0) throw new Error(stderr.trim() || `git ${args[0]} failed`);
  return stdout;
};

/** Every file that differs from where the branch left main, committed or not. */
function changedFiles(): string[] {
  const base = git("merge-base", "HEAD", "origin/main").trim();
  const list = (text: string) => text.split("\0").filter(Boolean);
  return [
    ...new Set([
      ...list(git("diff", "--name-only", "--no-renames", "-z", base)),
      ...list(git("ls-files", "--others", "--exclude-standard", "-z")),
    ]),
  ];
}

/** Whether the last commit would conflict with main as last fetched. Null if git can't tell. */
function conflicts(): boolean | null {
  const { status } = spawnSync("git", ["merge-tree", "--write-tree", "HEAD", "origin/main"]);
  return status === 0 ? false : status === 1 ? true : null;
}

if (import.meta.main) {
  // From any folder, as git's paths start at the root.
  process.chdir(git("rev-parse", "--show-toplevel").trim());
  const changed = changedFiles();
  const failed: FailedJob[] = [];
  for (const { step, run } of checksFor(changed, existsSync)) {
    console.error(`${step}…`);
    const [script = "", ...args] = run;
    // Straight to Node, without a shell, so that no file name can be read as a command.
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [`node_modules/${script}`, ...args],
      { encoding: "utf8", maxBuffer: 2 ** 26, env: { ...process.env, NO_COLOR: "1" } },
    );
    if (status === 0) continue;
    const output = `${stdout}\n${stderr}`;
    failed.push({
      name: "preflight",
      conclusion: "failure",
      steps: [{ name: step, conclusion: "failure" }],
      annotations: annotationsIn(output, process.cwd()),
      log: `${output}\n##[error]Process completed with exit code ${status}.`,
    });
  }
  const result = report(
    {
      head: git("rev-parse", "HEAD").trim(),
      run: null,
      behind_main: Number(git("rev-list", "--count", "HEAD..origin/main")),
      conflicts: conflicts(),
      overlaps: null,
    },
    failures(failed),
  );
  process.stdout.write(
    process.argv.includes("--json") ? `${JSON.stringify(result, null, 2)}\n` : markdown(result),
  );
  console.error(`\n${changed.length} changed file(s). CI will also check:`);
  for (const line of leftToCi(changed)) console.error(`- ${line}`);
  if (result.failures.length > 0) process.exit(1);
}
