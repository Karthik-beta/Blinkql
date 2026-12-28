// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildEnv, compare, firstDifference, releaseTag } from "./repeat-build.ts";

const files = (entries: Record<string, string>) =>
  new Map(Object.entries(entries).map(([path, text]) => [path, Buffer.from(text)]));

describe("compare", () => {
  it("finds nothing when every file is the same", () => {
    const same = files({ "index.html": "a", "assets/app-AAAAAAAA.js": "b" });
    expect(compare(same, new Map(same))).toEqual([]);
  });

  it("shows where a text file first differs", () => {
    const [problem, ...rest] = compare(
      files({ "sw.js": "one\ntwo" }),
      files({ "sw.js": "one\ntwi" }),
    );
    expect(rest).toEqual([]);
    expect(problem).toContain("differs: sw.js");
    expect(problem).toContain("first difference at byte 6, line 2");
    expect(problem).toContain('"one\\ntwi"');
  });

  it("pairs a file whose content hash changed its name", () => {
    const problems = compare(
      files({ "assets/app-AAAAAAAA.js": "x = 1" }),
      files({ "assets/app-Bb_-bbbb.js": "x = 2" }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("(rebuilt as assets/app-Bb_-bbbb.js)");
  });

  describe("in another folder, which gives some files another name", () => {
    const site = (hash: string, code = "x = 1") => {
      const page = `<script src="/assets/app-${hash}.js">`;
      const revision = createHash("md5").update(page).digest("hex");
      return files({
        "index.html": page,
        "sw.js": `[{url:"index.html",revision:"${revision}"},{url:"assets/app-${hash}.js"}]`,
        [`assets/app-${hash}.js`]: code,
      });
    };

    it("accepts files that differ only by those names", () => {
      expect(compare(site("AAAAAAAA"), site("Bb_-bbbb"))).toEqual([]);
    });

    const worker = (...names: string[]) =>
      files({
        "sw.js": `precache([${names.map((name) => `{url:"${name}",revision:null}`).join(",")}])`,
        ...Object.fromEntries(names.map((name) => [name, "same"])),
      });

    it("accepts the service worker's list in the order of the new names", () => {
      const published = worker("app-DDDDDDDD.css", "app-EEEEEEEE.js");
      expect(compare(published, worker("app-AAAAAAAA.js", "app-DDDDDDDD.css"))).toEqual([]);
    });

    it("still reports a file missing from the service worker's list", () => {
      const rebuilt = new Map(worker("a.css", "b.js"));
      rebuilt.set("sw.js", Buffer.from(String(rebuilt.get("sw.js")).replace(/,\{.*\}/, "")));
      expect(compare(worker("a.css", "b.js"), rebuilt)).toHaveLength(1);
    });

    it("still reports the one file whose content changed", () => {
      const problems = compare(site("AAAAAAAA"), site("Bb_-bbbb", "x = 2"));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("differs: assets/app-AAAAAAAA.js");
    });

    it("still reports a revision that isn't the file's", () => {
      const rebuilt = new Map(site("Bb_-bbbb"));
      const worker = String(rebuilt.get("sw.js")).replace(
        /revision:"\w+"/,
        `revision:"${"0".repeat(32)}"`,
      );
      rebuilt.set("sw.js", Buffer.from(worker));
      expect(compare(site("AAAAAAAA"), rebuilt)).toHaveLength(1);
    });
  });

  it("lists files that only one side has", () => {
    expect(compare(files({ "a.txt": "a" }), files({ "b.txt": "a" }))).toEqual([
      "only in the published archive: a.txt",
      "only in the rebuild: b.txt",
    ]);
  });
});

it("gives no text difference for a binary file", () => {
  expect(firstDifference(Buffer.from([0, 1]), Buffer.from([0, 2]))).toBeUndefined();
});

it("reports a longer file as differing where the shorter one ends", () => {
  expect(firstDifference(Buffer.from("ab"), Buffer.from("abc"))).toContain("at byte 2,");
});

it("takes only release tags", () => {
  expect(releaseTag("blinkql-v2.1.0")).toBe("blinkql-v2.1.0");
  for (const tag of ["v2.1.0", "main", "blinkql-v2.1.0; echo", "blinkql-v2.1.0\n"]) {
    expect(() => releaseTag(tag)).toThrow("isn't a release tag");
  }
});

it("keeps the token and the settings that change a build out of the rebuild", () => {
  const env = buildEnv({
    PATH: "p",
    GH_TOKEN: "t",
    NODE_ENV: "development",
    BLINKQL_ANALYZE: "1",
    VITE_X: "y",
  });
  expect(env).toEqual({ PATH: "p", LEFTHOOK: "0" });
});
