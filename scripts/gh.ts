// Runs the GitHub CLI with the login of whoever runs the command.
import { execFile } from "node:child_process";
import type { Context } from "./reuse-results.ts";

export const REPO = "Karthik-beta/Blinkql";

/** Runs `gh` without a shell and returns what it prints. */
export type Gh = (args: readonly string[], input?: string) => Promise<string>;

export const gh: Gh = (args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile("gh", args, { maxBuffer: 2 ** 27 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout);
    });
    child.stdin?.end(input);
  });

export const apiWith =
  (run: Gh): Context["api"] =>
  async (path, body) => {
    const url = path.startsWith("/") ? path.slice(1) : `repos/${REPO}/${path}`;
    const input = body && JSON.stringify(body);
    return JSON.parse(await run(["api", url, ...(input ? ["--input", "-"] : [])], input));
  };
