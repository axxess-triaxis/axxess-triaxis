// Collects the AI-builder stats into profile/ai-stats.json. No dependencies; Node 20+ and git.
//
//   node scripts/ai-stats/collect.mjs --owner axxess-triaxis [--out profile/ai-stats.json] [--only repoA,repoB] [--work DIR]
//
// Env: GITHUB_TOKEN (classic PAT with repo + read:user so private work counts; falls back to public data),
//      WAKATIME_API_KEY, LANGSMITH_API_KEY [LANGSMITH_ENDPOINT], POSTHOG_PERSONAL_API_KEY + POSTHOG_PROJECT_ID [POSTHOG_HOST].
// A missing key gives "not_tracked"; a failing source gives "unavailable". Nothing is ever estimated.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  PROVIDERS,
  agentsIn,
  isFeatureTitle,
  maxPerPeriod,
  monthsBetween,
  portfolioHackathons,
  isCopyScan,
  keyProvider,
  MIN_SHARED_PATHS,
  rememberScan,
  scanRepo,
  streaks,
} from "./detectors.mjs";

const ok = (value, source, extra = {}) => ({ status: "ok", value, source, ...extra });
const notTracked = (reason) => ({ status: "not_tracked", value: null, reason });
const unavailable = (error, source) => ({ status: "unavailable", value: null, source, error: redact(error?.message ?? error).slice(0, 200) });
// The Actions log of a public repository is public. Every log line goes through maskText, so no private repository
// name can reach it by any path (clone lines, API paths in retries, error messages).
let privatePattern = null;
export function setPrivateNames(names) {
  const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  privatePattern = names.length ? new RegExp(`(?<![A-Za-z0-9_.])(${names.map(escape).join("|")})(?![A-Za-z0-9_])`, "gi") : null;
}
export const maskText = (text) => (privatePattern ? String(text).replace(privatePattern, "(private repository)") : String(text));
// Control characters are replaced so a remote value cannot forge log lines.
const log = (...args) => console.log("[ai-stats]", ...args.map((arg) => maskText(redact(arg)).replace(/[\u0000-\u001f\u007f]/g, " ")));
const byText = (a, b) => a.localeCompare(b);
const trimSlashes = (url) => {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
};

// ---- GitHub ----
const token = () => process.env.GITHUB_TOKEN || "";

// A secondary rate limit can come as a 403 with neither retry-after nor x-ratelimit-remaining: 0, only a message in
// the body (likely what failed /search/issues in run 47883522482). GitHub's advice then is to wait at least a minute.
export const retryTiming = { secondaryWaitMs: 60_000 };

export async function gh(path, { allow = [], raw = false } = {}) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "ai-stats", "x-github-api-version": "2022-11-28" };
  if (token()) headers.authorization = `Bearer ${token()}`;
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(path.startsWith("http") ? path : `https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(60_000) });
    // Rate limits come first: a rate-limited 403 is a wait, never "not readable".
    const statusMayLimit = response.status === 403 || response.status === 429;
    const headerLimited = statusMayLimit &&
      Boolean(response.headers.get("retry-after") || response.headers.get("x-ratelimit-remaining") === "0");
    // Without those headers: a 429 is always a rate limit; a 403 is one only when its body says so.
    const bodyLimited = statusMayLimit && !headerLimited &&
      (response.status === 429 || /rate limit/i.test(await response.clone().text().catch(() => "")));
    const limited = headerLimited || bodyLimited;
    if (!limited && allow.includes(response.status)) return null;
    // Secondary rate limits and transient 5xx: wait and try again, at most three times.
    if ((limited || response.status >= 500) && attempt < 4) {
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000 - Date.now();
      const wait = Number(response.headers.get("retry-after")) * 1000 ||
        (bodyLimited ? retryTiming.secondaryWaitMs : reset > 0 ? reset + 1000 : 5000);
      log(`GitHub ${response.status} for ${path.split("?")[0]}, waiting ${Math.round(Math.min(wait, 65_000) / 1000)}s`);
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 65_000)));
      continue;
    }
    if (!response.ok) throw new Error(`GitHub ${response.status} for ${path.split("?")[0]}`);
    return raw ? response : response.json();
  }
}

async function ghPages(path, { max = 10, key } = {}) {
  const items = [];
  for (let page = 1; page <= max; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const data = await gh(`${path}${sep}per_page=100&page=${page}`);
    const list = key ? data[key] : data;
    items.push(...list);
    if (list.length < 100) return items;
  }
  throw new Error(`page cap reached (${max} pages) for ${path.split("?")[0]}`);
}

/** The URL of rel="next" in a Link header, or null. */
export function nextLink(header) {
  for (const part of String(header ?? "").split(",")) {
    const [target, ...params] = part.split(";").map((piece) => piece.trim());
    if (params.includes('rel="next"') && target.startsWith("<") && target.endsWith(">")) return target.slice(1, -1);
  }
  return null;
}

/**
 * Every item of an endpoint, following Link rel="next" (works for page-number and cursor paging alike, e.g.
 * releases and Dependabot alerts). 403/404 on the first page (feature off, or not readable with this token) gives
 * null. A 403/404 after pages were read, reaching maxPages with more left, or any other error is thrown, so a
 * partial list never passes for a complete one. key: the property holding the list (workflow_runs).
 */
export async function linkPages(path, maxPages = 20, key) {
  const items = [];
  let url = path;
  for (let page = 0; url; page += 1) {
    if (page === maxPages) throw new Error(`page cap reached (${maxPages} pages) for ${path.split("?")[0]}`);
    const response = await gh(url, { allow: page === 0 ? [403, 404] : [], raw: true });
    if (response === null) return null;
    const body = await response.json();
    items.push(...(key ? body[key] : body));
    url = nextLink(response.headers.get("link"));
  }
  return items;
}

/** CI pass rate. Failed run calls make it partial, or unavailable when nothing could be counted; never "no runs". */
export function ciMetric(runs, partialRepos) {
  const source = "GitHub Actions completed runs, last 30 days (success vs failure, cancelled and skipped left out)";
  if (!(runs.success + runs.failure))
    return partialRepos.length ? unavailable(`run calls failed for ${partialRepos.length} repositories`, source) : notTracked("no completed runs in 30 days");
  return ok(Math.round((runs.success / (runs.success + runs.failure)) * 1000) / 10, source, { unit: "%", runs, partial: partialRepos });
}

/** How a repository appears in logs: the Actions log of a public repository is public, so private names never do. */
export const repoLabel = (repo) => (repo.private ? "(private repository)" : repo.full_name);

async function graphql(query, variables) {
  if (!token()) throw new Error("GraphQL needs GITHUB_TOKEN");
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token()}`, "content-type": "application/json", "user-agent": "ai-stats" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await response.json();
  if (!response.ok || json.errors) throw new Error(`GraphQL ${response.status}: ${JSON.stringify(json.errors ?? json).slice(0, 160)}`);
  return json.data;
}

