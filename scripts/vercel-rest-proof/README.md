# Blinkql static deployment REST proof

This proof uses the production build at `b2ae48f0`. The packager stages the real build on disk.
The API tests start a server on `127.0.0.1` and send three synthetic files with a fixture credential.

## Run locally

From the repository root, use the pinned pnpm version and Node 24, the deployment workflow's build runtime.

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/vercel-rest-proof/package.ts
node scripts/vercel-rest-proof/package.ts --verify "<printed package path>"
node --test scripts/vercel-rest-proof/api.test.mts
```

The temporary package contains `project/vercel.json` beside `project/dist/` and a `manifest.json`
outside `project/`. The file references use paths relative to `project/`. The staged configuration
preserves Blinkql's headers, redirects, and Git deployment setting. It selects **Other** with
`framework: null`, sets `outputDirectory` to `dist`, and leaves the install and build commands
empty. The current clean URLs use directory indexes and the explicit `/app` and `/docs` redirects.
The `cleanUrls` option defaults to `false`, which preserves Blinkql's `/app/index.html` service
worker fallback. [Vercel static configuration](https://vercel.com/docs/project-configuration/vercel-json) · [Skip Build Step](https://vercel.com/docs/builds/configure-a-build#skip-build-step)

The build produced 68 package files totaling 87,942,881 bytes. The largest file was a
39,362,651-byte DuckDB WASM. SHA-256 matched all 67 staged `dist` files to their originals.
Validation covered 12 clean page paths, two permanent redirects, and header rules at 79 paths,
including the service worker, hashed assets, and versioned extensions.
The verifier also checks that page assets, both DuckDB worker/WASM variants, and the Workbox script
exist. Rechecking a staged copy failed after dropping CSP, removing a docs index, and changing an
asset's bytes. The 10 mock API tests and 15 Chromium header and offline tests passed locally.

The API test sends binary bodies with `Content-Length` and `x-vercel-digest` to `POST /v2/files`.
It creates a file deployment with `POST /v13/deployments` using `{file, sha, size}` references and
the project ID, then reads `GET /v13/deployments/{id}`. The tests cover both empty and JSON upload
responses, an omitted preview target, the explicit production target, upload and creation failures,
and polling through `READY` to `PROMOTED` for production. [Upload files](https://vercel.com/docs/rest-api/deployments/upload-deployment-files) · [Create deployment](https://vercel.com/docs/rest-api/deployments/create-a-new-deployment) · [Get deployment](https://vercel.com/docs/rest-api/deployments/get-a-deployment-by-id-or-url)

## Proposed GitHub integration

1. **Gate production on the exact CI SHA.** Keep the successful `CI` `workflow_run` for a push
   to this repository's `main`. Check out the event's `head_sha` explicitly and require it to match
   current `main` before creation. The baseline's manual `main` dispatch checks only the branch.
   If manual dispatch is retained, use the read-only workflow runs API for `ci.yml` and require a
   successful completed `push` run on `main` for that exact SHA. Stop if any check fails or is
   unavailable. Serialize production creation and wait for each accepted deployment before the next
   one can move the production domain. [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) · [List workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow)
2. **Build and verify before issuing a deploy credential.** Build from the selected SHA with frozen
   dependencies. Hand the verified package, manifest, and SHA to the upload job from the same run.
   Require a matching SHA-256 artifact digest, then recheck the staged config, paths, and manifest.
   Send those bytes only. Keep Vercel Git deployment disabled. [GitHub artifact download](https://github.com/actions/download-artifact#usage) · [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration)
3. **Give each environment its own credential and target.** Keep `pull_request` previews limited
   to same-repository branches and exclude Dependabot. Use the `Preview` environment with a
   preview-only identity and omit `target`. Use the protected `Production` environment and its
   separate identity for `target: production`. Scope credentials to the upload job. Preserve a
   successful deployment's ID and URL for the exact SHA. Reconcile an ambiguous create response
   or a timed-out deployment before starting another production deployment. Require `PROMOTED`,
   confirm the configured domain resolves to that deployment ID, and keep the live header check.
   [GitHub environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) · [Vercel alias lookup](https://vercel.com/docs/rest-api/aliases/get-an-alias)

## Authorized preview gates

- **Credentials.** Verify that a project-scoped token, or a project-scoped GitHub OIDC exchange,
  can upload to `/v2/files`, create in the existing project, and read full deployment status.
  The upload route exposes team selectors and has no project parameter. Confirm the preview
  identity cannot create a production deployment, promote, change settings, or act on another
  project. Verify these boundaries from provider policy or in a disposable project before giving
  an identity access to Blinkql. If the existing project cannot enforce preview-only access, a
  separately scoped preview project requires approval. [Vercel access tokens](https://vercel.com/docs/accounts/access-tokens) · [Vercel OIDC](https://vercel.com/docs/cli/oidc)
- **Artifact ingestion.** Upload the exact checked package and confirm the plan accepts its byte
  count, file count, and large WASM. Check the Vercel logs for `dist` as output and skipped install
  and build commands. Confirm the existing project preset, root directory, and Ignored Build Step
  allow the REST file deployment while preserving Git deployment controls. The published project
  schema declares Draft 4 but contains a numeric `exclusiveMinimum` under function queue triggers,
  so the strict schema check stopped on Vercel's schema. Verify configuration acceptance on the
  preview. [Published schema](https://openapi.vercel.sh/vercel.json) · [Vercel limits](https://vercel.com/docs/limits#static-file-uploads)
- **Serving and access.** Confirm the API-created preview is protected and reaches `READY` with
  its own URL. As an authorized viewer, check the 308 redirects from `/app` and `/docs`, the 200
  pages at `/`, `/app/`, `/docs/`, and nested docs, and the `/app/index.html` fallback. Expect
  404 at `/vercel.json` and `/dist/index.html`. Check CSP, COOP, COEP, CORP and the other
  configured headers, including cache policy on `/sw.js`, real hashed
  assets, and versioned extensions. Verify WASM bytes and MIME type, browser isolation, a local
  query, and offline reload. Confirm the preview leaves the production domain on its current
  deployment. [Vercel Authentication](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication)

Production promotion and domain attachment require a separately authorized cutover. Keep the v1.7
security finding open until the preview gates pass and the replacement workflow demonstrably stops
installing or running the CLI.
