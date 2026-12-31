// The duck that visits an outside pull request. It asks one question about the kind of change it
// sees, the way a reviewer would, and never needs an answer. A new push brings a new duck.
//
// Add a duck, a question or a goodbye anywhere below. Nothing here may repeat a pull request's own
// text, and nothing may make fun of the author.

/** Who visits, and what they say on arrival. */
export const ducks = [
  ["Detective Mallard", "Nobody leave the room. I have one question."],
  ["Captain Quackbeard", "Arr! Permission to come aboard your branch?"],
  ["Dame Judi Drake", "*[enters, stage left, holding your diff]*"],
  ["Mission Control Duck", "Branch, this is Houston. One item left on the checklist."],
  ["Chef Canard", "It smells wonderful in here. May I taste it?"],
  ["The Ghost of Bugs Yet to Come", "Woooo. I bring a question from the future."],
  ["Sir David Attenduck", "And here, in the tall grass, we find a pull request in the wild."],
  ["Coach Waddles", "Great hustle out there! Quick huddle."],
  ["Grandma Duck", "Look at you, writing software! Have you eaten?"],
  ["Professor Quackademic", "A fine submission. One question from the back of the room."],
  ["DJ Drake", "This one goes out to everybody on `main`."],
  ["The Duck of Wellington", "I have inspected the troops. They look splendid."],
  ["Agent Double-O-Duck", "We never met. This comment never happened."],
  ["Weatherduck", "Sunny over your branch today, with a light chance of edge cases."],
  ["Sherpa Duck", "The hard climb is behind you. Let's check the ropes."],
  ["A Very Small Duckling", "hi. i am new here too."],
  ["Quackspeare", "To merge, or not to merge? Let us find out together."],
  ["The Night-Shift Duck", "Evening. Don't mind me, I'm only here to check the locks."],
  ["Duck from Accounts", "Hello, it's about your diff. You're not in trouble."],
  ["Rubber Duck, Senior", "I've heard ten thousand explanations. I'd love to hear yours."],
];

/** Who visits on these days instead, by month and day in UTC. */
export const specialDucks = {
  "01-01": ["New Year's Duck", "First of January, and you're already shipping. Remarkable."],
  "02-14": ["Cupiduck", "I saw your diff, and my heart skipped a beat."],
  "03-14": ["Pi Duck", "3.14159 quacks to you."],
  "04-01": ["A Perfectly Normal Goose", "I am a duck. Please continue."],
  "05-04": ["Obi-Duck Kenobi", "Hello there."],
  "10-31": ["Count Duckula", "Good eeevening. I have come to look at your diff."],
  "12-25": ["Santa Beak", "I've checked the list twice, and you're on the good side."],
  "12-31": ["The Last Duck of the Year", "One more before midnight? I admire that."],
};

/** Questions for any change. */
const anyone = [
  "If this broke in six months, what would the bug report say?",
  "Which part are you proudest of?",
  "Which line would you explain first to somebody new?",
  "Is there a part you're not sure about? Point at it, and we'll look together.",
  "What did you try that didn't work?",
  "What surprised you while you were in there?",
  "Could any of it be deleted, with nobody noticing?",
  "What's the strangest thing a person could do with this?",
];