/**
 * App IDs to check against the stores: only those the owner's own native projects declare (Gradle applicationId,
 * Capacitor appId, iOS bundle IDs). Store links found in docs or code can name anyone's app, so they never count.
 */
export function storeIdsToCheck(scans) {
  const unique = (key) => [...new Set(scans.flatMap(({ scan }) => scan.apps[key]))];
  return { android: unique("androidIds"), iosBundles: unique("iosBundleIds") };
}

/**
 * Log line for repositories left out as copies: a count only. Naming even a public repository would reveal that
 * private repository contents influenced the result.
 */
export const copySummary = (copies) => (copies.length ? `left out as copies of other repositories: ${copies.length}` : null);

/**
 * Security coverage and open alerts over one population: every scanned repository, copies included, since CodeQL,
 * Dependabot settings and alerts belong to each repository, not to its code.
 */
export function securityScope(scans) {
  const alertCounts = scans.map(({ facts }) => facts?.openAlerts).filter((value) => value !== null && value !== undefined);
  return {
    codeql: scans.filter(({ scan }) => scan.codeql).length,
    dependabot: scans.filter(({ scan }) => scan.dependabot).length,
    repos: scans.length,
    openDependabotAlerts: alertCounts.length ? sum(alertCounts) : null,
    alertReposReadable: alertCounts.length,
  };
}

/** Every owned repository with its scan when it has one, so a failed clone keeps its GitHub size. */
export function sizeEntries(own, scanned) {
  const scanOf = new Map(scanned.map(({ repo, scan }) => [repo.full_name, scan]));
  return own.map((repo) => ({ repo, scan: scanOf.get(repo.full_name) ?? null }));
}

/** Oldest repository first, so an original is always counted before a later backup or copy of it. */
export const scanOrder = (repos) => [...repos].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));

/**
 * GitHub's reported size (KB per repository) in MB, leaving out repositories whose code is mostly files already
 * counted in another repository (backups, mirrors), since GitHub's figure cannot be de-duplicated file by file.
 */
export function githubSizeMb(entries) {
  // Path overlap alone (same layout, different content: a template) is not enough here: a repository's whole
  // GitHub size is dropped only when it also holds at least MIN_SHARED_PATHS byte-identical files.
  const isCopy = ({ scan }) => isCopyScan(scan) && (scan?.duplicateFiles ?? 0) >= MIN_SHARED_PATHS;
  const kept = entries.filter((entry) => !isCopy(entry));
  return { mb: Math.round(sum(kept.map(({ repo }) => repo.size)) / 102.4) / 10, copiesLeftOut: entries.length - kept.length };
}

/**
 * Walkthrough docs across all scanned repositories, decided without copy classification (which private scans can
 * influence), so a public repository's entries depend only on its own files. Public docs are listed by path; a
 * private doc is only counted (its path could name a client or project), and only when no public repository has a
 * doc at the same path.
 */
/** `git log --diff-filter=A --name-only --format=@%cI` output -> path -> date the path was first added. */
export function parseAddedLog(out) {
  const added = new Map();
  let date = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("@")) date = line.slice(1);
    // The log runs newest first, so the last date written for a path is its earliest.
    else if (line && date) added.set(line, date);
  }
  return added;
}

/** Dates of the files behind each API and credential, from the repository's default-branch history. */
function historyDates(dir, scan) {
  const added = parseAddedLog(git(["-c", "core.quotePath=false", "log", "--diff-filter=A", "--name-only", "--format=@%cI"], dir));
  const wanted = new Set([
    ...Object.values(scan.apiFiles ?? {}).flatMap(({ source, live }) => [...source, ...live]),
    ...Object.values(scan.keys ?? {}).flat(),
  ]);
  return Object.fromEntries([...wanted].filter((file) => added.has(file)).map((file) => [file, added.get(file)]));
}

/** GitHub Actions secrets on one repository and its environments: counts only, names and values never read. */
async function actionsSecretCount(repo) {
  const own = await gh(`/repos/${repo.full_name}/actions/secrets?per_page=1`, { allow: [403, 404] });
  if (!own) return null;
  const environments = await gh(`/repos/${repo.full_name}/environments?per_page=100`, { allow: [403, 404] });
  let environment = 0;
  for (const { name } of environments?.environments ?? []) {
    const secrets = await gh(`/repos/${repo.full_name}/environments/${encodeURIComponent(name)}/secrets?per_page=1`, { allow: [403, 404] });
    environment += secrets?.total_count ?? 0;
  }
  return { repository: own.total_count, environment };
}

const earliest = (a, b) => (!a ? b : !b ? a : a < b ? a : b);

/**
 * Integration inventory with history. Per API: tier, repositories using it (copies of other repositories left
 * out; private ones counted, never named), the date the oldest file using it now was added, the same for its live
 * tests, and the credential names its code reads. Per credential: provider, repositories, first added. Credentials
 * that belong to no listed provider (app secrets, other services) are counted, not named.
 */
