#!/usr/bin/env node
// Generates the GitBook documentation in documentation/: one page per public, non-fork,
// non-archived repository of the owner, built from that repository's README.
//
// Usage: node scripts/gitbook-docs.mjs [--owner axxess-triaxis] [--out documentation]
// Env:   GITHUB_TOKEN (optional) raises the API rate limit. Only public repositories are read,
//        so no private repository name ever reaches the output or the logs.
//
// GitBook Git Sync reads documentation/ (README.md is the landing page, SUMMARY.md the table of
// contents). Re-run the script to refresh it; every file it writes is overwritten.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const API = "https://api.github.com";

// Sections of the table of contents. A repository missing from this map lands in "Other projects".
export const GROUPS = [
  ["AXXESS TRIaxis and the AXXESS Suite", [
    "AXXESSTRIAXIS", "axxess-suite", "axxess-workflows", "STILL", "callismatic", "Omnidamus",
    "Linksmarty", "port4lleo", "RepoWatch", "repowatch-app",
  ]],
  ["Research and hackathon projects", [
    "asura", "Picketty", "GALL-e-LEO", "CopperNick-Vision", "geoint-x", "Roadslug", "pulsemesh",
  ]],
  ["Sites and profile", ["triaxis-ventures", "axxess-triaxis.github.io", "axxess-triaxis", "codespaces-react"]],
];

export function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function isRelative(url) {
  return url !== "" && !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(url);
}

// Turns a README-relative path into an absolute GitHub URL. Images go to raw content so they render
// in GitBook; everything else goes to the blob view.
export function absolutize(url, { owner, repo, branch, image }) {
  if (!isRelative(url)) return url;
  const path = url.replace(/^\.?\//, "").replace(/^\/+/, "");
  return image
    ? `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`
    : `https://github.com/${owner}/${repo}/blob/${branch}/${path}`;
}

// Removes HTML comments in one left-to-right scan: text is copied up to each "<!--" and resumes
// after its "-->"; an unclosed comment drops the rest of the text. Nothing removed can join with
// its neighbours into a new "<!--", because the output is only ever text between comments, and a
// final check drops any opener that two kept pieces form together.
export function stripHtmlComments(text) {
  const OPEN = "<!--";
  const CLOSE = "-->";
  let out = "";
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf(OPEN, i);
    if (start === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, start);
    const end = text.indexOf(CLOSE, start + OPEN.length);
    if (end === -1) break;
    i = end + CLOSE.length;
  }
  return out.includes(OPEN) ? out.split(OPEN).join("") : out;
}