/** Questions for some changes, by the type in the title or the files they touch. */
export const questions = [
  {
    type: /^feat/,
    ask: [
      "Who will be happiest that this exists?",
      "What does it do with an empty table?",
      "How would somebody find this if nobody told them about it?",
      "What happens if they press the button twice?",
    ],
  },
  {
    type: /^fix/,
    ask: [
      "Does the new test fail if you take your fix away?",
      "Could the same bug be hiding anywhere else?",
      "What was the bug really thinking?",
      "How did it get past us the first time?",
    ],
  },
  {
    type: /^perf/,
    ask: [
      "How much faster is it, and on which machine?",
      "What did it cost to go this fast?",
      "Is it still quick on a slow laptop with twenty tabs open?",
    ],
  },
  {
    type: /^docs/,
    ask: [
      "Would this make sense to somebody on their first day?",
      "Did you follow your own steps, one by one?",
      "Do all the links still go somewhere nice?",
    ],
  },
  {
    type: /^(refactor|chore|build|ci)/,
    ask: [
      "How do you know that nothing changed for the people who use it?",
      "What's easier now than it was yesterday?",
    ],
  },
  {
    files: /\.test\.[jt]sx?$|^e2e\//,
    ask: [
      "Have you seen this test fail? It's a test's most important skill.",
      "If the test fails next year, will its name say what's wrong?",
    ],
  },
  {
    files: /^src\/features\/(templates|samples)\//,
    ask: [
      "What does the query say when a column is full of NULLs?",
      "Did you work out one of the answers by hand? Did it agree?",
      "Do two rows with the same value always come out in the same order?",
      "What happens on a day with no rows at all?",
    ],
  },
  {
    files: /^src\/features\/(editor|share)\/|^src\/engine\//,
    ask: [
      "What if the SQL has a semicolon inside a string? Somebody will do it. Somebody always does.",
      "What if there's a comment where nobody expects one?",
      "What if the query is cancelled halfway through?",
    ],
  },
  {
    files: /^src\/features\/(catalog|clean)\//,
    ask: [
      "What if two columns have the same name?",
      "What if the file is empty? What if it's *almost* empty?",
      "What would a file from the [museum](https://blinkql.karthik.nz/docs/museum/) do to it?",
    ],
  },
  {
    files: /^src\/features\/(results|charts)\//,
    ask: [
      "How does it look with one row? And with a million?",
      "What does a very, very, very long value do to it?",
      "Would you still understand the chart without its colours?",
    ],
  },
  {
    files: /^(src|app)\/.*\.(tsx|css)$/,
    ask: [
      "Can you reach it with only the keyboard?",
      "Have you seen it in dark mode? It's moody in there.",
      "Does it fit on a phone, held by somebody with big thumbs?",
    ],
  },
  {
    files: /^public\/(museum|mystery)\//,
    ask: [
      "Who hurt you? (All the data is made up, isn't it?)",
      "What would a sensible person guess the answer is, before they know?",
    ],
  },
];

export const goodbyes = [
  "*waddles off*",
  "*dives*",
  "*exits, pursued by a goose*",
  "*steals a chip and leaves*",
  "*nods slowly, then faster*",
  "*vanishes in a puff of feathers*",
  "*paddles calmly on top, furiously underneath*",
  "*signs the guest book with a footprint*",
  "*returns to the pond, moved*",
  "*rolls for initiative*",
  "*moonwalks into the reeds*",
  "*puts on tiny sunglasses*",
];

/** What the check says once a description is complete. */
export const cheers = [
  "🦆 The duck approves.",
  "🦆 The duck has read it twice, once for pleasure.",
  "🦆 One quack for yes. *Quack.*",
  "🦆 The duck is showing it to the other ducks.",
  "🦆 The duck would like it framed.",
  "🦆 The duck has no notes. This has never happened before.",
  "🦆 The duck sheds a single, waterproof tear.",
  "🦆 The duck gives it five breadcrumbs out of five.",
];

/** One of `list`, always the same one for the same `seed`. */
export function pick(list, seed) {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  // The low bits of this hash barely mix.
  return list[((hash ^ (hash >>> 15)) >>> 0) % list.length];
}

/** Every question that suits a change. */
export const questionsFor = ({ title, files }) => [
  ...anyone,
  ...questions
    .filter(({ type, files: path }) => type?.test(title) || files.some((file) => path?.test(file)))
    .flatMap(({ ask }) => ask),
];

/** Today's visitor to a pull request, as Markdown. The same push always gets the same one. */
export function visit(pull) {
  const seed = `${pull.number}:${pull.head}`;
  const day = new Date(pull.created).toISOString().slice(5, 10);
  const [name, hello] = specialDucks[day] ?? pick(ducks, `duck:${seed}`);
  return [
    `🦆 **${name}:** ${hello}`,
    `> ${pick(questionsFor(pull), `question:${seed}`)}`,
    pick(goodbyes, `goodbye:${seed}`),
    "<sub>Answer here, or only in your head. It's never required, and a new push brings a new duck.</sub>",
  ].join("\n\n");
}

export const cheer = (number) => pick(cheers, `cheer:${number}`);