export function integrationInventory(scans) {
  const names = Object.fromEntries(PROVIDERS.map((provider) => [provider.id, provider.name]));
  const providers = {};
  const keys = {};
  // Repositories that use an API in code (or live-test it); an API only declared as an SDK falls back to the
  // repositories declaring it.
  const entry = (id) => (providers[id] ??= { name: names[id], embedded: false, integrated: false, liveTested: false, using: [], declaring: [], integratedSince: null, liveTestedSince: null, keys: [] });
  for (const { repo, scan } of scans) {
    if (!scan) continue;
    const copy = isCopyScan(scan);
    const added = scan.added ?? {};
    const firstOf = (files) => files.map((file) => added[file]).filter(Boolean).sort()[0] ?? null;
    for (const [id, usage] of Object.entries(scan.apis ?? {})) {
      const item = entry(id);
      for (const tier of ["embedded", "integrated", "liveTested"]) item[tier] ||= usage[tier];
      const files = scan.apiFiles?.[id];
      if (!copy) (files ? item.using : item.declaring).push(repo);
      if (files) {
        item.integratedSince = earliest(item.integratedSince, firstOf([...files.source, ...files.live]));
        item.liveTestedSince = earliest(item.liveTestedSince, firstOf(files.live));
      }
    }
    for (const [key, files] of Object.entries(scan.keys ?? {})) {
      const item = (keys[key] ??= { key, provider: null, repos: 0, since: null });
      if (!copy) item.repos += 1;
      item.since = earliest(item.since, firstOf(files));
    }
  }
  const named = [];
  let other = 0;
  for (const item of Object.values(keys)) {
    const id = keyProvider(item.key);
    if (!id) {
      other += 1;
      continue;
    }
    item.provider = names[id];
    named.push(item);
    if (providers[id]) providers[id].keys.push(item.key);
  }
  const tierOf = (item) => (item.liveTested ? "live-tested" : item.integrated ? "integrated" : "embedded");
  const list = Object.values(providers)
    .map((item) => {
      const repos = item.using.length ? item.using : item.declaring;
      const publicRepos = repos.filter((repo) => !repo.private).map((repo) => repo.name).sort(byText);
      return { name: item.name, tier: tierOf(item), repos: repos.length, publicRepos, integratedSince: item.integratedSince, liveTestedSince: item.liveTestedSince, keys: item.keys.sort(byText) };
    })
    .sort((a, b) => (a.integratedSince ?? "9").localeCompare(b.integratedSince ?? "9") || byText(a.name, b.name));
  const byMonth = {};
  for (const item of list) if (item.integratedSince) byMonth[item.integratedSince.slice(0, 7)] = (byMonth[item.integratedSince.slice(0, 7)] ?? 0) + 1;
  return { providers: list, keys: named.sort((a, b) => byText(a.provider, b.provider) || byText(a.key, b.key)), otherCredentials: other, byMonth };
}

export function walkthroughEntries(scans) {
  const publicScans = scans.filter(({ repo }) => !repo.private);
  const publicPaths = new Set(publicScans.flatMap(({ scan }) => scan?.walkthroughs ?? []));
  const files = publicScans.flatMap(({ repo, scan }) => (scan?.walkthroughs ?? []).map((file) => `${repo.name}/${file}`));
  const privateCount = sum(
    scans.filter(({ repo }) => repo.private).map(({ scan }) => (scan?.walkthroughs ?? []).filter((file) => !publicPaths.has(file)).length),
  );
  return { count: files.length + privateCount, files, privateCount };
}

/**
 * Drops a token GitHub rejects (expired or revoked), so the run goes on with public data instead of failing.
 * Returns "valid", "rejected" or "none".
 */
