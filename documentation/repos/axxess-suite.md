---
description: "AXXESS Suite shared kit: model defaults, stage and secrets helpers, reusable CI workflows"
---

# axxess-suite

| | |
|---|---|
| Repository | [axxess-triaxis/axxess-suite](https://github.com/axxess-triaxis/axxess-suite) |
| Language | Python |
| Default branch | `main` |
| License | None stated |
| Last pushed | 2026-12-10 |

The shared kit for the **AXXESS Suite**: AXXESS TRIaxis, Callismatic, Omnidamus, PORT4LLEO and
Linksmarty, with STILL as the harness (its contract ships as `still-client` from the STILL repo)
and RepoWatch in CI/CD. Public. Products pin a release wheel by URL and hash.

## What is in it (v0.6.3)

| Part | What |
| --- | --- |
| `src/axxess_suite/defaults/models.json` | The model defaults (Groq chain, Nebius, Bedrock, paid-provider switch). The single source: the TS kit (v0.2.0) is generated from it. |
| `axxess_suite.defaults` | Reads that file; `paid_models_enabled()`; `env_first()`. Standard library only. |
| `axxess_suite.models` | `build_model(bedrock_region=..., bedrock_only=False)`: Callismatic's model chain, unchanged, with the region passed explicitly. Needs the `models` extra (`strands-agents`, `boto3`). |
| `src/axxess_suite/defaults/prod_registry.json` | Production identifiers: the STILL production bus, the production custom domains, the known staging hosts, and the `AXXESS_SUITE_STAGE` vocabulary. Never `*.vercel.app`. PORT4LLEO and Linksmarty production hosts are pending (D6, D10). |
| `axxess_suite.registry` | `is_production_identifier(value)`, `require_not_production(stage, **values)`. Standard library only. |
| `axxess_suite.stage` | `current_stage()` (development, staging, production; unset is development), `require_staging()`, `side_effects_allowed()` (production, or `AXXESS_SUITE_SIDE_EFFECTS=enabled`), `guard(**values)`. Standard library only. |
| `axxess_suite.secrets` | `load_secret(arn)`, `load_json_secret_into_env(arn, file_keys=..., overwrite=...)`: Callismatic's cold-start secret bootstrap, generalised. Needs `boto3` at runtime. |
| Reusable workflows | `python-ci.yml`, `next-ci.yml`, `repowatch.yml` and `render-deploy.yml` live in the public [axxess-workflows](https://github.com/axxess-triaxis/axxess-workflows) repo (v1.0.0), because public repos can call reusable workflows only from public repos. They are self-tested there. |
| `scripts/render_deploy_guard.py` | The guard `render-deploy.yml` runs (step 10): staging never targets a production host, production only targets a registered one, the hook must be `https://api.render.com/deploy/...`. `render-deploy.yml` checks this repo out at its `suite-ref` with the caller's read-only `suite-token`. |
| `.github/workflows/repowatch-weekly.yml` | Every Monday: axxess-workflows' `repowatch.yml` on the six suite repos and RepoWatch, then one open issue labelled `repowatch` is updated with the summary. This repo is public, so the report is too: give `REPOWATCH_TOKEN`, if ever set, no access to Dependabot alerts. |
| `ts/` (`@axxess-suite/kit`, v0.3.0): `prodRegistry.ts` (generated) and `stage.ts` (`currentStage`, `isProductionIdentifier`, `requireNotProduction`, `sideEffectsAllowed`) | Same rules as the Python modules. |
| `ts/` (`@axxess-suite/kit`, since v0.2.0) | TS kit for AXXESS, PORT4LLEO and Linksmarty: `models.ts` **generated** from `models.json` (`node ts/scripts/generate-models.mjs`; CI fails if stale), `paidModelsEnabled()`, `groqModelIds()`, `groqMaxTokens()`, and `findPublicSecrets()` (the `NEXT_PUBLIC_` secret guard lifted from PORT4LLEO; since v0.6.1 it finds token prefixes anywhere in the value, e.g. `Bearer ghp_...` (and since v0.6.2 `KEY_ghp_...`, since v0.6.3 `KEY_eyJ...` JWTs too), and decodes JWT payloads to check `role`). No dependencies; plain `.ts` with explicit `.ts` imports (needs `allowImportingTsExtensions`, or a bundler that resolves them). |

```python
from axxess_suite.models import build_model

model = build_model(bedrock_region="us-west-2")                       # Callismatic today
model = build_model(bedrock_region="us-east-1", bedrock_only=True)    # Omnidamus today
```

## Environment names

| Name | Meaning | Old names still read |
| --- | --- | --- |
| `GROQ_API_KEY`, `GROQ_MODEL_ID`, `GROQ_FALLBACK_MODEL_ID` (empty drops it), `GROQ_MAX_TOKENS`, `GROQ_BASE_URL` | Free Groq chain | |
| `NEBIUS_API_KEY`, `NEBIUS_MODEL_ID`, `NEBIUS_BASE_URL`, `NEBIUS_MAX_TOKENS` | Nebius Token Factory | |
| `BEDROCK_REGION` | Overrides the region the product passes | |
| `BEDROCK_MODEL_ID` | Bedrock model | `OMNIDAMUS_BEDROCK_MODEL_ID` |
| `AXXESS_SUITE_PAID_MODELS` (`1`, `true`, `yes`, `enabled`) | Paid providers join after Groq | `CALLISMATIC_PAID_FALLBACK`, `AXXESS_AI_PAID_PROVIDERS` |

## Installing in a product

Each `v*` tag has a GitHub Release with the wheel and `SHA256SUMS` (`.github/workflows/release.yml`).
Pin the wheel by URL and hash, so hash-locked, wheels-only installs (and images without git) work;
the release notes give the exact line:

```
axxess-suite[models] @ https://github.com/axxess-triaxis/axxess-suite/releases/download/v0.6.3/axxess_suite-0.6.3-py3-none-any.whl     --hash=sha256:<from SHA256SUMS>
```

An existing release is never replaced, because products pin its hash. For a tag pushed before
the workflow existed, run it by hand with the tag name.

## Development

```
uv pip compile requirements-dev.in --generate-hashes --only-binary :all: --python-version 3.12 \
  --python-platform x86_64-manylinux_2_28 --exclude-newer <7 days ago> -o requirements-dev.txt
PYTHONPATH=src pytest
```

Plan of record: `docs/refactor-survey.md` in `triaxis-private` (steps 7-12 build this repo).
