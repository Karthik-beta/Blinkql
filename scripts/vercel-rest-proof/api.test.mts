import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buffer } from "node:stream/consumers";
import { type TestContext, test } from "node:test";
import { docsPages, docsPath } from "../../src/docs/pages.ts";
import { extensionChecksums, extensionsVersion } from "../../src/engine/extensions.ts";
import { packageArtifact } from "./artifact.ts";
import { deployPreview } from "./preview.ts";

const project = "prj_fixture";
const token = "synthetic-fixture";
const id = "dpl_fixture";
const hostname = "blinkql-fixture.example.invalid";
const ready = { id, projectId: project, target: null, readyState: "READY", url: hostname };
const created = { body: { id, readyState: "QUEUED" } };
const wasmPath = "dist/assets/duckdb-eh-fixture.wasm";
const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);

async function fixtureArtifact(context: TestContext) {
  const temporary = await mkdtempDisposable(join(tmpdir(), "blinkql-rest-fixture-"));
  context.after(() => temporary.remove());
  const path = temporary.path;
  const artifact = join(path, "artifact");
  await mkdir(artifact);
  const html = Buffer.from('<p>π</p><script src="/assets/probe.js"></script>');
  const script = Buffer.from("/* fixture */");
  const files = new Map([
    ["dist/index.html", html],
    ["dist/app/index.html", html],
    ["dist/docs/index.html", html],
    ["dist/assets/probe.js", script],
    [wasmPath, wasm],
    ["dist/assets/duckdb-mvp-fixture.wasm", wasm],
    ["dist/assets/duckdb-browser-eh.worker-fixture.js", script],
    ["dist/assets/duckdb-browser-mvp.worker-fixture.js", script],
    ["dist/sw.js", Buffer.from('define(["./workbox-abcd"], () => "/app/index.html");')],
    ["dist/workbox-abcd.js", script],
  ]);
  for (const page of docsPages) files.set(`dist${docsPath(page)}index.html`, html);
  for (const file of Object.keys(extensionChecksums)) {
    files.set(`dist/duckdb-extensions/${extensionsVersion}/${file}`, wasm);
  }
  for (const [file, bytes] of files) {
    const localPath = join(path, file);
    await mkdir(dirname(localPath), { recursive: true });
    await writeFile(localPath, bytes);
  }
  const { manifest } = await packageArtifact(join(path, "dist"), artifact);
  files.set("vercel.json", await readFile(join(artifact, "project", "vercel.json")));
  return { artifact, manifest, files };
}

type Reply = { status?: number; body?: unknown };
type RecordedRequest = {
  method: string | undefined;
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: Buffer;
};

async function startMock(context: TestContext, replies: Reply[]) {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (request, response) => {
    const reply = replies[requests.length];
    requests.push({
      method: request.method,
      path: request.url,
      headers: request.headers,
      body: await buffer(request),
    });
    response.statusCode = reply ? (reply.status ?? 200) : 500;
    if (reply?.body !== undefined) response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(reply?.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server[Symbol.asyncDispose]());
  const address = server.address();
  assert(address && typeof address !== "string");
  const send: typeof fetch = (url, init) => {
    assert(url instanceof URL);
    assert.equal(url.origin, "https://api.vercel.com");
    return fetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init);
  };
  return { send, requests };
}

test("uploads the verified bytes and creates a preview with no target or settings", async (context) => {
  const { artifact, files, manifest } = await fixtureArtifact(context);
  const uploads = manifest.map((_, index) => (index === 0 ? { body: { urls: [] } } : {}));
  const { send, requests } = await startMock(context, [
    ...uploads,
    created,
    { body: { ...ready, readyState: "BUILDING" } },
    { body: { ...ready, projectId: undefined, project: { id: project } } },
  ]);
  const preview = await deployPreview(
    artifact,
    project,
    () => {
      // Change a disk file at the point where the client gets its credential.
      writeFileSync(join(artifact, "project", wasmPath), "changed after verification");
      return token;
    },
    send,
  );
  assert.deepEqual(preview, { id, url: `https://${hostname}` });
  assert.deepEqual(
    manifest.find(({ file }) => file === wasmPath),
    {
      file: wasmPath,
      sha: "c6006650182737e2b09bada7fc0774812b802917",
      size: 8,
    },
  );
  for (const request of requests) assert.equal(request.headers.authorization, `Bearer ${token}`);
  for (const [i, file] of manifest.entries()) {
    const upload = requests[i];
    assert(upload);
    assert.equal(upload.method, "POST");
    assert.equal(upload.path, "/v2/files");
    assert.equal(upload.headers["content-type"], "application/octet-stream");
    assert.equal(upload.headers["content-length"], String(file.size));
    assert.equal(upload.headers["x-vercel-digest"], file.sha);
    assert.deepEqual(upload.body, files.get(file.file));
  }
  const [create, firstStatus, finalStatus] = requests.slice(manifest.length);
  assert(create);
  assert.equal(create.method, "POST");
  assert.equal(create.path, "/v13/deployments");
  assert.equal(create.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(create.body.toString()), {
    name: "blinkql-rest-preview",
    project,
    files: manifest,
  });
  for (const status of [firstStatus, finalStatus]) {
    assert.equal(status?.method, "GET");
    assert.equal(status?.path, `/v13/deployments/${id}`);
  }
  assert.equal(requests.length, manifest.length + 3);
});

