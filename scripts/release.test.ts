import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

it("makes releases as drafts with a tag, which is what starts the release workflow", () => {
  const config = JSON.parse(readFileSync("release-please-config.json", "utf8"));
  expect(config).toMatchObject({ draft: true, "force-tag-creation": true });
});

// Windows may find WSL's bash, which can't read these paths.
describe.skipIf(process.platform === "win32")("release.yml's publish step", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  const step = workflow.slice(workflow.indexOf("- name: Publish the draft release"));
  const script = step.slice(step.indexOf("run: |\n") + 7).replaceAll(/^ {10}/gm, "");

  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "release-"));
    mkdirSync(join(folder, "files"));
    writeFileSync(join(folder, "files/blinkql-dist.tar.gz"), "archive");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /** Runs the step as GitHub does, with a `gh` that writes down each call. */
  const publish = ({ draft = "true", fails = "", damaged = "" } = {}) => {
    const gh = `gh() {
      echo "$1 $2" >> calls
      case "$1 $2" in
        "$FAILS") return 1 ;;
        "release view") echo "$DRAFT" ;;
        "release download") cp -r files uploaded; [ -z "$DAMAGED" ] || echo > uploaded/blinkql-dist.tar.gz ;;
      esac
    }\n`;
    const { status } = spawnSync("bash", ["-e", "-c", gh + script], {
      cwd: folder,
      env: { ...process.env, TAG: "blinkql-v1.2.3", DRAFT: draft, FAILS: fails, DAMAGED: damaged },
    });
    return { status, calls: readFileSync(join(folder, "calls"), "utf8").trim().split("\n") };
  };

  it("publishes last, after checking the signature and the uploaded files", () => {
    expect(publish()).toEqual({
      status: 0,
      calls: [
        "release view",
        "attestation verify",
        "release upload",
        "release download",
        "release edit",
      ],
    });
  });

  it.each([
    ["there's no release", { fails: "release view" }],
    ["the signature is wrong", { fails: "attestation verify" }],
    ["an upload fails", { fails: "release upload" }],
    ["an uploaded file differs", { damaged: "yes" }],
  ])("leaves the draft alone when %s", (_, problem) => {
    const { status, calls } = publish(problem);
    expect(status).not.toBe(0);
    expect(calls).not.toContain("release edit");
  });

  it("never touches a published release", () => {
    expect(publish({ draft: "false" })).toEqual({ status: 1, calls: ["release view"] });
  });
});
