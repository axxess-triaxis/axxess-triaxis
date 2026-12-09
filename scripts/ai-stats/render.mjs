// Renders profile/ai-stats.json into SVG badges and a combined card. No dependencies; Node 20+.
//
//   node scripts/ai-stats/render.mjs [--in profile/ai-stats.json] [--out profile]
//
// Writes profile/badges/<id>.svg (one per metric), profile/ai-stats.svg (light), profile/ai-stats-dark.svg and
// profile/integrations.md (API and key inventory with history).
// A metric that is not tracked or unavailable says so on its badge; it never shows a made-up number.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const escapeXml = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Compact number: 1234 -> 1.2k, 1234567 -> 1.2M. */
export function compact(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return String(value);
  const abs = Math.abs(value);
  if (abs >= 1e6) return `${(value / 1e6).toFixed(abs >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (abs >= 1e4) return `${(value / 1e3).toFixed(abs >= 1e5 ? 0 : 1).replace(/\.0$/, "")}k`;
  return value.toLocaleString("en-US");
}

// Approximate Verdana 11px widths, enough for badge layout.
const textWidth = (text) => [...String(text)].reduce((width, char) => width + (/[il.,:;|!' ]/.test(char) ? 3.6 : /[mwMW@%]/.test(char) ? 10 : /[A-Z0-9]/.test(char) ? 7.5 : 6.4), 0);

const COLORS = { ok: "#2f6f4f", not_tracked: "#8a8a8a", unavailable: "#b45309" };

export function badge(label, message, status = "ok", color) {
  const left = Math.round(textWidth(label) + 14);
  const right = Math.round(textWidth(message) + 14);
  const width = left + right;
  const fill = color ?? COLORS[status] ?? COLORS.ok;
  const l = escapeXml(label);
  const m = escapeXml(message);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${l}: ${m}"><title>${l}: ${m}</title><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient><clipPath id="r"><rect width="${width}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${left}" height="20" fill="#3b3b3b"/><rect x="${left}" width="${right}" height="20" fill="${fill}"/><rect width="${width}" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${left / 2}" y="14">${l}</text><text x="${left + right / 2}" y="14">${m}</text></g></svg>\n`;
}

const missing = (metric) => (metric?.status === "unavailable" ? "unavailable" : "not tracked");
const val = (metric, format = compact) => (metric?.status === "ok" ? format(metric.value) : missing(metric));
const listText = (metric, max = 4) => {
  if (metric?.status !== "ok") return missing(metric);
  const items = metric.value;
  if (!items.length) return "none detected";
  return items.length > max ? `${items.slice(0, max).join(", ")} +${items.length - max}` : items.join(", ");
};
const day = (iso) => (iso ? iso.slice(0, 10) : "–");
const periods = (max) => `${max.day.count} / ${max.week.count} / ${max.month.count}`;