for (const [label, target, changeBytes, reason] of [
  ["an altered package", project, true, /Artifact bytes changed/],
  [
    "the existing Blinkql project",
    " prj_ZYMbLwKzTqOSE51hwfvZPsWVGkoY ",
    false,
    /requires a project separate/,
  ],
] as const) {
  test(`rejects ${label} before reading the credential or sending a request`, async (context) => {
    const { artifact } = await fixtureArtifact(context);
    if (changeBytes)
      await writeFile(join(artifact, "project", wasmPath), "changed before deployment");
    const { send, requests } = await startMock(context, []);
    await assert.rejects(
      deployPreview(artifact, target, () => assert.fail("Credential read"), send),
      reason,
    );
    assert.equal(requests.length, 0);
  });
}

test("stops on an upload denial without creating a deployment", async (context) => {
  const { artifact } = await fixtureArtifact(context);
  const { send, requests } = await startMock(context, [
    { status: 403, body: { error: { code: "forbidden", message: "Upload denied" } } },
  ]);
  await assert.rejects(
    deployPreview(artifact, project, () => token, send),
    /POST \/v2\/files returned HTTP 403 \(forbidden\)/,
  );
  assert.equal(requests.length, 1);
});

test("rejects a malformed bearer value before sending any request", async (context) => {
  const { artifact } = await fixtureArtifact(context);
  const { send, requests } = await startMock(context, []);
  await assert.rejects(
    deployPreview(artifact, project, () => "invalid\nfixture", send),
    /valid bearer token/,
  );
  assert.equal(requests.length, 0);
});

for (const [label, replies, reason] of [
  ["a rate-limited create", [{ status: 429 }], /POST \/v13\/deployments returned HTTP 429/],
  ["a missing deployment ID", [{ body: {} }], /no valid deployment ID/],
  ["a non-preview create", [{ body: { id, target: "production" } }], /created .* outside Preview/],
  [
    "a mismatched project",
    [created, { body: { ...ready, projectId: "prj_other" } }],
    /different project/,
  ],
  [
    "a mismatched nested project",
    [created, { body: { ...ready, projectId: undefined, project: { id: "prj_other" } } }],
    /different project/,
  ],
  [
    "a response without a project ID",
    [created, { body: { ...ready, projectId: undefined } }],
    /no project ID/,
  ],
  [
    "a build failure",
    [created, { body: { ...ready, readyState: "ERROR" } }],
    /terminal or unknown state/,
  ],
  ["a missing hostname", [created, { body: { ...ready, url: undefined } }], /no valid hostname/],
] as const) {
  test(`rejects ${label} without another create`, async (context) => {
    const { artifact, manifest } = await fixtureArtifact(context);
    const { send, requests } = await startMock(context, [...manifest.map(() => ({})), ...replies]);
    await assert.rejects(
      deployPreview(artifact, project, () => token, send),
      reason,
    );
    assert.equal(requests.length, manifest.length + replies.length);
  });
}

test("keeps the deployment ID and cause when polling loses the connection", async (context) => {
  const { artifact, manifest } = await fixtureArtifact(context);
  const { send, requests } = await startMock(context, [...manifest.map(() => ({})), created]);
  const cause = new Error("Connection lost");
  const interrupted: typeof fetch = async (url, init) => {
    if (url instanceof URL && url.pathname === `/v13/deployments/${id}`) throw cause;
    return send(url, init);
  };
  await assert.rejects(
    deployPreview(artifact, project, () => token, interrupted),
    (error: unknown) => {
      assert(error instanceof Error);
      assert.match(error.message, /GET \/v13\/deployments\/dpl_fixture failed/);
      assert.equal(error.cause, cause);
      return true;
    },
  );
  assert.equal(requests.length, manifest.length + 1);
});
