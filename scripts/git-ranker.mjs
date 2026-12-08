// Refreshes the Git Ranker row of the profile README from Git Ranker's public API. No dependencies; Node 20+.
//
//   node scripts/git-ranker.mjs --user axxess-triaxis [--readme README.md]
//
// GET https://www.git-ranker.com/api/v1/users/<login> is public. Its response also carries the account's
// email address, so only the fields in RANK_FIELDS are ever read; nothing else is logged or written.
// Only the one table row that starts with "| Git Ranker |" is changed, and nothing is written when only
// the date would differ. The badge at the top of the README is served live by Git Ranker and needs no update.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const API = "https://www.git-ranker.com/api/v1/users/";
export const RANK_FIELDS = ["tier", "totalScore", "ranking", "percentile", "updatedAt"];
const ROW = /^\| Git Ranker \|.*\|$/m;

/** Keep only the ranking fields; the API response also holds personal data. */
export function pickRank(body) {
  if (body?.result !== "SUCCESS" || !body.data) throw new Error(`Git Ranker API: ${body?.error?.type ?? "unexpected response"}`);
  const rank = Object.fromEntries(RANK_FIELDS.map((key) => [key, body.data[key]]));
  if (typeof rank.tier !== "string" || !Number.isFinite(rank.totalScore) || !Number.isFinite(rank.ranking) || !Number.isFinite(rank.percentile)) {
    throw new Error("Git Ranker API: ranking fields missing");
  }
  return rank;
}

export function rankRow(user, rank, date) {
  const tier = rank.tier.charAt(0) + rank.tier.slice(1).toLowerCase();
  const score = rank.totalScore.toLocaleString("en-US");
  const top = rank.percentile.toFixed(2);
  return `| Git Ranker | ${tier} tier, score ${score}, top ${top}% (rank #${rank.ranking}) | ` +
    `[Git Ranker](https://www.git-ranker.com/users/${user}) API, read ${date} (live badge at the top) |`;
}

/** The README with the Git Ranker row replaced; unchanged when only the read date would differ. */
export function applyRow(readme, row) {
  const matches = readme.match(new RegExp(ROW.source, "gm")) ?? [];
  if (matches.length !== 1) throw new Error(`expected one Git Ranker row, found ${matches.length}`);
  const undated = (text) => text.replace(/read \d{4}-\d{2}-\d{2}/, "read");
  return undated(matches[0]) === undated(row) ? readme : readme.replace(ROW, row);
}

async function main(argv) {
  const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
  const user = arg("user");
  const path = arg("readme", "README.md");
  if (!user || !/^[A-Za-z0-9-]{1,39}$/.test(user)) throw new Error("--user <GitHub login> is required");
  const response = await fetch(API + user, { headers: { Accept: "application/json", "User-Agent": "profile-readme" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Git Ranker API: HTTP ${response.status}`);
  const rank = pickRank(await response.json());
  const before = readFileSync(path, "utf8");
  const after = applyRow(before, rankRow(user, rank, new Date().toISOString().slice(0, 10)));
  const changed = after !== before;
  if (changed) writeFileSync(path, after);
  console.log(changed ? `Git Ranker row updated: ${rank.tier}, ${rank.totalScore}, #${rank.ranking}` : "Git Ranker row unchanged");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exit(1); });
}
