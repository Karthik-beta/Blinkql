import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { verifyArtifact } from "./artifact.ts";

// Preview and Production in .github/workflows/deploy.yml share this project.
const blinkqlProject = "prj_ZYMbLwKzTqOSE51hwfvZPsWVGkoY";

type Deployment = {
  id?: string;
  projectId?: string;
  target?: string | null;
  readyState?: string;
  url?: string;
};

export async function deployPreview(
  artifact: string,
  projectId: string | undefined,
  readToken: () => string | undefined,
  send = fetch,
) {
  // Retain the inspected bytes so the upload uses the same files the manifest check saw.
  const { files, manifest } = await verifyArtifact(artifact);
  const project = projectId?.trim();
  assert(
    project && /^prj_[a-z0-9]+$/i.test(project),
    "Set VERCEL_REST_PREVIEW_PROJECT_ID to the pilot project ID",
  );
  assert(
    project.toLowerCase() !== blinkqlProject.toLowerCase(),
    "The REST pilot requires a project separate from Blinkql",
  );
  const token = readToken();
  assert(
    typeof token === "string" && /^[a-z0-9._~+/-]+=*$/i.test(token),
    "Set VERCEL_REST_PREVIEW_TOKEN to a valid bearer token in the REST Preview environment",
  );
  const signal = AbortSignal.timeout(8 * 60_000);

  async function request(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await send(new URL(path, "https://api.vercel.com"), {
      ...init,
      headers,
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`${init?.method ?? "GET"} ${path} returned HTTP ${response.status}`);
    }
    return response;
  }

  async function readDeployment(path: string, init?: RequestInit) {
    const response = await request(path, init);
    return (await response.json().catch(() => {
      throw new Error(`Vercel returned invalid deployment JSON at ${path}`);
    })) as Deployment | null;
  }

  for (const { file, sha, size } of manifest) {
    const bytes = files.get(file);
    assert(bytes);
    const response = await request("/v2/files", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(size),
        "x-vercel-digest": sha,
      },
      body: bytes,
    });
    await response.body?.cancel();
  }

  const created = await readDeployment("/v13/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "blinkql-rest-preview", project, files: manifest }),
  });
  assert(
    typeof created?.id === "string" && /^dpl_[a-z0-9]+$/i.test(created.id),
    "Vercel returned no valid deployment ID",
  );
  const id = created.id;
  assert((created.target ?? null) === null, `Vercel created ${id} outside Preview`);

  const statusPath = `/v13/deployments/${id}`;
  for (;;) {
    const status = await readDeployment(statusPath);
    assert(status?.id === id, `Vercel returned a different deployment for ${id}`);
    assert((status.target ?? null) === null, `Deployment ${id} is outside Preview`);
    assert((status.projectId ?? project) === project, `Deployment ${id} is in a different project`);
    if (status.readyState === "READY") {
      assert(
        typeof status.url === "string" && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(status.url),
        `Ready preview ${id} has no valid hostname`,
      );
      return { id, url: `https://${status.url}` };
    }
    assert(
      status.readyState === "INITIALIZING" ||
        status.readyState === "QUEUED" ||
        status.readyState === "BUILDING",
      `Preview ${id} entered a terminal or unknown state`,
    );
    await setTimeout(2000, undefined, { signal });
  }
}
