// Everything that belongs to this repository. The other files here are the same in every repository
// that uses the bot.
export const config = {
  repo: "Karthik-beta/Blinkql",
  project: "Blinkql",
  /** Never thanked, welcomed or reminded. The first one is told when something waits for them. */
  team: ["Karthik-beta"],
  /** How a release pull request's branch starts. */
  releaseBranch: "release-please--",

  gate: {
    /** Until this day the gate only warns: two weeks after it merged. */
    failsFrom: "2027-01-12",
    skipLabel: "gate:skip",
    test: /\.tests?\.[jt]sx?$|\.spec\.ts$/,
    /** Files that change what people see. */
    look: /^(src|app|docs)\/.*\.(tsx|css|html)$|^index\.html$/,
  },
};
