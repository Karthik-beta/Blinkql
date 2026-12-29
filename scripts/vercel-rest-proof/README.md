# Blinkql Vercel REST preview pilot

[Vercel REST preview pilot](../../.github/workflows/vercel-rest-preview.yml) is a manual workflow
for `main` in `Karthik-beta/Blinkql`. The regular CLI preview and production jobs use
[Deploy](../../.github/workflows/deploy.yml). The pilot rejects that workflow's shared Vercel project ID.

The package job builds the dispatched SHA and verifies the files before the `REST Preview` job
can start. The preview job downloads that run's artifact by ID and fails on a SHA-256 digest
mismatch. It rechecks the downloaded package before the deploy step receives the token. The Node
entry point verifies and holds the file bytes in memory before reading the credential. This keeps
the checked bytes and the uploaded bytes identical even if a file changes on disk.
[GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) · [Artifact download inputs](https://github.com/actions/download-artifact/blob/v8.0.2/action.yml)

## Run locally

From the repository root, use the pinned pnpm version and Node 24, the current deployment workflow's
build runtime.

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/vercel-rest-proof/package.ts
node scripts/vercel-rest-proof/package.ts --verify "<printed package path>"
node --test scripts/vercel-rest-proof/api.test.mts
```

The package contains `project/vercel.json` and `project/dist/`. `manifest.json` sits beside
`project/`. The config keeps Blinkql's headers, `/app` and `/docs` redirects, directory indexes,
and disabled Git deployments. It selects **Other** with `framework: null`, sets `outputDirectory`
to `dist`, and leaves the install and build commands empty. The directory indexes preserve
`/app/index.html` for Workbox. [Vercel static configuration](https://vercel.com/docs/project-configuration/vercel-json) · [Skip Build Step](https://vercel.com/docs/builds/configure-a-build#skip-build-step)

The proof at `b2ae48f0` packaged 68 files totaling 87,942,881 bytes, including a 39,362,651-byte
WASM. It checked 12 clean page paths, two redirects, and headers at 79 paths. SHA-256 matched all
67 staged `dist` files to their originals. The pilot tests exercise the same package and API
consumer on `127.0.0.1` with synthetic site files and a fixture credential.

The client posts binary files to `/v2/files` with `Content-Length` and `x-vercel-digest`, then sends
their `{file, sha, size}` references to `POST /v13/deployments`. It supplies the configured project
ID and omits `target`, `gitSource`, `alias`, and `projectSettings`. Vercel documents that an omitted
target creates a Preview deployment. The client reads `GET /v13/deployments/{id}` until the preview
is `READY`, then reports the deployment ID and generated URL. If the create response is ambiguous,
check the disposable project's deployment history before running again.
[Upload files](https://vercel.com/docs/rest-api/deployments/upload-deployment-files) · [Create deployment](https://vercel.com/docs/rest-api/deployments/create-a-new-deployment) · [Get deployment](https://vercel.com/docs/rest-api/deployments/get-a-deployment-by-id-or-url)

## Existing project and permissions

GitHub's public metadata for `Preview` showed no protection rules or deployment branch policy.
GitHub returned 404 for the proposed `REST Preview` environment. The tracked Deploy workflow
uses one Vercel project ID for both targets and references `VERCEL_TOKEN`.
Those records establish the GitHub job wiring. Vercel plan, token scope, and effective REST
deployment permissions require owner or provider confirmation.
[GitHub Preview metadata](https://api.github.com/repos/Karthik-beta/Blinkql/environments/Preview) · [Current Deploy workflow](../../.github/workflows/deploy.yml)

The narrowest documented deploy-capable project role is **Project Developer** assigned to a
**Contributor** on Vercel Enterprise. Project Viewer is read-only. Pro's deploy-capable
**Developer** role applies at team level. Vercel documents **Full Production Deployment** as an
additional grant for direct production CLI deployments, rollback, and promotion. Project
Developers can still deploy to production through a Git merge and have documented project domain
permissions. The REST endpoints do not document a preview-only token scope for this upload and
create sequence. The CLI OIDC policy also grants underlying permissions, which are broader than
the individual command names. A GitHub environment name and an omitted REST `target` establish
job and request behavior, respectively. A token scoped to the disposable project gives the pilot
the documented project boundary once the owner configures it.
[Vercel access roles](https://vercel.com/docs/rbac/access-roles#project-developer) · [Extended permissions](https://vercel.com/docs/rbac/access-roles/extended-permissions) · [Token scopes](https://vercel.com/docs/accounts/access-tokens#token-scoping-levels) · [OIDC scopes](https://vercel.com/docs/cli/oidc#understand-command-based-permissions)

## Owner setup for an authorized preview

1. Supply an already initialized, disposable Vercel project with Vercel Authentication enabled,
   no Git connection, and no live domains or production data. If the project is new, establish its
   first preview with disposable static content under separate authorization. Vercel documents
   that the first REST deployment requires `projectSettings` and saves them for reuse. The pilot
   omits settings writes and expects that setup to be complete.
   [Create deployment](https://vercel.com/docs/rest-api/deployments/create-a-new-deployment) · [Vercel Authentication](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication)
2. Issue a short-expiry access token scoped to **that project only** from an identity with the
   minimum deploy role the plan supports. Use Project Developer on Enterprise where available.
   Verify that this scope can authorize `POST /v2/files`, preview creation, and full status reads.
   The upload route accepts team selectors and has no project selector. If the project-scoped
   upload is denied, keep the pilot blocked and confirm the supported scope with Vercel instead of
   using a broader token. [Vercel access tokens](https://vercel.com/docs/accounts/access-tokens#project-scoped-access-token) · [Upload files](https://vercel.com/docs/rest-api/deployments/upload-deployment-files)
3. In GitHub **Settings → Environments**, create `REST Preview`. Restrict deployments to `main`
   and require a reviewer. Add the disposable project ID as environment variable
   `VERCEL_REST_PREVIEW_PROJECT_ID` and the scoped token as environment secret
   `VERCEL_REST_PREVIEW_TOKEN`. Keep these pilot settings at environment scope.
   [Managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
4. After the reviewed workflow is present on the default branch, an authorized owner can manually
   dispatch it and review the package job before approving `REST Preview`. Use the generated URL
   from the job to verify the protected preview. [Manual dispatch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch)

## Checks still needed on Vercel

Confirm the disposable project accepts the full package and large WASM with the scoped credential,
honors the staged config, and skips install and build commands. The strict schema check in the
original proof stopped because the published schema declares Draft 4 but has a numeric
`exclusiveMinimum` under function queue triggers. Verify config acceptance at Vercel.
[Published project schema](https://openapi.vercel.sh/vercel.json) · [Vercel limits](https://vercel.com/docs/limits#static-file-uploads)

As an authorized viewer, check Vercel Authentication, the 308 redirects at `/app` and `/docs`,
the landing, workbench, and docs pages, and the `/app/index.html` offline fallback. Check security
headers, cache policy on `/sw.js`, hashed assets and extensions, WASM bytes and MIME type, browser
isolation, a local query, and an offline reload.

Keep the v1.7 security finding open through this preview. A future CLI replacement for production
requires a separate cutover with a successful CI run for the exact main SHA, including manual
runs, plus promotion, domain, and live header verification.
