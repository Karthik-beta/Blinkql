# House rules

Blinkql is a passion project. Nobody is selling anything, there are no quarterly targets, and the duck runs quality control. This page is about the fun, and the [contributing guide](CONTRIBUTING.md) has everything else.

## The ladder

New to software, or to open source? Start at the bottom and stop wherever you like. Every step counts.

1. **Break it.** [Donate a cursed file](https://github.com/Karthik-beta/Blinkql/issues/new?template=cursed_data.yml). No code, no Git, no setup.
2. **Hang it.** Turn a donated file into an [exhibit](#the-museum) in your first pull request: one CSV, one plaque, and one query that lifts the curse.
3. **Fix it.** Take a [good first issue](https://github.com/Karthik-beta/Blinkql/issues?q=is%3Aopen+label%3A%22good+first+issue%22) with `/claim`. Each says where to look and what done means.
4. **Explain it.** Write down what broke, why, and how you found it, in [Show and tell](https://github.com/Karthik-beta/Blinkql/discussions/categories/show-and-tell). If you're looking for a job, that's a story for your next interview, with a public link to prove it.
5. **Pass it on.** Help the next person up a step.

What you can expect here:

- We aim to reply within 48 hours. If we're late, the bot says sorry and tells on us.
- No question is too small. "I'm stuck" is a complete message.
- A half-finished pull request is welcome. Open it as a draft and say where you got to.

## The ducks

A duck guards every new pull request. Look through your own diff, then delete its line to set it free. That and two lines on what you tried are all we ask before a person reviews your work.

Then the visitors arrive. With each push, a different duck drops in with one question about the kind of change you made: Detective Mallard, Grandma Duck, or somebody stranger on certain days of the year. You never have to answer, and a duck can't fail your pull request. They only ask what a reviewer would wonder too.

Know a duck we haven't met, or a question that once saved you? Add it to [`duck.js`](.github/bot/duck.js).

## The Museum

[The Museum of Cursed Data](https://blinkql.karthik.nz/docs/museum/) collects the worst files we can make. An exhibit is two files in [`public/museum/`](public/museum), and the page finds them by itself:

- `your-file.csv`, up to 100 kB. Smaller is funnier.
- `your-file.json`, its plaque: a `title`, the `artist` (your GitHub name), the `curse`, the `moral`, the `cure` in SQL, one string a line, and the `answer` it returns, as rows of text. Copy [one that's there](public/museum/uninvited-total.json).

In the cure, read the file from `https://blinkql.karthik.nz/museum/your-file.csv`. The tests swap that for your copy, so `pnpm test museum` tells you whether the curse is lifted before anything is online.

**Made-up data only**, never real people's, and only files you're happy to share under the [MIT licence](LICENSE).

If a file under 1 kB crashes Blinkql, the maintainer owes you a poem. If you fix a bug that an exhibit found, write its obituary on the plaque.

## Wishes

Your first merged change earns you one wish: a secret in the command palette. Someone types your words, and Blinkql answers with your reply and your name. Add a line to [`wishes.ts`](src/features/commands/wishes.ts) and open a pull request.

A wish can be silly, but it can't be unkind, advertise anything or get in the way of a real command. Try `duck` to see one.

## Mysteries

[Who dropped the cakes?](https://blinkql.karthik.nz/docs/mystery/) is a detective story solved in SQL. To write the next one, propose the plot in [Ideas](https://github.com/Karthik-beta/Blinkql/discussions/categories/ideas) without giving away the ending. Suspects are made up, unless a contributor asks to be one.

## The nest

Run `pnpm nest`. That's all we're saying.

If you get to the end, sign the hatchery in a pull request, and keep the answers to yourself:

| Hatched by | Would like to be remembered as |
|---|---|
| *Nobody yet. The eggs are getting impatient.* | |

## The Byte Heist

The workbench may load 250 kB of JavaScript, and it's nearly full. Every new feature needs room, so we need thieves.

Take bytes out of the first load without taking anything away from the people who use it. CI measures the haul as the "Workbench (/app/): initial JavaScript" size before and after your change. The bytes go into the vault under your name, and you can spend them on a feature you want, or give them away. The limit itself never goes up.

| Thief | Haul | Pull request | Spent on |
|---|---:|---|---|
| *The vault is empty. Suspicious.* | | | |

## Query Crimes

The most horrible SQL that still gives the right answer, and the prettiest picture drawn with nothing but a query. Post a share link in [Show and tell](https://github.com/Karthik-beta/Blinkql/discussions/categories/show-and-tell). There's no deadline and there are no judges, only witnesses.

## Terrible ideas

Post yours in [Ideas](https://github.com/Karthik-beta/Blinkql/discussions/categories/ideas) with a title that starts "Terrible idea:", and vote for the worst. The winner ships on 1 April 2027, switched off until someone asks for it.

## Where the fun stops

Jokes never touch your data, a query's answer, privacy, accessibility or speed. Security reports, the [code of conduct](CODE_OF_CONDUCT.md) and reviews are always serious, and kind.
