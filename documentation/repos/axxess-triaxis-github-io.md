---
description: "Personal portfolio of Sudipta Koushik Sarmah, AI fullstack developer: featured projects, hackathon builds and every public repo, refreshed daily from the GitHub API"
---

# axxess-triaxis.github.io

| | |
|---|---|
| Repository | [axxess-triaxis/axxess-triaxis.github.io](https://github.com/axxess-triaxis/axxess-triaxis.github.io) |
| Website | https://axxess-triaxis.github.io |
| Language | HTML |
| Default branch | `main` |
| License | None stated |
| Last pushed | 2026-12-14 |

Portfolio site, served by GitHub Pages at https://axxess-triaxis.github.io.

- `index.html`: the whole site (no build step).
- `portfolio.config.json`: name, intro, links, stack, and which repos are featured, hackathon entries or hidden. Edit this to change the page.
- `data.json`: repo data from the GitHub API, regenerated daily by `.github/workflows/refresh.yml`.
- `scripts/build_data.py`: the generator. Run locally with `python scripts/build_data.py`.