/** Every badge: [id, label, message, status]. */
export function badgeSpecs(data) {
  const m = data.metrics;
  const status = (metric) => metric?.status ?? "not_tracked";
  const callParts = [];
  if (m.apiCallsLangsmith?.status === "ok") callParts.push(`${compact(m.apiCallsLangsmith.value)} LLM`);
  if (m.apiCallsPosthog?.status === "ok") callParts.push(`${compact(m.apiCallsPosthog.value)} events`);
  const callsFailed = m.apiCallsLangsmith?.status === "unavailable" || m.apiCallsPosthog?.status === "unavailable";
  const callsStatus = callParts.length ? "ok" : callsFailed ? "unavailable" : "not_tracked";
  // One source counted and the other failed: show the count, but marked partial rather than complete.
  if (callParts.length && callsFailed) callParts[callParts.length - 1] += " (partial)";
  const agents = m.agentsGithub?.status === "ok" ? m.agentsGithub.value : null;
  const local = m.agentsLocal?.status === "ok" ? m.agentsLocal.value : null;
  const hours = m.codingHours;
  const contributions = m.contributions;
  // Metrics built from per-repository API calls say "(partial)" when any of those calls failed.
  const partialOf = { ci: m.ciSuccessRate30d, "apps-web": m.appsWeb, "apps-github": m.appsGithubReleases, security: m.security };
  const markPartial = ([id, label, message, state]) =>
    state === "ok" && partialOf[id]?.partial?.length ? [id, label, `${message} (partial)`, state] : [id, label, message, state];
  return [
    ["apis-live-tested", "APIs live-tested", val(m.apisLiveTested), status(m.apisLiveTested)],
    ["apis-integrated-not-live", "APIs integrated, not live-tested", val(m.apisIntegratedNotLiveTested), status(m.apisIntegratedNotLiveTested)],
    ["apis-integrated", "APIs integrated", val(m.apisIntegrated), status(m.apisIntegrated)],
    ["apis-embedded", "APIs embedded (SDKs)", val(m.apisEmbedded), status(m.apisEmbedded)],
    ["api-keys", "API keys in code / Actions secrets", m.apiKeys?.status === "ok" ? `${m.apiKeys.value} / ${val(m.actionsSecrets)}` : missing(m.apiKeys), status(m.apiKeys)],
    ["first-integration", "first API integrated", m.integrations?.status === "ok" && m.integrations.providers[0]?.integratedSince ? day(m.integrations.providers[0].integratedSince) : missing(m.integrations), status(m.integrations)],
    ["loc", "lines of code", val(m.loc, (v) => (Number.isFinite(m.loc.withDocs) ? `${compact(v)} code · ${compact(m.loc.withDocs)} with docs` : `${compact(v)} code`)), status(m.loc)],
    ["tests", "tests", m.testCases?.status === "ok" ? `${compact(m.testCases.value)} cases / ${compact(m.testFiles.value)} files` : missing(m.testCases), status(m.testCases)],
    ["ci", "CI pass rate (30d)", val(m.ciSuccessRate30d, (v) => `${v}%`), status(m.ciSuccessRate30d)],
    ["contributions", "contributions", contributions?.status === "ok" ? `${compact(contributions.value)} (${compact(contributions.commits)} commits)` : missing(contributions), status(contributions)],
    ["streak", "streak (current / longest)", contributions?.status === "ok" ? `${contributions.streak.current} / ${contributions.streak.longest} days` : missing(contributions), status(contributions)],
    ["api-calls", "API calls (30d)", callParts.length ? callParts.join(" + ") : callsStatus === "unavailable" ? "unavailable" : "not tracked", callsStatus],
    ["codebase-size", "codebase size", val(m.codebaseMb, (v) => (Number.isFinite(m.codebaseMb.repoDiskMb) ? `${v} MB code · ${m.codebaseMb.repoDiskMb} MB on GitHub` : `${v} MB code`)), status(m.codebaseMb)],
    ["apps-web", "web apps live", val(m.appsWeb), status(m.appsWeb)],
    ["apps-android", "Android (Google Play)", val(m.appsAndroid), status(m.appsAndroid)],
    ["apps-ios", "iOS (App Store)", val(m.appsIos), status(m.appsIos)],
    ["apps-github", "GitHub releases", m.appsGithubReleases?.status === "ok" ? `${m.appsGithubReleases.value} repos / ${m.appsGithubReleases.releases} releases` : missing(m.appsGithubReleases), status(m.appsGithubReleases)],
    ["plugins-anthropic", "Claude plugins + skills", val(m.pluginsAnthropic), status(m.pluginsAnthropic)],
    ["plugins-openai", "OpenAI / Codex plugins", val(m.pluginsOpenai), status(m.pluginsOpenai)],
    ["mcp-servers", "MCP servers", m.mcpServers?.status === "ok" ? `${m.mcpServers.value} (${m.mcpServers.tools} tools)` : missing(m.mcpServers), status(m.mcpServers)],
    ["features", "features shipped", m.featuresReleased?.status === "ok" ? `${compact(m.featuresReleased.value)} (${m.featuresReleased.last30Days} in 30d)` : missing(m.featuresReleased), status(m.featuresReleased)],
    ["merged-prs", "merged PRs", val(m.mergedPullRequests), status(m.mergedPullRequests)],
    ["walkthroughs", "live walkthroughs", val(m.walkthroughs), status(m.walkthroughs)],
    ["agent-prs", "max agent PRs (day / week / month)", agents ? periods(agents.pullRequests) : missing(m.agentsGithub), status(m.agentsGithub)],
    ["agent-commits", "max agent commits (day / week / month)", agents ? periods(agents.commits) : missing(m.agentsGithub), status(m.agentsGithub)],
    ["agents-local", "max agent sessions (day / week / month)", local ? periods(local.distinct) : missing(m.agentsLocal), status(m.agentsLocal)],
    ["agents-concurrent", "max concurrent agents", local ? String(local.concurrent.count) : missing(m.agentsLocal), status(m.agentsLocal)],
    ["coding-hours", "coding hours", hours?.status === "ok" ? `${compact(hours.value)} h (${hours.last30Hours} h in 30d)` : missing(hours), status(hours)],
    ["months", "months on GitHub", val(m.monthsOnGithub), status(m.monthsOnGithub)],
    ["languages", "top languages", m.stack?.status === "ok" ? m.stack.languages.slice(0, 4).join(", ") : missing(m.stack), status(m.stack)],
    ["stack", "stack", listText(m.stack, 5), status(m.stack)],
    ["agent-frameworks", "agent frameworks", listText(m.agentFrameworks), status(m.agentFrameworks)],
    ["models", "LLMs used", m.models?.status === "ok" ? `${m.models.value.length} model IDs` : missing(m.models), status(m.models)],
    ["vector-stores", "vector / RAG", listText(m.vectorStores), status(m.vectorStores)],
    ["ml-tooling", "ML tooling", listText(m.mlTooling), status(m.mlTooling)],
    ["observability", "LLM observability", listText(m.observability), status(m.observability)],
    ["notebooks", "notebooks", val(m.notebooks), status(m.notebooks)],
    ["agent-instructions", "agent instruction files", val(m.agentInstructionFiles), status(m.agentInstructionFiles)],
    ["security", "CodeQL / Dependabot repos", m.security?.status === "ok" ? `${m.security.value.codeql} / ${m.security.value.dependabot} of ${m.security.value.repos}` : missing(m.security), status(m.security)],
    ["hackathons", "hackathons", val(m.hackathons), status(m.hackathons)],
    ["repos", "repositories", m.repositories?.status === "ok" ? `${m.repositories.value} (${m.repositories.forks} forks)` : missing(m.repositories), status(m.repositories)],
  ].map(markPartial);
}

