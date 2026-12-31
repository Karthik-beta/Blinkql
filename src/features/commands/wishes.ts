// Secrets of the command palette: type the words, get the reply. Everyone whose first change lands
// earns one (PLAY.md). Only words that match no command are ever answered.

type Wish = { reply: string; by: string };

/** By what someone types, in lower case. */
export const wishes: ReadonlyMap<string, Wish> = new Map([
  ["duck", { reply: "🦆 The duck is watching.", by: "the duck" }],
  ["xyzzy", { reply: "Nothing happens.", by: "Karthik-beta" }],
  [
    "drop table cakes",
    { reply: "Not again. We've only just finished the paperwork.", by: "the bakery" },
  ],
]);
