---
description: "Reusable GitHub Actions workflows for the AXXESS Suite: Python CI, Next.js CI, RepoWatch audit, Render deploy"
---

# axxess-workflows

| | |
|---|---|
| Repository | [axxess-triaxis/axxess-workflows](https://github.com/axxess-triaxis/axxess-workflows) |
| Language | Not detected |
| Default branch | `main` |
| License | None stated |
| Last pushed | 2026-12-14 |

Reusable GitHub Actions workflows for the **AXXESS Suite**. They live here, in a public repo,
because GitHub lets public repos call reusable workflows only from public repos. The shared kit,
[`axxess-suite`](https://github.com/axxess-triaxis/axxess-suite), is public too. Nothing here holds a secret: callers pass their own.

Callers pin a tag, for example `@v1.0.0`.

| Workflow | What |
| --- | --- |
| `python-ci.yml` | Python CI for STILL, Callismatic and Omnidamus: hash-locked requirements installed wheels-only, the package on `PYTHONPATH` rather than installed, `pytest`, an optional extra command. `temp-dirs` points the named env vars at empty folders outside the checkout, for tests that write files. The job is named `pytest` so RepoWatch sees the test run. |
| `next-ci.yml` | CI for the pnpm + Next.js apps (PORT4LLEO, Linksmarty): typecheck, lint, Vitest, an optional extra check, build, Playwright. Each command is an input (`""` skips it); `emulator-command` runs in a second job with Java. The job is named `vitest + playwright` (`vitest` without e2e). |
| `repowatch.yml` | RepoWatch audit, pinned by commit SHA (`repowatch-ref`), on the caller's org or a `repos` list. Uploads the JSON and HTML report plus a Markdown summary. Report-only by default; `fail-on` (for example `dependabot:high,pii,untested_deploys`) fails the job. Optional `token` secret for Dependabot alerts on other repos. The report is as visible as the caller's runs: a public caller should pass no `token`, or its open Dependabot alerts become public. The caller grants `contents`, `pull-requests`, `actions` and `checks` read. |
| `render-deploy.yml` | Render deploy through a deploy hook, guarded: staging never targets a production host, production only targets a registered one. The guard and registry are read from `axxess-suite` (public), with the read-only `suite-token` callers pass; the input is still required. Runs in the GitHub environment named by `stage`. |

```yaml
jobs:
  pytest:
    uses: axxess-triaxis/axxess-workflows/.github/workflows/python-ci.yml@v1.0.0

  repowatch:
    uses: axxess-triaxis/axxess-workflows/.github/workflows/repowatch.yml@v1.0.0
    permissions:
      contents: read
      pull-requests: read
      actions: read
      checks: read
    with:
      repos: ${{ github.event.repository.name }}
```

CI tests each workflow on itself, against `tests/fixtures`.
