---
description: "Wix Velo page code for the Triaxis Ventures site, synced through Wix Git Integration; superseded by AXXESSTRIAXIS"
---

# triaxis-ventures

| | |
|---|---|
| Repository | [axxess-triaxis/triaxis-ventures](https://github.com/axxess-triaxis/triaxis-ventures) |
| Language | JavaScript |
| Default branch | `main` |
| License | None stated |
| Last pushed | 2026-12-08 |

Velo page code for a Wix site, synced through Wix's Git Integration & Wix CLI. Wix created this
repository on 2026-07-08 (one commit, `73c41ae`) and links it to the site whose ID is in
[`wix.config.json`](https://github.com/axxess-triaxis/triaxis-ventures/blob/main/wix.config.json).

## Status

- **Superseded for Wix setup.** [`docs/WIX_SETUP.md`](https://github.com/axxess-triaxis/AXXESSTRIAXIS/blob/main/docs/WIX_SETUP.md)
  in AXXESSTRIAXIS says the Wix project should point to the AXXESSTRIAXIS repository, not this
  "older `triaxis-ventures` repository".
- **No custom code.** All 16 files in `src/pages/` are Wix's generated `$w.onReady` stub with no
  logic. `src/backend/` and `src/public/` hold only Wix's README files and the default
  `permissions.json` (every web method open to owner, member and anonymous).
- No tests, no CI. Whether the linked Wix site is still live is not recorded in this repo.

## Quickstart

Needs Node.js, npm and the Wix CLI, signed in to the Wix account that owns the site.

```bash
npm install -g @wix/cli
npm install        # postinstall runs `wix sync-types`
npm run dev        # `wix dev`: opens the Wix Local Editor
npm run lint       # ESLint with plugin:@wix/cli/recommended
```

Wix's guide: [Setting up Git Integration & Wix CLI](https://support.wix.com/en/article/velo-setting-up-git-integration-wix-cli-beta).

## Deployment

Wix's original README for this repo says the site tracks the default branch: code pushed to `main`
appears on the site. Previews and publishing go through the Wix CLI
([working with the Wix CLI](https://support.wix.com/en/article/velo-working-with-the-wix-cli-beta)).
There is no other deploy pipeline.

## Configuration

No environment variables. `wix.config.json` holds the site ID and UI version.

## Project layout

```
src/pages/      One file per site page (name.id.js) plus masterPage.js; all generated stubs
src/backend/    Backend code (.jsw web modules, data.js, routers.js, ...); only README and permissions.json now
src/public/     Code shared by pages and backend; only README now
wix.config.json Site ID and UI version
wix.lock        Wix CLI lock file
.eslintrc.json  plugin:@wix/cli/recommended
```

The README files inside `src/` are Wix's own notes on each folder.

## Contributing

See [CONTRIBUTING.md](https://github.com/axxess-triaxis/triaxis-ventures/blob/main/CONTRIBUTING.md).

## License

No license file has been added to this repository.
