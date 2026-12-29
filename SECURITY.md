# Security policy

## Reporting a vulnerability

Please **don't** open a public issue, discussion or pull request for a security problem. Report it privately through [GitHub's private vulnerability reporting](https://github.com/Karthik-beta/Blinkql/security/advisories/new) on the repository's Security tab.

Include what you found, how to reproduce it and what an attacker could do with it. If a sample file helps, use synthetic data only.

Reports are acknowledged within 14 days, and usually much sooner. We'll keep you updated while the fix is made, and credit you in the fix's release notes unless you'd rather not be named.

## Disclosure

Once a fix is released, the vulnerability is published as a [GitHub security advisory](https://github.com/Karthik-beta/Blinkql/security/advisories) and listed in the release notes. The first one, [GHSA-g9cm-xff2-88wj](https://github.com/Karthik-beta/Blinkql/security/advisories/GHSA-g9cm-xff2-88wj), was found by the maintainer and fixed in v2.2.0.

The [Security Assessment](https://github.com/Karthik-beta/Blinkql/wiki/Security-Assessment) on the wiki describes the threats we've considered and how they're mitigated, and [GOVERNANCE.md](GOVERNANCE.md) lists who has access to the project's sensitive resources.

## Supported versions

Only the latest version, deployed from `main` to https://blinkql.karthik.nz, receives security fixes.

## Verify a release

For v1.6.1 and later, download `blinkql-dist.tar.gz` from the release assets. [Blinkql releases](https://github.com/Karthik-beta/Blinkql/releases)

Sign in to the GitHub CLI with `gh auth login`, then run this command in your download directory.

```sh
gh attestation verify blinkql-dist.tar.gz --repo Karthik-beta/Blinkql
```

A successful check confirms the archive matches the bytes attested by a Blinkql GitHub Actions build.

Starting with v2.2.0, a separate workflow builds and signs each release, and the signature names it. To check that too, give the workflow and the tag:

```sh
gh attestation verify blinkql-dist.tar.gz --repo Karthik-beta/Blinkql --signer-workflow Karthik-beta/Blinkql/.github/workflows/release-build.yml --source-ref refs/tags/blinkql-v2.2.0
```

This is how GitHub describes [SLSA v1 Build Level 3](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/increase-security-rating). It's our own claim, and nobody has audited it. Releases after v2.2.0 can't be changed once they're published.

Starting with v1.7, the software bill of materials (SBOM) in `blinkql-dist.spdx.json` lists components and their versions so you can check whether a dependency is in the build. To verify the signed SPDX statement for the same archive, run the following command.

```sh
gh attestation verify blinkql-dist.tar.gz --repo Karthik-beta/Blinkql --predicate-type https://spdx.dev/Document/v2.3
```

Add `--format json --jq '.[0].verificationResult.statement.predicate'` to read the signed SBOM and compare it with the release's SPDX file.

## Scope

Blinkql has no backend, no database and no accounts: it's a set of static files, and all analysis happens in your browser tab. Issues we especially want to hear about include:

- Anything that sends your files, queries or results off your computer
- Weaknesses in the Content Security Policy or the cross-origin isolation headers
- Ways for a file or query to run script in the page
- Problems in a dependency that affect Blinkql in practice

[Privacy & Security](https://github.com/Karthik-beta/Blinkql/wiki/Privacy-and-Security) on the wiki describes where your data goes and the measures in place.