export async function checkToken() {
  if (!token()) return "none";
  const response = await fetch("https://api.github.com/user", {
    headers: { authorization: `Bearer ${token()}`, "user-agent": "ai-stats" },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 401) return "valid";
  process.env.GITHUB_TOKEN = "";
  log("GitHub rejected the token (401): continuing with public data only");
  return "rejected";
}

async function listRepos(owner) {
  let viewer = null;
  if (token()) viewer = (await gh("/user", { allow: [401, 403] }))?.login ?? null;
  // Own token: private repositories too. Otherwise public only.
  const repos =
    viewer && viewer.toLowerCase() === owner.toLowerCase()
      ? await ghPages("/user/repos?affiliation=owner&sort=pushed", { max: 50 })
      : await ghPages(`/users/${owner}/repos?type=owner&sort=pushed`, { max: 50 });
  return { viewer, repos: repos.filter((repo) => !repo.disabled) };
}

// git is run by absolute path from a system-owned location, so nothing on PATH can stand in for it.
const GIT_BINARY = process.platform === "win32" ? "C:\\Program Files\\Git\\cmd\\git.exe" : "/usr/bin/git";

const basicAuth = () => Buffer.from(`x-access-token:${token()}`).toString("base64");

/** Removes the token, its base64 form, any basic auth header and anything shaped like a GitHub token. */
export function redact(text) {
  let out = String(text ?? "");
  if (token()) out = out.split(token()).join("[redacted]").split(basicAuth()).join("[redacted]");
  return out
    .replace(/(authorization:\s*(basic|bearer|token)\s+)\S+/gi, "$1[redacted]")
    .replace(/\b(gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[redacted]");
}

/**
 * Runs git. The auth header goes in through GIT_CONFIG_* environment variables, never the arguments, so it
 * cannot appear in a process listing or in Node's "Command failed: ..." message; errors are rebuilt from
 * redacted stderr only.
 */
export function git(args, cwd) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (token()) {
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basicAuth()}`;
  }
  try {
    return execFileSync(GIT_BINARY, args, { cwd, env, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const stderr = redact(error.stderr).trim().split(/\r?\n/).filter((line) => /^(fatal|error):/.test(line)).slice(-1)[0] ?? `exit ${error.status}`;
    // Secret-looking file names (seen in a real repository) are not repeated either.
    throw new Error(`git ${args[0]} failed: ${stderr.length > 160 ? `${stderr.slice(0, 120)}…` : stderr}`);
  }
}

/** Default-branch commits: sha, ISO date, author, and the agents named in the message. */
function commitLog(dir) {
  const out = git(["log", "--no-merges", "--format=%H%x1f%aI%x1f%an <%ae>%x1f%B%x1e"], dir);
  return out
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, at, author, body = ""] = entry.split("\x1f");
      return { sha, at, agents: agentsIn(body, author) };
    });
}

async function repoApiFacts(repo, since30) {
  const name = repo.full_name;
  // Each call fails on its own: a failure is recorded in facts.failed (so the metric reads "partial") instead of
  // looking like a real zero, and the other calls still count.
  const facts = { releases: 0, webUrls: [], runs: { success: 0, failure: 0 }, openAlerts: null, failed: [] };
  const attempt = async (call, fn) => {
    try {
      await fn();
    } catch (error) {
      facts.failed.push(call);
      log(`${call} for ${repoLabel(repo)}: ${redact(error.message)}`);
    }
  };
  if (repo.homepage && /^https?:\/\//.test(repo.homepage)) facts.webUrls.push(repo.homepage);
  if (repo.has_pages) facts.webUrls.push(`https://${repo.owner.login.toLowerCase()}.github.io/${repo.name}/`);
  await attempt("releases", async () => {
    const releases = await linkPages(`/repos/${name}/releases?per_page=100`);
    if (releases === null) throw new Error("releases not readable (403/404)");
    facts.releases = releases.filter((release) => !release.draft).length;
  });
  await attempt("deployments", async () => {
    const deployments = (await gh(`/repos/${name}/deployments?per_page=50`, { allow: [404, 409] })) ?? [];
    const seen = new Set();
    for (const deployment of deployments) {
      if (!/prod/i.test(deployment.environment) || seen.has(deployment.environment)) continue;
      seen.add(deployment.environment);
      const statuses = (await gh(`/repos/${name}/deployments/${deployment.id}/statuses?per_page=1`, { allow: [404] })) ?? [];
      const latest = statuses[0];
      if (latest?.state === "success" && latest.environment_url) facts.webUrls.push(latest.environment_url);
    }
  });
  await attempt("runs", async () => {
    // 404 here means Actions is off for the repository: no runs, not a failure.
    const runs = (await linkPages(`/repos/${name}/actions/runs?status=completed&created=%3E%3D${since30}&per_page=100`, 20, "workflow_runs")) ?? [];
    for (const run of runs) {
      if (run.conclusion === "success") facts.runs.success += 1;
      else if (["failure", "timed_out", "startup_failure"].includes(run.conclusion)) facts.runs.failure += 1;
    }
  });
  await attempt("alerts", async () => {
    const alerts = await linkPages(`/repos/${name}/dependabot/alerts?state=open&per_page=100`);
    facts.openAlerts = alerts === null ? null : alerts.length; // null: alerts off or not readable with this token
  });
  return facts;
}

/** A site counts as live only when it answers 2xx or 3xx now. */
async function liveCheck(url) {
  try {
    const response = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(20_000) });
    return { url, status: response.status, live: response.status >= 200 && response.status < 400 };
  } catch (error) {
    return { url, status: null, live: false, error: error.name };
  }
}

async function contributions(owner, createdAt, now) {
  const query = `query($login: String!, $from: DateTime!, $to: DateTime!) { user(login: $login) { contributionsCollection(from: $from, to: $to) {
    totalCommitContributions totalPullRequestContributions totalPullRequestReviewContributions totalIssueContributions
    totalRepositoryContributions restrictedContributionsCount
    contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } } } } }`;
  const totals = { commits: 0, pullRequests: 0, reviews: 0, issues: 0, repositories: 0, private: 0, calendar: 0 };
  const days = [];
  for (let start = new Date(createdAt); start < now; ) {
    const end = new Date(Math.min(now.getTime(), Date.UTC(start.getUTCFullYear() + 1, start.getUTCMonth(), start.getUTCDate())));
    const data = await graphql(query, { login: owner, from: start.toISOString(), to: end.toISOString() });
    const c = data.user.contributionsCollection;
    totals.commits += c.totalCommitContributions;
    totals.pullRequests += c.totalPullRequestContributions;
    totals.reviews += c.totalPullRequestReviewContributions;
    totals.issues += c.totalIssueContributions;
    totals.repositories += c.totalRepositoryContributions;
    totals.private += c.restrictedContributionsCount;
    totals.calendar += c.contributionCalendar.totalContributions;
    for (const week of c.contributionCalendar.weeks)
      for (const day of week.contributionDays) days.push({ date: day.date, count: day.contributionCount });
    start = end;
  }
  const unique = [...new Map(days.map((day) => [day.date, day])).values()].sort((a, b) => a.date.localeCompare(b.date));
  return { totals, streak: streaks(unique, now.toISOString().slice(0, 10)), activeDays: unique.filter((day) => day.count > 0).length };
}

