import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { buffer } from "node:stream/consumers";
import { type TestContext, test } from "node:test";
import { fileReference } from "./file-reference.ts";

const authorization = "Bearer synthetic-fixture";
const fixtureFiles = [
  [
    "vercel.json",
    Buffer.from(
      '{"framework":null,"outputDirectory":"dist","installCommand":"","buildCommand":""}',
    ),
  ],
  ["dist/index.html", Buffer.from("<p>π</p>")],
  ["dist/assets/example.wasm", Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])],
] as const;

type Deployment = {
  id?: string;
  target?: "production" | "staging" | null;
  readyState?: string;
  readySubstate?: string;
  url?: string;
};

// This client accepts a port assigned by the mock and sends only the fixtures above.
async function deployFixture(port: number, target: "preview" | "production") {
  async function request(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", authorization);
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`${init?.method ?? "GET"} ${path} returned HTTP ${response.status}`);
    }
    return response;
  }

  const files = [];
  for (const [file, bytes] of fixtureFiles) {
    const reference = fileReference(file, bytes);
    const response = await request("/v2/files", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(reference.size),
        "x-vercel-digest": reference.sha,
      },
      body: bytes,
    });
    await response.body?.cancel();
    files.push(reference);
  }

  const response = await request("/v13/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "blinkql-fixture",
      project: "prj_fixture",
      files,
      ...(target === "production" ? { target } : {}),
    }),
  });
  const created = (await response.json()) as Deployment | null;
  assert(typeof created?.id === "string" && created.id, "Deployment creation returned no ID");

  // Poll by ID even when creation returns READY. The full GET view includes the URL and substate.
  const expectedTarget = target === "production" ? "production" : null;
  const path = `/v13/deployments/${encodeURIComponent(created.id)}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const deployment = (await (await request(path)).json()) as Deployment | null;
    assert(deployment?.id === created.id, "Deployment status returned a different ID");
    assert.equal(deployment.target ?? null, expectedTarget, "Deployment target differs");
    if (deployment.readyState === "READY") {
      if (target === "production" && deployment.readySubstate !== "PROMOTED") continue;
      assert(
        typeof deployment.url === "string" && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(deployment.url),
        "Ready deployment has no valid hostname",
      );
      return { id: deployment.id, url: `https://${deployment.url}` };
    }
    const pending = ["INITIALIZING", "QUEUED", "BUILDING"].some(
      (state) => state === deployment.readyState,
    );
    assert(pending, `Deployment reported ${deployment.readyState}`);
  }
  throw new Error(`Deployment did not reach the required ${target} state`);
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
  return { port: address.port, requests };
}

const id = "dpl_fixture";
const uploads = [{}, { body: {} }, { body: { urls: [] } }];
const accepted = { body: { id, readyState: "QUEUED" } };
const hostname = "blinkql-fixture.example.invalid";
const preview = { id, target: null, readyState: "READY", url: hostname };
const production = { id, target: "production", readyState: "READY", url: hostname };

test("uploads the exact bytes and creates a preview with target omitted", async (context) => {
  const { port, requests } = await startMock(context, [
    ...uploads,
    accepted,
    { body: { ...preview, readyState: "BUILDING" } },
    { body: preview },
  ]);
  assert.deepEqual(await deployFixture(port, "preview"), { id, url: `https://${hostname}` });

  const references = [
    { file: "vercel.json", sha: "f7908ea6acc57d77a5330331cd09378724333844", size: 81 },
    { file: "dist/index.html", sha: "7d64746e1460bd39e844a4ac44137efa2acda8dc", size: 9 },
    { file: "dist/assets/example.wasm", sha: "c6006650182737e2b09bada7fc0774812b802917", size: 8 },
  ];
  assert.deepEqual(
    requests.map(({ method, path }) => `${method} ${path}`),
    [
      "POST /v2/files",
      "POST /v2/files",
      "POST /v2/files",
      "POST /v13/deployments",
      `GET /v13/deployments/${id}`,
      `GET /v13/deployments/${id}`,
    ],
  );
  for (const request of requests) assert.equal(request.headers.authorization, authorization);
  for (const [index, reference] of references.entries()) {
    const upload = requests[index];
    assert(upload && fixtureFiles[index]);
    assert.equal(upload.headers["content-type"], "application/octet-stream");
    assert.equal(upload.headers["content-length"], String(reference.size));
    assert.equal(upload.headers["x-vercel-digest"], reference.sha);
    assert.deepEqual(upload.body, fixtureFiles[index][1]);
  }
  const create = requests[3];
  assert(create);
  assert.equal(create.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(create.body.toString()), {
    name: "blinkql-fixture",
    project: "prj_fixture",
    files: references,
  });
});

test("sets the production target and waits for promotion past READY", async (context) => {
  const { port, requests } = await startMock(context, [
    ...uploads,
    { body: { id, readyState: "READY" } },
    { body: { ...production, readySubstate: "STAGED" } },
    { body: { ...production, readySubstate: "ROLLING" } },
    { body: { ...production, readySubstate: "PROMOTED" } },
  ]);
  assert.deepEqual(await deployFixture(port, "production"), { id, url: `https://${hostname}` });
  const create = requests[3];
  assert(create);
  assert.equal(JSON.parse(create.body.toString()).target, "production");
  assert.equal(requests.length, 7);
});

test("stops on an upload denial without creating a deployment", async (context) => {
  const { port, requests } = await startMock(context, [{ status: 403 }]);
  await assert.rejects(deployFixture(port, "preview"), /POST \/v2\/files returned HTTP 403/);
  assert.equal(requests.length, 1);
});

test("surfaces a rejected creation without another POST", async (context) => {
  const { port, requests } = await startMock(context, [...uploads, { status: 429 }]);
  await assert.rejects(deployFixture(port, "preview"), /POST \/v13\/deployments returned HTTP 429/);
  assert.equal(requests.length, 4);
});

for (const [label, body, error] of [
  ["a build error", { ...preview, readyState: "ERROR" }, /Deployment reported ERROR/],
  ["a canceled deployment", { ...preview, readyState: "CANCELED" }, /Deployment reported CANCELED/],
  ["a mismatched target", production, /Deployment target differs/],
  ["a missing hostname", { ...preview, url: undefined }, /no valid hostname/],
] as const) {
  test(`rejects ${label}`, async (context) => {
    const { port } = await startMock(context, [...uploads, accepted, { body }]);
    await assert.rejects(deployFixture(port, "preview"), error);
  });
}

test("rejects a creation response without an ID", async (context) => {
  const { port } = await startMock(context, [...uploads, { body: { readyState: "QUEUED" } }]);
  await assert.rejects(deployFixture(port, "preview"), /Deployment creation returned no ID/);
});

test("fails when production stays staged for the entire polling budget", async (context) => {
  const staged = { body: { ...production, readySubstate: "STAGED" } };
  const { port, requests } = await startMock(context, [
    ...uploads,
    accepted,
    staged,
    staged,
    staged,
    staged,
  ]);
  await assert.rejects(
    deployFixture(port, "production"),
    /did not reach the required production state/,
  );
  assert.equal(requests.length, 8);
});
