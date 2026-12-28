// Shows how this checkout changes what real queries answer, compared with main. It builds both,
// runs the same queries (cases.ts) in each through Chromium, and fails on a change that isn't meant.
//
//   pnpm behaviour                       against origin/main
//   pnpm behaviour --only types/floats   one query, and the tables it needs
//   --base-ref HEAD^1                    in a pull request's merge commit, its base
//
// It builds main in a worktree beside this one. Slow: it's meant for CI.
import { execSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { type Browser, chromium } from "@playwright/test";
import { currentRun } from "../reuse-results.ts";
import { capture } from "./capture.ts";
import { allCases, type Case } from "./cases.ts";
import {
  type Answers,
  compare,
  headline,
  intended,
  markdown,
  problems,
  type Result,
  section,
} from "./compare.ts";

export const OUT = "behaviour-results";

const sh = (command: string, cwd = process.cwd()) =>
  execSync(command, { cwd, stdio: "inherit", env: { ...process.env, LEFTHOOK: "0" } });

/** A second checkout of `ref`, beside this one. */
export function checkout(ref: string, name: string): string {
  const folder = resolve("..", `${basename(process.cwd())}-behaviour-${name}`);
  if (existsSync(folder)) sh(`git -C "${folder}" checkout --quiet --force --detach ${sha(ref)}`);
  else sh(`git worktree add --quiet --force --detach "${folder}" ${sha(ref)}`);
  return folder;
}
const sha = (ref: string) =>
  execSync(`git rev-parse --verify "${ref}^{commit}"`, { encoding: "utf8" }).trim();

export function build(folder: string): void {
  if (folder !== process.cwd()) sh("pnpm install --frozen-lockfile", folder);
  sh("pnpm build", folder);
}

/** Runs the queries against the build in `folder`, served on `port` as it would be in production. */
export async function answersOf(
  browser: Browser,
  folder: string,
  port: number,
  cases: readonly Case[],
): Promise<Answers> {
  const vite = join(folder, "node_modules/vite/bin/vite.js");
  const server = spawn(process.execPath, [vite, "preview", "--port", `${port}`, "--strictPort"], {
    cwd: folder,
    stdio: "ignore",
  });
  const url = `http://localhost:${port}`;
  try {
    for (
      let tries = 0;
      !(await fetch(url).then(
        (r) => r.ok,
        () => false,
      ));
      tries++
    ) {
      if (tries > 100 || server.exitCode !== null) throw new Error(`No server on port ${port}`);
      await setTimeout(100);
    }
    return await capture(browser, url, cases);
  } finally {
    server.kill();
  }
}

/** Writes both builds' answers and what differs to `OUT`, for the artifact. */
export function keep(name: string, result: Result, base: Answers, head: Answers): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify({ result, base, head }, null, 1)}\n`);
}

/** The pull request's description, read through the API: it's untrusted text. */
async function description(): Promise<string> {
  const { api, ref } = currentRun();
  const number = /^refs\/pull\/(\d+)\/merge$/.exec(ref)?.[1];
  if (!number) return "";
  const { body } = (await api(`pulls/${number}`)) as { body: string | null };
  return body ?? "";
}

/** The sample tables a query reads, with the scratch writes before it, so it can run alone. */
export function only(cases: readonly Case[], id: string): Case[] {
  const wanted = cases.find((one) => one.id === id);
  if (!wanted) throw new Error(`No query called ${id}`);
  const sql = wanted.tabs.map((tab) => tab.sql).join("\n");
  const needsScratch = sql.includes("scratch");
  return cases.filter((one) => {
    if (one === wanted) return true;
    if (needsScratch && one.id.startsWith("write/"))
      return cases.indexOf(one) < cases.indexOf(wanted);
    const table = /^sample\/(\w+)$/.exec(one.id)?.[1];
    return table !== undefined && new RegExp(`\\b${table}\\b`).test(sql);
  });
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { "base-ref": { type: "string", default: "origin/main" }, only: { type: "string" } },
  });
  const started = Date.now();
  const all = await allCases();
  const cases = values.only ? only(all, values.only) : all;
  const main = checkout(values["base-ref"], "base");
  build(main);
  build(process.cwd());
  const browser = await chromium.launch();
  const [base, head] = await Promise.all([
    answersOf(browser, main, 5310, cases),
    answersOf(browser, process.cwd(), 5311, cases),
  ]);
  await browser.close();

  const result = compare(cases, base, head);
  const intents = intended(await description());
  const failed = problems(cases, head, result, intents);
  keep("comparison", result, base, head);
  const seconds = Math.round((Date.now() - started) / 1000);
  const text = `${markdown(result, failed)}Took ${seconds} s.\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `report=${JSON.stringify(section(result, failed))}\n`,
    );
    // Counts only: the runner reads commands in what a step prints.
    process.stdout.write(`${headline(result)} ${failed.length} problem(s), see the summary.\n`);
  } else {
    process.stdout.write(text);
  }
  if (failed.length > 0) process.exitCode = 1;
}
