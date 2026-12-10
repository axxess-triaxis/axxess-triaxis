---
description: "Evidence-driven developer skills gap analysis and build-to-proof projects"
---

# Roadslug

| | |
|---|---|
| Repository | [axxess-triaxis/Roadslug](https://github.com/axxess-triaxis/Roadslug) |
| Language | Python |
| Default branch | `main` |
| License | None stated |
| Last pushed | 2026-12-08 |

Evidence-driven developer skills gap analysis and build-to-proof projects.

Roadslug reads a developer's public GitHub repositories, maps what it finds to
skills, and compares them with a target role. Every skill it claims links to a
concrete file, workflow or manifest line, pinned to the commit it analysed.
Anything it only infers is labelled *inferred*, with the reason. For each gap it
suggests 3-5 small build-to-proof projects, each with acceptance criteria and
the evidence Roadslug will detect once the project is done.

## Quick start

Requires Python 3.12+ and [uv](https://docs.astral.sh/uv/).

```sh
uv sync
uv run roadslug analyze <github-user> --role roles/backend-engineer.yml --out reports/
```

This writes `reports/<user>--backend-engineer.md` and `.json`.

Try it offline on the recorded fixtures (no network, no token):

```sh
uv run roadslug analyze octocat --role roles/fullstack-ts.yml \
  --fixtures tests/fixtures/github/octocat --out reports/
```

A committed example of that output is in
[`examples/octocat--fullstack-ts.md`](https://github.com/axxess-triaxis/Roadslug/blob/main/examples/octocat--fullstack-ts.md)
(and [`.json`](https://github.com/axxess-triaxis/Roadslug/blob/main/examples/octocat--fullstack-ts.json)).

### GitHub token (optional)

Without a token GitHub allows 60 API requests an hour, which covers roughly
15 repositories (about 3-4 requests per repo plus manifests). For more, set
`GITHUB_TOKEN` to a token with no scopes (public data only):

```sh
export GITHUB_TOKEN=...   # never commit it
```

If the rate limit is hit, Roadslug waits for the reset when it is at most
`--max-wait` seconds away (default 60), and otherwise stops with a clear error.
Secondary limits (`Retry-After`) are honoured the same way.

### Options

| Option | Meaning |
|---|---|
| `--role, -r PATH` | Role profile YAML (required). |
| `--out, -o DIR` | Output directory (default `reports/`). |
| `--fixtures DIR` | Replay recorded API responses instead of calling GitHub. |
| `--record DIR` | Save every API response to `DIR` (to build new fixtures). |
| `--include-forks` | Also analyse forks (off by default: forked code is not the user's own work). |
| `--max-repos N` | Analyse at most N repositories (alphabetical). |
| `--max-wait S` | Longest rate-limit wait in seconds (default 60). |

## What it detects

Per repository (default branch, pinned to its head commit):

- **Languages** from source files (`.py`, `.ts`, `.go`, `.rs`, `.cs`, `.java`, ...).
  If GitHub's language stats report a language but no matching file is found,
  the language is *inferred*.
- **Frameworks and libraries** from manifests: `package.json`, `pyproject.toml`,
  `requirements*.txt`, `go.mod`, `Cargo.toml`, `*.csproj`, `Gemfile`. Evidence
  links to the exact manifest line.
- **Practices**: tests (test files), CI (`.github/workflows/*.yml`, GitLab, CircleCI),
  documentation (README of 500+ bytes or a `docs/` site), license, containers
  (`Dockerfile`, compose), type checking, linting, dependency automation
  (Dependabot/Renovate), end-to-end tests, Terraform, SQL schemas and migrations,
  OpenAPI files, GraphQL schemas.

Some skills are only *inferred* from dependencies, because a dependency alone
does not prove the skill is used: for example `sqlalchemy` suggests SQL
databases and `fastapi` suggests REST API design. Direct evidence in the same
repository replaces the inference. Vendored folders (`node_modules`, `vendor`,
`dist`, ...) are ignored.

The full catalog of skill ids lives in [`src/roadslug/skills.py`](https://github.com/axxess-triaxis/Roadslug/blob/main/src/roadslug/skills.py).

## Role profiles

```yaml
name: Backend Engineer
description: Builds and runs server-side services and APIs.
required:
  - any_of: [python, go, java, csharp, rust, typescript]
    label: A backend language
    weight: 3
  - skill: testing
    weight: 3
nice_to_have:
  - skill: terraform
    weight: 1
```

Each requirement names one `skill` or `any_of` several (the best match counts).
Weights are any positive numbers. Unknown skill ids are rejected with the list
of valid ids. Two samples ship in [`roles/`](https://github.com/axxess-triaxis/Roadslug/blob/main/roles/): `backend-engineer.yml` and
`fullstack-ts.yml`.

## Coverage score

```
coverage = 100 * sum(weight * credit) / sum(weight)
credit:   has = 1.0, inferred = 0.5, missing = 0.0
```

The report shows the overall score (all requirements) and the required-only
score, each with the formula filled in with the actual weights and credits.

## Report contents

- Coverage scores with the worked formula.
- A table of every requirement with its status.
- **Has**: requirements with direct evidence, each with permalinks.
- **Inferred**: requirements with only inferred evidence, each with the reason.
- **Missing**: requirements with no public evidence.
- **Build-to-proof projects**: 3-5 per gap, with acceptance criteria and the
  proof Roadslug will detect. Projects live in
  [`src/roadslug/data/projects.yml`](https://github.com/axxess-triaxis/Roadslug/blob/main/src/roadslug/data/projects.yml).
- The repositories analysed (with commit) and skipped (with reason).
- Limitations.

## Development

```sh
uv sync
uv run ruff check . && uv run ruff format --check .
uv run mypy
uv run pytest
```

Tests never touch the network (sockets are blocked in `tests/conftest.py`). They
use:

- `tests/fixtures/github/octocat/`: a real recording of GitHub's public demo
  account, made with `--record`;
- `tests/fakegh.py`: a synthetic user written in the same format, covering
  pagination, manifests, CI, inferred skills and skipped repos.

`tests/test_cli.py` checks that `examples/` matches what the CLI produces from
the fixtures. After changing the output format, regenerate it:

```sh
uv run roadslug analyze octocat --role roles/fullstack-ts.yml \
  --fixtures tests/fixtures/github/octocat --out examples \
  --generated-at 2026-12-01T00:00:00+00:00
```

To re-record the fixtures (uses the network):

```sh
rm -rf tests/fixtures/github/octocat
uv run roadslug analyze octocat --role roles/fullstack-ts.yml \
  --record tests/fixtures/github/octocat --out reports/
```
