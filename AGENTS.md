# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Copilot, Cursor and others) working in this repository.

## Purpose

The `axxess-triaxis` GitHub profile repository: `README.md` is the public profile, and scheduled workflows regenerate its stats, badges and activity blocks.

## Repository map

- `README.md`: the profile; the generated block sits between the exact markers defined as `START` and `END` in `scripts/readme-activity.mjs` (`<!-- readme-activity:start (generated; edits here are overwritten) -->` and `<!-- readme-activity:end -->`)
- `scripts/ai-stats/`: `collect.mjs` (gathers stats into `profile/ai-stats.json`), `detectors.mjs`, `render.mjs`, `local-agents.mjs`, each with a sibling `*.test.mjs`
- `scripts/readme-activity.mjs`: refreshes the README activity block; `guard` checks that only the generated block changed
- `profile/`: generated SVGs, badges, JSON and `integrations.md` (API and key inventory with history) written by the workflows
- `portfolio.yml`: self-declared hackathons and corrections read by PORT4LLEO
- `.github/workflows/`: daily `metrics`, `readme-stats`, `ai-stats`, `readme-activity` and weekly CodeQL

## Commands

```bash
node --test scripts/ai-stats/*.test.mjs
node --test scripts/readme-activity.test.mjs
node scripts/ai-stats/collect.mjs --owner axxess-triaxis --out profile/ai-stats.json   # needs GITHUB_TOKEN; other keys optional
```

## CI

`ai-stats.yml` runs the ai-stats tests on pull requests only when they touch `scripts/ai-stats/**` or that workflow. `readme-activity.yml` runs its tests only on its schedule or manual dispatch, so a PR changing `scripts/readme-activity.mjs` gets no CI test run: run the tests locally. The other workflows run on a schedule and commit regenerated files.

## Rules

- Never hand-edit generated blocks or `profile/` outputs; change the script that writes them.
- The CodersRank badges, the "By the numbers" table and the Git Ranker row are maintained by hand: update the value and its source date together.
- Scripts have zero npm dependencies (Node 20+); keep it that way.
- Every value in `profile/ai-stats.json` carries its source and status; never estimate a missing value.
- Actions logs are public: never print private repository names or tokens.
- Never commit secrets, tokens or `.env` files; document new variables by name only.
- Keep changes small and focused; match the style of the surrounding code.

## Further reading

- Header comments in each script document usage, environment variables and failure behaviour.