// Rewrites a README so it reads on its own inside GitBook: absolute links and images, no HTML
// comments, and no leading H1 (the page supplies its own title).
export function rewriteReadme(md, ctx) {
  let out = stripHtmlComments(md.replace(/\r\n/g, "\n"));
  out = out.replace(/^\s*#\s+[^\n]*\n/, "");
  // Markdown images and links: ![alt](url "title") and [text](url "title")
  out = out.replace(/(!?)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?((?:\s+"[^"]*")?)\s*\)/g,
    (_, bang, text, url, title) =>
      `${bang}[${text}](${absolutize(url, { ...ctx, image: bang === "!" })}${title})`);
  // HTML attributes: src="..." and href="..."
  out = out.replace(/\b(src|href)=(["'])([^"']*)\2/g,
    (_, attr, q, url) => `${attr}=${q}${absolutize(url, { ...ctx, image: attr === "src" })}${q}`);
  // Reference-style definitions: [id]: url
  out = out.replace(/^(\s*\[[^\]]+\]:\s*)(\S+)/gm,
    (_, lead, url) => `${lead}${absolutize(url, { ...ctx, image: /\.(png|jpe?g|gif|svg|webp)$/i.test(url) })}`);
  return out.trim() + "\n";
}

export function groupRepos(repos) {
  const byName = new Map(repos.map((r) => [r.name, r]));
  const used = new Set();
  const sections = [];
  for (const [title, names] of GROUPS) {
    const items = names.filter((n) => byName.has(n)).map((n) => byName.get(n));
    items.forEach((r) => used.add(r.name));
    if (items.length) sections.push([title, items]);
  }
  const rest = repos.filter((r) => !used.has(r.name)).sort((a, b) => a.name.localeCompare(b.name));
  if (rest.length) sections.push(["Other projects", rest]);
  return sections;
}

function oneLine(text) {
  return (text || "").replace(/\s+/g, " ").trim();
}

export function renderPage(repo, readme, owner) {
  const url = `https://github.com/${owner}/${repo.name}`;
  const rows = [
    ["Repository", `[${owner}/${repo.name}](${url})`],
    ["Language", repo.language || "Not detected"],
    ["Default branch", `\`${repo.default_branch}\``],
    ["License", repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION" ? repo.license.spdx_id : "None stated"],
    ["Last pushed", (repo.pushed_at || "").slice(0, 10) || "Unknown"],
  ];
  if (repo.homepage) rows.splice(1, 0, ["Website", repo.homepage]);
  const description = oneLine(repo.description);
  const front = description ? `---\ndescription: ${JSON.stringify(description)}\n---\n\n` : "";
  const table = ["| | |", "|---|---|", ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join("\n");
  const body = readme
    ? rewriteReadme(readme, { owner, repo: repo.name, branch: repo.default_branch })
    : `This repository has no README yet. See the code at [${owner}/${repo.name}](${url}).\n`;
  return `${front}# ${repo.name}\n\n${table}\n\n${body}`;
}

export function renderIndex(sections, owner, date) {
  const lines = [
    "# Triaxis Ventures documentation",
    "",
    `One page for each public repository of [${owner}](https://github.com/${owner}), built from that repository's README. Generated on ${date} by \`scripts/gitbook-docs.mjs\` in the profile repository; edit the source README, not these pages.`,
    "",
  ];
  for (const [title, items] of sections) {
    lines.push(`## ${title}`, "");
    for (const r of items) {
      const d = oneLine(r.description);
      lines.push(`- [${r.name}](repos/${slug(r.name)}.md)${d ? `: ${d}` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function renderSummary(sections) {
  const lines = ["# Table of contents", "", "* [Triaxis Ventures documentation](README.md)", ""];
  for (const [title, items] of sections) {
    lines.push(`## ${title}`, "");
    for (const r of items) lines.push(`* [${r.name}](repos/${slug(r.name)}.md)`);
    lines.push("");
  }
  return lines.join("\n");
}

async function gh(path, accept = "application/vnd.github+json") {
  const headers = { Accept: accept, "User-Agent": "gitbook-docs-script", "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`${API}${path}`, { headers });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path}`);
  return accept.includes("raw") ? res.text() : res.json();
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const owner = opt("--owner", "axxess-triaxis");
  const out = opt("--out", "documentation");

  const all = [];
  for (let page = 1; ; page++) {
    const batch = await gh(`/users/${owner}/repos?type=owner&per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  const repos = all.filter((r) => !r.private && !r.fork && !r.archived);
  const sections = groupRepos(repos);

  await rm(join(out, "repos"), { recursive: true, force: true });
  await mkdir(join(out, "repos"), { recursive: true });
  for (const [, items] of sections) {
    for (const r of items) {
      const readme = await gh(`/repos/${owner}/${r.name}/readme`, "application/vnd.github.raw+json");
      await writeFile(join(out, "repos", `${slug(r.name)}.md`), renderPage(r, readme, owner));
      console.log(`${readme ? "page" : "stub"} ${r.name}`);
    }
  }
  const date = new Date().toISOString().slice(0, 10);
  await writeFile(join(out, "README.md"), renderIndex(sections, owner, date));
  await writeFile(join(out, "SUMMARY.md"), renderSummary(sections));
  await writeFile(join(out, ".gitbook.yaml"), "root: ./\n\nstructure:\n  readme: README.md\n  summary: SUMMARY.md\n");
  console.log(`${repos.length} repositories written to ${out}/`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
