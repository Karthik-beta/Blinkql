// A hunt for curious people: `pnpm nest` asks a question, and `pnpm nest <answer>` tries one.
//
// Everything in nest.json is encrypted, each part with the answer to the question before it, so
// neither this file nor its history gives anything away. The first part opens without an answer.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

/** What an answer opens: something to read, the next question unless it's the end, and a film. */
export type Egg = { text: string; clue?: string; film?: string[] };

const root = join(import.meta.dirname, "..");
/** Ignored by Git, so everyone's progress is their own. */
const saved = join(root, "nest.local");

/** Forgives capitals, spaces and full stops, but nothing else. */
const plain = (answer: string) =>
  answer
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.join(" ") ?? "";
const keyOf = (answer: string, salt: Buffer) => scryptSync(plain(answer), salt, 32);

export function lay(answer: string, egg: Egg): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyOf(answer, salt), iv);
  const inside = cipher.update(deflateSync(JSON.stringify(egg)));
  cipher.final();
  return Buffer.concat([salt, iv, cipher.getAuthTag(), inside]).toString("base64");
}

/** What's inside, or undefined when it's the wrong answer. */
export function crack(sealed: string, answer: string): Egg | undefined {
  const bytes = Buffer.from(sealed, "base64");
  const key = keyOf(answer, bytes.subarray(0, 16));
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(16, 28));
  decipher.setAuthTag(bytes.subarray(28, 44));
  const inside = decipher.update(bytes.subarray(44));
  try {
    decipher.final();
  } catch {
    return;
  }
  return JSON.parse(inflateSync(inside).toString());
}

const say = (text: string) => process.stdout.write(`${text}\n`);

const misses = [
  "Knock, knock. Nobody's in there.",
  "The egg looked at that answer, and the answer looked away first.",
  "Not that, but it's a lovely thing to have thought of.",
  "You hear a faint quack of encouragement.",
  "Colder. Or warmer. Eggs are bad at this.",
  "That's a stone. A very egg-shaped stone.",
];

async function show({ text, film = [] }: Egg) {
  if (process.stdout.isTTY) {
    for (const frame of film) {
      process.stdout.write(`${frame}\n`);
      await sleep(90);
      process.stdout.write(`\x1b[${frame.split("\n").length}A\x1b[J`);
    }
  }
  say(`\n${text}\n`);
}

async function main(answer: string) {
  const eggs: string[] = JSON.parse(readFileSync(join(import.meta.dirname, "nest.json"), "utf8"));
  const answers: string[] = existsSync(saved) ? JSON.parse(readFileSync(saved, "utf8")) : [""];
  let egg = crack(eggs[answers.length - 1] ?? "", answers.at(-1) ?? "");
  if (!egg) throw new Error("nest.local doesn't fit this nest. Delete it to start again.");

  const next = eggs[answers.length];
  if (plain(answer) && next) {
    const opened = crack(next, answer);
    if (!opened) {
      say(`\n  ${misses[Math.floor(Math.random() * misses.length)]}\n`);
      return;
    }
    answers.push(plain(answer));
    writeFileSync(saved, `${JSON.stringify(answers)}\n`);
    egg = opened;
  }
  await show(egg);
  const found = answers.length - 1;
  say(`  ${"🐥 ".repeat(found)}${"🥚 ".repeat(eggs.length - 1 - found)}`);
  if (egg.clue) say(`\n${egg.clue}\n\n  Think you know? pnpm nest <answer>\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2).join(" "));