async function mergedPullRequests(owner, createdAt) {
  // The Search API returns at most 1000 results per query, so the query is split by quarter of creation.
  const items = [];
  const start = new Date(createdAt);
  for (let y = start.getUTCFullYear(); y <= new Date().getUTCFullYear(); y += 1)
    for (const [from, to] of [["01-01", "03-31"], ["04-01", "06-30"], ["07-01", "09-30"], ["10-01", "12-31"]]) {
      if (new Date(`${y}-${to}T23:59:59Z`) < start || new Date(`${y}-${from}T00:00:00Z`) > new Date()) continue;
      const q = encodeURIComponent(`is:pr is:merged author:${owner} created:${y}-${from}..${y}-${to}`);
      items.push(...(await ghPages(`/search/issues?q=${q}&sort=created&order=desc`, { max: 10, key: "items" })));
    }
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

// ---- Outside GitHub ----

async function wakatime() {
  const key = process.env.WAKATIME_API_KEY;
  if (!key) return notTracked("WAKATIME_API_KEY not set");
  const source = "WakaTime API /users/current";
  try {
    const headers = { authorization: `Basic ${Buffer.from(key).toString("base64")}` };
    const get = async (path) => {
      const response = await fetch(`https://wakatime.com/api/v1/users/current/${path}`, { headers, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`WakaTime ${response.status} for ${path}`);
      return (await response.json()).data;
    };
    const all = await get("all_time_since_today");
    const last30 = await get("stats/last_30_days");
    return ok(Math.round(all.total_seconds / 360) / 10, source, {
      unit: "hours",
      since: all.range?.start ?? null,
      last30Hours: Math.round((last30.total_seconds ?? 0) / 360) / 10,
      topLanguages: (last30.languages ?? []).slice(0, 5).map((language) => language.name),
    });
  } catch (error) {
    return unavailable(error, source);
  }
}

async function langsmithCalls(since) {
  const key = process.env.LANGSMITH_API_KEY;
  if (!key) return notTracked("LANGSMITH_API_KEY not set");
  const base = (process.env.LANGSMITH_ENDPOINT || "https://api.smith.langchain.com").replace(/\/$/, "");
  const source = `LangSmith ${base} /api/v1/runs/stats (run_type llm, last 30 days)`;
  try {
    const headers = { "x-api-key": key, "content-type": "application/json" };
    const sessions = await (await fetch(`${base}/api/v1/sessions?limit=100`, { headers, signal: AbortSignal.timeout(30_000) })).json();
    if (!Array.isArray(sessions)) throw new Error(`sessions: ${JSON.stringify(sessions).slice(0, 120)}`);
    if (!sessions.length) return ok(0, source, { projects: 0 });
    const response = await fetch(`${base}/api/v1/runs/stats`, {
      method: "POST",
      headers,
      body: JSON.stringify({ session: sessions.map((session) => session.id), run_type: "llm", start_time: since }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`runs/stats ${response.status}`);
    const stats = await response.json();
    if (typeof stats.run_count !== "number") throw new Error("runs/stats had no run_count");
    return ok(stats.run_count, source, { projects: sessions.length, totalTokens: stats.total_tokens ?? null });
  } catch (error) {
    return unavailable(error, source);
  }
}

async function posthogEvents() {
  const key = process.env.POSTHOG_PERSONAL_API_KEY;
  const project = process.env.POSTHOG_PROJECT_ID;
  if (!key || !project) return notTracked("POSTHOG_PERSONAL_API_KEY or POSTHOG_PROJECT_ID not set");
  const host = (process.env.POSTHOG_HOST || "https://us.posthog.com").replace(/\/$/, "");
  const source = `PostHog ${host} HogQL count() of events, last 30 days`;
  try {
    const response = await fetch(`${host}/api/projects/${encodeURIComponent(project)}/query/`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query: "SELECT count() FROM events WHERE timestamp > now() - INTERVAL 30 DAY" } }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`PostHog ${response.status}`);
    const json = await response.json();
    const value = json.results?.[0]?.[0];
    if (typeof value !== "number") throw new Error("PostHog result had no count");
    return ok(value, source);
  } catch (error) {
    return unavailable(error, source);
  }
}

function localAgents(path, now) {
  if (!existsSync(path)) return notTracked(`${path} not present: run scripts/ai-stats/local-agents.mjs on the machine where the agents run`);
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    const age = (now - new Date(data.generatedAt)) / 86_400_000;
    if (!(age <= 14)) return notTracked(`${path} is ${Math.floor(age)} days old (limit 14)`);
    return ok(data.max, `${path} (local transcripts, counts only)`, { asOf: data.generatedAt, tools: data.tools, sessions: data.sessions });
  } catch (error) {
    return unavailable(error, path);
  }
}

// ---- Main ----

const sum = (values) => values.reduce((a, b) => a + b, 0);

function parse(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`);
    options[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  return options;
}

export async function collect(options) {
  const owner = options.owner;
  if (!owner) throw new Error("--owner is required");
  const now = new Date();
  const since30 = new Date(now - 30 * 86_400_000).toISOString().slice(0, 10);
  const tokenStatus = await checkToken();
  const user = await gh(`/users/${owner}`);
  const { viewer, repos } = await listRepos(owner);
  setPrivateNames(repos.filter((repo) => repo.private).map((repo) => repo.name));
  const only = options.only ? new Set(options.only.split(",").map((name) => name.toLowerCase())) : null;
  const own = repos.filter((repo) => !repo.fork && !repo.archived && (!only || only.has(repo.name.toLowerCase())));
  const forks = repos.filter((repo) => repo.fork);
  log(`${repos.length} repositories (${own.length} scanned, ${forks.length} forks), token user ${viewer ?? "none"}`);

  const work = options.work ?? mkdtempSync(join(tmpdir(), "ai-stats-clones-"));
  mkdirSync(work, { recursive: true });
  const scanned = [];
  const errors = [];
  // Shared across repositories: identical files (backups, mirrors, copied folders) are counted once.
  const seen = new Set();
  const seenPaths = new Map();
  for (const repo of scanOrder(own)) {
    const dir = join(work, repo.name);
    try {
      rmSync(dir, { recursive: true, force: true });
      log(`clone ${repoLabel(repo)}`);
      git(["clone", "--quiet", "--filter=blob:none", "--no-tags", "--single-branch", `https://github.com/${repo.full_name}.git`, dir]);
      const scan = repo.size === 0 ? null : scanRepo(dir, { seen, seenPaths });
      const commits = repo.size === 0 ? [] : commitLog(dir);
      if (scan) scan.added = historyDates(dir, scan);
      // Side calls fail one by one inside repoApiFacts; the scan always stays in the totals.
      const facts = await repoApiFacts(repo, since30);
      try {
        facts.secrets = await actionsSecretCount(repo);
      } catch (error) {
        facts.secrets = null;
        log(`actions secrets for ${repoLabel(repo)}: ${redact(error.message)}`);
      }
      if (facts.failed.length) errors.push({ repo: repo.full_name, error: `API calls failed: ${facts.failed.join(", ")}` });
      facts.webUrls = facts.webUrls.map((url) => ({ url, private: repo.private }));
      scanned.push({ repo, scan, commits, facts });
      // Only a repository that was fully processed and kept suppresses later copies.
      if (scan && !isCopyScan(scan)) rememberScan(scan, { seen, seenPaths, key: repo.full_name });
    } catch (error) {
      errors.push({ repo: repo.full_name, error: redact(error.message).slice(0, 200) });
      log(`skip ${repoLabel(repo)}: ${redact(error.message)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (!options.work) rmSync(work, { recursive: true, force: true });
  const scans = scanned.filter((entry) => entry.scan);
  // Backups, mirrors and older snapshots add no lines, size, tests, docs or file counts (see isCopyScan).
  const copies = scans.filter(({ scan }) => isCopyScan(scan));
  const counted = scans.filter(({ scan }) => !isCopyScan(scan));
  const copyLine = copySummary(copies);
  if (copyLine) log(copyLine);
  const githubSize = githubSizeMb(sizeEntries(own, scanned));
  const repoSource = `${counted.length} own repositories (forks and archived left out${copies.length ? `, ${copies.length} more left out as copies of others` : ""}), default branch, cloned ${now.toISOString().slice(0, 10)}`;

  // Languages and LOC
  const languages = {};
  for (const { scan } of counted)
    for (const [language, counts] of Object.entries(scan.languages)) {
      const entry = (languages[language] ??= { files: 0, code: 0, comment: 0, blank: 0 });
      for (const key of Object.keys(entry)) entry[key] += counts[key];
    }
  const nonConfig = Object.entries(languages).filter(([language]) => !["YAML", "HTML", "CSS"].includes(language));
  const loc = sum(nonConfig.map(([, counts]) => counts.code));
  const topLanguages = Object.entries(languages)
    .sort((a, b) => b[1].code - a[1].code)
    .slice(0, 8)
    .map(([language, counts]) => ({ language, code: counts.code, share: loc ? Math.round((counts.code / sum(Object.values(languages).map((c) => c.code))) * 1000) / 10 : 0 }));

  // APIs
  const apiTiers = {};
  for (const { scan } of scans)
    for (const [id, usage] of Object.entries(scan.apis)) {
      const entry = (apiTiers[id] ??= { embedded: false, integrated: false, liveTested: false });
      for (const key of Object.keys(entry)) entry[key] ||= usage[key];
    }
  const names = Object.fromEntries(PROVIDERS.map((provider) => [provider.id, provider.name]));
  const pick = (test) => Object.entries(apiTiers).filter(([, tier]) => test(tier)).map(([id]) => names[id]).sort(byText);
  const apis = {
    liveTested: pick((tier) => tier.liveTested),
    integratedNotLiveTested: pick((tier) => tier.integrated && !tier.liveTested),
    integrated: pick((tier) => tier.integrated),
    embedded: pick((tier) => tier.embedded || tier.integrated),
    embeddedOnly: pick((tier) => tier.embedded && !tier.integrated),
  };

  const inventory = integrationInventory(scans);
  const secretCounts = scanned.map(({ facts }) => facts.secrets);
  const readableSecrets = secretCounts.filter(Boolean);

  // Apps
  const urlPrivacy = new Map();
  for (const { url, private: isPrivate } of scans.flatMap(({ facts }) => facts.webUrls))
    urlPrivacy.set(trimSlashes(url), urlPrivacy.get(trimSlashes(url)) || isPrivate);
  const checks = await Promise.all([...urlPrivacy.keys()].map(liveCheck));
  // A private repository's sites are counted but not listed: their host names often contain the repository name.
  const shown = (check) => (urlPrivacy.get(check.url) ? { ...check, url: "(private repository site)" } : check);
  const liveWeb = checks.filter((check) => check.live);
  // Store listings: only the IDs the owner's native projects declare; a listing must exist now to count.
  const storeIds = storeIdsToCheck(scans);
  const playIds = storeIds.android;
  const bundleIds = storeIds.iosBundles;
  const playLive = [];
  for (const id of playIds) {
    const check = await liveCheck(`https://play.google.com/store/apps/details?id=${encodeURIComponent(id)}&hl=en`);
    if (check.status === 200) playLive.push(id);
  }
  const appStoreLive = [];
  const lookup = async (query) => {
    try {
      const response = await fetch(`https://itunes.apple.com/lookup?${query}`, { signal: AbortSignal.timeout(20_000) });
      return response.ok ? ((await response.json()).resultCount ?? 0) > 0 : false;
    } catch {
      return false;
    }
  };
  for (const id of bundleIds) if (await lookup(`bundleId=${encodeURIComponent(id)}`)) appStoreLive.push(id);
  const githubReleased = scanned.filter(({ facts }) => facts.releases > 0).map(({ repo }) => repo.name);

  // Plugins
  const pluginTotals = (key) => sum(counted.map(({ scan }) => scan.plugins[key].length));

  // Pull requests, features, agent PRs
  let prs = [];
  let prError = null;
  try {
    prs = await mergedPullRequests(owner, user.created_at);
  } catch (error) {
    prError = error;
  }
  const features = prs.filter((pr) => isFeatureTitle(pr.title));
  const recent = (items) => items.filter((item) => (item.pull_request?.merged_at ?? item.closed_at) >= since30);

  // Agents from GitHub
  const agentCommits = scans.flatMap(({ commits }) => commits.filter((commit) => commit.agents.length));
  const agentPrs = prs.filter((pr) => agentsIn(`${pr.title}\n${pr.body ?? ""}`, pr.user?.login).length);
  const distinctAgentEvents = [
    ...agentCommits.flatMap((commit) => commit.agents.map((agent) => ({ at: commit.at, key: agent }))),
    ...agentPrs.flatMap((pr) => agentsIn(`${pr.title}\n${pr.body ?? ""}`, pr.user?.login).map((agent) => ({ at: pr.created_at, key: agent }))),
  ];
  const agentNames = [...new Set(distinctAgentEvents.map((event) => event.key))].sort(byText);

  // Contributions
  let contrib;
  try {
    contrib = await contributions(owner, user.created_at, now);
  } catch (error) {
    contrib = { error };
  }

  // Hackathons
  const portfolio = existsSync("portfolio.yml") ? portfolioHackathons(readFileSync("portfolio.yml", "utf8")) : [];
  const topicHackathons = own.filter((repo) => (repo.topics ?? []).some((topic) => /hackathon/i.test(topic))).map((repo) => repo.name);

  const runs = scans.reduce((acc, { facts }) => ({ success: acc.success + facts.runs.success, failure: acc.failure + facts.runs.failure }), { success: 0, failure: 0 });
  // Repositories whose call for this metric failed: the metric is then marked partial, never a clean number.
  const partial = (call) => scanned.filter(({ facts }) => facts.failed.includes(call)).map(({ repo }) => repo.name);
  const union =(key) => [...new Set(scans.flatMap(({ scan }) => scan[key]))].sort(byText);

  const [hours, langsmith, posthog] = await Promise.all([wakatime(), langsmithCalls(new Date(now - 30 * 86_400_000).toISOString()), posthogEvents()]);

  const metrics = {
    apisLiveTested: ok(apis.liveTested.length, `${repoSource}; provider used in a live, e2e or smoke test or script`, { items: apis.liveTested }),
    apisIntegratedNotLiveTested: ok(apis.integratedNotLiveTested.length, `${repoSource}; used in source, no live test`, { items: apis.integratedNotLiveTested }),
    apisIntegrated: ok(apis.integrated.length, `${repoSource}; client or endpoint used in non-test source`, { items: apis.integrated }),
    apiKeys: ok(inventory.keys.length, `${repoSource}; credential names (API key, token, secret, password, DSN, service account) read in source, live tests, workflows or .env examples, matched to a listed API; unit tests left out`, {
      keys: inventory.keys,
      otherCredentials: inventory.otherCredentials,
    }),
    actionsSecrets: readableSecrets.length
      ? ok(sum(readableSecrets.map((s) => s.repository + s.environment)), "GitHub Actions secrets set on own repositories and their environments (counts from the API; names and values not read)", {
          repository: sum(readableSecrets.map((s) => s.repository)),
          environment: sum(readableSecrets.map((s) => s.environment)),
          reposCounted: readableSecrets.length,
          reposUnreadable: secretCounts.length - readableSecrets.length,
        })
      : notTracked("token cannot read Actions secrets (needs repo scope and admin access)"),
    integrations: ok(inventory.providers.length, `${repoSource}; per API: tier, repositories, date the oldest file using it now was added at its path (git history), same for live tests`, {
      providers: inventory.providers,
      byMonth: inventory.byMonth,
    }),
    apisEmbedded: ok(apis.embedded.length, `${repoSource}; SDK declared in a manifest or used in source`, { items: apis.embedded, declaredOnly: apis.embeddedOnly }),
    loc: ok(loc, `${repoSource}; non-blank, non-comment lines, YAML/HTML/CSS left out; withDocs adds YAML/HTML/CSS and non-blank Markdown/MDX/reStructuredText/AsciiDoc lines`, {
      withMarkupAndConfig: sum(Object.values(languages).map((c) => c.code)),
      docLines: sum(counted.map(({ scan }) => scan.docs.lines)),
      withDocs: sum(Object.values(languages).map((c) => c.code)) + sum(counted.map(({ scan }) => scan.docs.lines)),
      comments: sum(Object.values(languages).map((c) => c.comment)),
      topLanguages,
    }),
    testFiles: ok(sum(counted.map(({ scan }) => scan.tests.files)), repoSource),
    testCases: ok(sum(counted.map(({ scan }) => scan.tests.cases)), `${repoSource}; one per it()/test()/def test_ call site`),
    liveTestFiles: ok(sum(counted.map(({ scan }) => scan.tests.liveFiles)), repoSource),
    ciSuccessRate30d: ciMetric(runs, partial("runs")),
    workflows: ok(sum(counted.map(({ scan }) => scan.workflows.length)), repoSource),
    contributions: contrib.error
      ? unavailable(contrib.error, "GitHub GraphQL contributionsCollection")
      : ok(contrib.totals.calendar, "GitHub GraphQL contributionsCollection, every year since the account was created (includes private when the token allows)", { ...contrib.totals, activeDays: contrib.activeDays, streak: contrib.streak }),
    apiCallsLangsmith: langsmith,
    apiCallsPosthog: posthog,
    codebaseMb: ok(Math.round((sum(counted.map(({ scan }) => scan.bytes)) / 1_048_576) * 10) / 10, `${repoSource}; bytes of counted source files, each identical file once; repoDiskMb is GitHub's reported size (files, media and git history), leaving out a repository only when it is mostly copies and holds at least ${MIN_SHARED_PATHS} files byte-identical to an earlier repository (path overlap alone keeps its size)`, {
      repoDiskMb: githubSize.mb,
      copiesLeftOut: githubSize.copiesLeftOut,
    }),
    appsWeb: ok(liveWeb.length, "repo homepages, GitHub Pages and successful production deployments, answering 2xx/3xx at collection time", { live: liveWeb.map((c) => shown(c).url), notLive: checks.filter((c) => !c.live).map((c) => ({ url: shown(c).url, status: c.status })), partial: partial("deployments") }),
    appsAndroid: playIds.length || scans.some(({ scan }) => scan.apps.androidProject)
      ? ok(playLive.length, "Android application IDs declared by own native projects (Gradle applicationId, Capacitor appId), Play listing answering 200 at collection time; store links in docs or code are not counted", { ids: playLive, checked: playIds, androidProjects: scans.filter(({ scan }) => scan.apps.androidProject).map(({ repo }) => repo.name) })
      : notTracked("no Android project or Play Store link found"),
    appsIos: bundleIds.length || scans.some(({ scan }) => scan.apps.iosProject)
      ? ok(appStoreLive.length, "iOS bundle IDs declared by own native projects, listed by the iTunes lookup API at collection time; store links in docs or code are not counted", { ids: appStoreLive, checked: bundleIds, iosProjects: scans.filter(({ scan }) => scan.apps.iosProject).map(({ repo }) => repo.name) })
      : notTracked("no iOS project or App Store link found"),
    appsGithubReleases: ok(githubReleased.length, "own repositories with at least one published GitHub Release", { repos: githubReleased, releases: sum(scanned.map(({ facts }) => facts.releases)), partial: partial("releases") }),
    pluginsAnthropic: ok(pluginTotals("claudePlugins") + pluginTotals("claudeSkills"), `${repoSource}; .claude-plugin/plugin.json and SKILL.md files`, { plugins: pluginTotals("claudePlugins"), skills: pluginTotals("claudeSkills") }),
    pluginsOpenai: ok(pluginTotals("codexPlugins") + pluginTotals("openaiManifests"), `${repoSource}; .codex-plugin manifests and ai-plugin.json`, { codexPlugins: pluginTotals("codexPlugins"), manifests: pluginTotals("openaiManifests") }),
    mcpServers: ok(pluginTotals("mcpServers"), `${repoSource}; files that start an MCP server`, { tools: sum(counted.map(({ scan }) => scan.plugins.mcpTools)) }),
    featuresReleased: prError
      ? unavailable(prError, "GitHub search")
      : ok(features.length, "merged pull requests by the owner titled feat: (Conventional Commits)", { last30Days: recent(features).length, releases: sum(scanned.map(({ facts }) => facts.releases)) }),
    mergedPullRequests: prError ? unavailable(prError, "GitHub search") : ok(prs.length, "GitHub search is:pr is:merged author:owner", { last30Days: recent(prs).length }),
    walkthroughs: (({ count, files, privateCount }) => ok(count, `${scans.length} own repositories (forks and archived left out, copies of other repositories included), default branch, cloned ${now.toISOString().slice(0, 10)}; docs named *walkthrough*: public ones listed, private ones counted only (and only for paths no public repository has)`, { files, privateCount }))(walkthroughEntries(scans)),
    agentsGithub: ok(
      { commits: maxPerPeriod(agentCommits.map((c) => ({ at: c.at, key: c.sha }))), pullRequests: maxPerPeriod(agentPrs.map((pr) => ({ at: pr.created_at, key: String(pr.id) }))), distinctAgents: maxPerPeriod(distinctAgentEvents) },
      "commit trailers and PR bodies naming an AI agent (Co-Authored-By, Generated with, agent bot authors); periods in IST",
      { agents: agentNames, agentCommits: agentCommits.length, agentPullRequests: agentPrs.length },
    ),
    agentsLocal: localAgents(options.local ?? "profile/agents-local.json", now),
    codingHours: hours,
    monthsOnGithub: ok(monthsBetween(user.created_at, now.toISOString()), "GitHub account created_at", { createdAt: user.created_at }),
    stack: ok(union("stack"), `${repoSource}; manifests and config files`, { languages: topLanguages.map((l) => l.language) }),
    agentFrameworks: ok(union("agentFrameworks"), `${repoSource}; dependencies`),
    vectorStores: ok(union("vectorStores"), `${repoSource}; dependencies and SQL`),
    mlTooling: ok(union("mlTooling"), `${repoSource}; dependencies`),
    observability: ok(union("observability"), `${repoSource}; dependencies and guardrail calls`),
    models: ok(union("models"), `${repoSource}; model IDs named in source and config`),
    notebooks: ok(sum(counted.map(({ scan }) => scan.notebooks)), repoSource),
    agentInstructionFiles: ok(sum(counted.map(({ scan }) => scan.agentsInstructions)), `${repoSource}; CLAUDE.md, AGENTS.md, GEMINI.md`),
    security: (() => {
      const { openDependabotAlerts, alertReposReadable, ...coverage } = securityScope(scans);
      return ok(coverage, `${scans.length} own repositories, copies included (settings and alerts belong to each repository); CodeQL workflow and dependabot.yml present`, { openDependabotAlerts, alertReposReadable, partial: partial("alerts") });
    })(),
    hackathons: ok(new Set([...portfolio, ...topicHackathons]).size, "portfolio.yml hackathons plus repositories with a hackathon topic", { portfolio, topicRepos: topicHackathons }),
    repositories: ok(repos.length, viewer ? "GitHub /user/repos (owner)" : "GitHub /users/:owner/repos (public)", { own: own.length, forks: forks.length, private: repos.filter((repo) => repo.private).length }),
    stars: ok(sum(own.map((repo) => repo.stargazers_count)), "own repositories"),
    followers: ok(user.followers, "GitHub /users/:owner"),
  };

  const result = { owner, generatedAt: now.toISOString(), viewer, tokenStatus, scannedRepos: scans.map(({ repo }) => repo.name), errors, metrics };
  return hidePrivateNames(result, repos.filter((repo) => repo.private).map((repo) => repo.name));
}

/** The output is committed to a public repository: private repository names are replaced, counts are kept. */
export function hidePrivateNames(result, privateNames) {
  if (!privateNames.length) return result;
  const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Case-insensitive, and a following "-" still matches: hosts like myrepo-abc123.vercel.app lower-case the name
  // and append a hash. Erring toward hiding a public name that starts with a private one is the safe side.
  const pattern = new RegExp(`(?<![A-Za-z0-9_.])(${privateNames.map(escape).join("|")})(?![A-Za-z0-9_])`, "gi");
  // Only data values change: object keys and the fields the renderer reads as structure stay exact, so a private
  // repository named like "stack" or "ok" cannot break the output.
  const STRUCTURAL = new Set(["status", "unit", "period", "generatedAt", "asOf", "since", "createdAt", "owner", "viewer", "tokenStatus"]);
  const walk = (node, key) => {
    if (typeof node === "string") return STRUCTURAL.has(key) ? node : node.replace(pattern, "(private repository)");
    if (Array.isArray(node)) return node.map((item) => walk(item, key));
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, k)]));
    return node;
  };
  return walk(result, null);
}

async function main(argv) {
  const options = parse(argv);
  const out = options.out ?? "profile/ai-stats.json";
  const result = await collect(options);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  const summary = Object.entries(result.metrics).map(([key, metric]) => `${key}=${metric.status === "ok" ? JSON.stringify(metric.value).slice(0, 60) : metric.status}`);
  log(`wrote ${out}`);
  for (const line of summary) log(line);
  if (result.errors.length) log(`repository errors: ${JSON.stringify(result.errors)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(`ai-stats: ${maskText(redact(error.stack ?? error.message))}`);
    process.exitCode = 1;
  });