const THEMES = {
  light: { bg: "#ffffff", border: "#e4e2dd", title: "#1f2328", label: "#57606a", value: "#1f2328", muted: "#8c959f", accent: "#2f6f4f", warn: "#b45309" },
  dark: { bg: "#0d1117", border: "#30363d", title: "#e6edf3", label: "#9198a1", value: "#e6edf3", muted: "#6e7681", accent: "#3fb950", warn: "#d29922" },
};

/** Combined card: sections of label/value rows in two columns. */
export function card(data, themeName = "light") {
  const t = THEMES[themeName];
  const specs = Object.fromEntries(badgeSpecs(data).map(([id, label, message, status]) => [id, { label, message, status }]));
  const sections = [
    ["APIs and integrations", ["apis-live-tested", "apis-integrated-not-live", "apis-integrated", "apis-embedded", "api-keys", "first-integration", "api-calls", "mcp-servers"]],
    ["Code and quality", ["loc", "codebase-size", "tests", "ci", "security", "repos"]],
    ["Shipping", ["features", "merged-prs", "apps-web", "apps-android", "apps-ios", "apps-github", "walkthroughs", "hackathons"]],
    ["AI engineering", ["agent-frameworks", "models", "vector-stores", "ml-tooling", "observability", "plugins-anthropic", "plugins-openai", "agent-instructions", "notebooks"]],
    ["Agents and activity", ["agent-prs", "agent-commits", "agents-local", "agents-concurrent", "coding-hours", "contributions", "streak", "months"]],
  ];
  const width = 860;
  const colWidth = (width - 48) / 2;
  const rowHeight = 22;
  let y = 64;
  const parts = [];
  const columns = [[], []];
  // Balance sections across two columns by row count.
  const heights = [0, 0];
  for (const section of sections) {
    const col = heights[0] <= heights[1] ? 0 : 1;
    columns[col].push(section);
    heights[col] += section[1].length * rowHeight + 34;
  }
  columns.forEach((column, index) => {
    const x = 24 + index * (colWidth + 0);
    y = 64;
    for (const [title, ids] of column) {
      parts.push(`<text x="${x}" y="${y}" class="h">${escapeXml(title)}</text>`);
      y += 20;
      for (const id of ids) {
        const spec = specs[id];
        if (!spec) continue;
        const cls = spec.status === "ok" ? "v" : spec.status === "unavailable" ? "w" : "m";
        const message = spec.message.length > 44 ? `${spec.message.slice(0, 43)}…` : spec.message;
        parts.push(`<text x="${x}" y="${y}" class="l">${escapeXml(spec.label)}</text><text x="${x + colWidth - 16}" y="${y}" class="${cls}" text-anchor="end">${escapeXml(message)}</text>`);
        y += rowHeight;
      }
      y += 14;
    }
  });
  const height = Math.max(...heights) + 64 + 30;
  const generated = data.generatedAt.slice(0, 16).replace("T", " ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="AI engineering stats for ${escapeXml(data.owner)}">
<title>AI engineering stats for ${escapeXml(data.owner)}, generated ${generated} UTC</title>
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
.t{font-size:18px;font-weight:600;fill:${t.title}}
.s{font-size:11px;fill:${t.muted}}
.h{font-size:13px;font-weight:600;fill:${t.accent}}
.l{font-size:12px;fill:${t.label}}
.v{font-size:12px;font-weight:600;fill:${t.value}}
.m{font-size:12px;fill:${t.muted};font-style:italic}
.w{font-size:12px;fill:${t.warn};font-style:italic}
</style>
<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="8" fill="${t.bg}" stroke="${t.border}"/>
<text x="24" y="34" class="t">AI engineering stats</text>
<text x="${width - 24}" y="34" class="s" text-anchor="end">${escapeXml(data.owner)} · generated ${generated} UTC · ${data.scannedRepos.length} repos scanned</text>
${parts.join("\n")}
<text x="24" y="${height - 14}" class="s">Detected from code and live APIs by scripts/ai-stats. "not tracked" means no source is connected yet; nothing is estimated.</text>
</svg>
`;
}

const cell = (text) => String(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
const code = (text) => `\`${text}\``;

/** profile/integrations.md: every API with its tier, repositories, history and keys, from profile/ai-stats.json. */
export function inventoryMarkdown(data) {
  const m = data.metrics;
  const lines = [
    "# API integrations and keys",
    "",
    `Generated by ${code("scripts/ai-stats")} on ${day(data.generatedAt)} from the default branches of ${data.owner}'s own repositories. Do not edit by hand.`,
    "",
  ];
  if (m.integrations?.status !== "ok") return [...lines, `Integration inventory: ${missing(m.integrations)}.`, ""].join("\n");
  const providers = m.integrations.providers;
  const tiers = (tier) => providers.filter((p) => p.tier === tier).length;
  const secrets = m.actionsSecrets?.status === "ok"
    ? `${m.actionsSecrets.value} (${m.actionsSecrets.repository} repository, ${m.actionsSecrets.environment} environment, across ${m.actionsSecrets.reposCounted} repositories)`
    : missing(m.actionsSecrets);
  const other = m.apiKeys?.otherCredentials ? `, plus ${m.apiKeys.otherCredentials} other credentials (app secrets and unlisted services; counted, not named)` : "";
  lines.push(
    "## Summary",
    "",
    "| | |",
    "|---|---|",
    `| APIs detected | ${m.integrations.value}: ${tiers("live-tested")} live-tested, ${tiers("integrated")} integrated only, ${tiers("embedded")} SDK declared only |`,
    `| API keys read in code | ${val(m.apiKeys)} named below${other} |`,
    `| GitHub Actions secrets set | ${secrets} |`,
    "",
    "## APIs",
    "",
    "| API | Tier | Repositories | Integrated since | Live-tested since | Keys in code |",
    "|---|---|---|---|---|---|",
  );
  for (const p of providers) {
    const hidden = p.repos - p.publicRepos.length;
    const repos = [p.publicRepos.join(", "), hidden ? `${hidden} private` : ""].filter(Boolean).join(" + ") || "none counted";
    const keys = p.keys.length ? p.keys.map(code).join(", ") : "–";
    lines.push(`| ${cell(p.name)} | ${p.tier} | ${p.repos} (${cell(repos)}) | ${day(p.integratedSince)} | ${day(p.liveTestedSince)} | ${keys} |`);
  }
  lines.push("", "## Keys", "", "| Key | API | Repositories | First added |", "|---|---|---|---|");
  for (const k of m.apiKeys?.keys ?? []) lines.push(`| ${code(k.key)} | ${cell(k.provider)} | ${k.repos} | ${day(k.since)} |`);
  lines.push("", "## New APIs by month", "", "| Month | APIs first integrated |", "|---|---|");
  for (const [month, count] of Object.entries(m.integrations.byMonth).sort(([a], [b]) => a.localeCompare(b))) lines.push(`| ${month} | ${count} |`);
  lines.push(
    "",
    "## How this is measured",
    "",
    "- **Tiers**: live-tested = called in a live, e2e or smoke test or script; integrated = client or endpoint used in non-test source; SDK declared only = in a manifest, not used.",
    "- **Since** dates: when the oldest file that uses the API today was added at its current path, from git history. Deleted or moved code is not traced, so an API can be older than shown.",
    `- **Keys**: credential names (API key, token, secret, password, DSN, service account) read in source, live tests, workflows or ${code(".env")} examples. Unit tests are left out. Values are never read.`,
    "- **Actions secrets**: counts from the GitHub API; names and values are not read.",
    "- Forks, archived repositories and copies of other repositories are left out of repository counts. Private repositories are counted, never named.",
    "",
  );
  return lines.join("\n");
}

function main(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, "")] = argv[i + 1];
  const data = JSON.parse(readFileSync(options.in ?? "profile/ai-stats.json", "utf8"));
  const out = options.out ?? "profile";
  mkdirSync(join(out, "badges"), { recursive: true });
  const specs = badgeSpecs(data);
  for (const [id, label, message, status] of specs) writeFileSync(join(out, "badges", `${id}.svg`), badge(label, message, status));
  writeFileSync(join(out, "ai-stats.svg"), card(data, "light"));
  writeFileSync(join(out, "ai-stats-dark.svg"), card(data, "dark"));
  writeFileSync(join(out, "integrations.md"), inventoryMarkdown(data));
  console.log(`[ai-stats] rendered ${specs.length} badges and 2 cards into ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
