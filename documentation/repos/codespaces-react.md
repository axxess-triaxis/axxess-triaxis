---
description: "React and Vite starter for GitHub Codespaces, from GitHub's template; no product code yet"
---

# codespaces-react

| | |
|---|---|
| Repository | [axxess-triaxis/codespaces-react](https://github.com/axxess-triaxis/codespaces-react) |
| Language | JavaScript |
| Default branch | `main` |
| License | MIT |
| Last pushed | 2026-12-08 |

A React starter app for GitHub Codespaces. This repository is GitHub's
[Codespaces React template](https://github.com/github/codespaces-react) as created on 2026-07-07
(one commit, `55cc277`). No product code has been added to it yet.

## Status

- Template only: `src/App.jsx` is the template's demo page.
- No CI workflow, no deployment.
- `src/dev` is a JSON file with Expo EAS build profiles (`development`, `preview`, `production`).
  Nothing in this repo reads it.

## Quickstart

Needs Node.js `^20.19.0 || >=22.12.0` (the `engines` field of `vite` 8.0.12 in `package-lock.json`)
and npm. Tested with Node 24.18.0. In a Codespace, `.devcontainer/devcontainer.json` runs `npm install` and then
`npm start`, and forwards port 3000.

```bash
npm ci
npm start        # Vite dev server on http://localhost:3000
```

`npm start` sets `BROWSER=none WDS_SOCKET_PORT=0` with POSIX shell syntax, so it works in a Codespace,
Linux or macOS. On Windows npm runs scripts with `cmd.exe` by default, even from Git Bash or
PowerShell, so run `npx vite --port 3000` instead.

## Scripts

From `package.json`:

| Command | What it does |
|---|---|
| `npm start` | Vite dev server on port 3000 |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the `dist/` build locally |
| `npm test` | Vitest in watch mode (`npx vitest run` for a single run) |

## Tests

One test, `src/App.test.jsx`, renders `App` and looks for the "Learn React" link. Vitest runs it in
jsdom (`vite.config.js`).

Checked on 2026-12-02 (Windows, Node 24.18.0):

- `npm ci`: 213 packages added
- `npx vitest run`: 1 test file, 1 test passed
- `npx vite build`: built

## Configuration

The app reads no environment variables.

## Project layout

```
.devcontainer/   Codespaces container: image, npm install, npm start, port 3000
.vscode/         launch.json: "Run application" runs npm start
public/          Static files served as-is
src/             App.jsx, index.jsx, styles, App.test.jsx, setupTests.js
index.html       Vite entry page
vite.config.js   React plugin; Vitest uses jsdom
```

## Contributing

See [CONTRIBUTING.md](https://github.com/axxess-triaxis/codespaces-react/blob/main/CONTRIBUTING.md).

## License

MIT, copyright GitHub, from the template. See [LICENSE](https://github.com/axxess-triaxis/codespaces-react/blob/main/LICENSE).
