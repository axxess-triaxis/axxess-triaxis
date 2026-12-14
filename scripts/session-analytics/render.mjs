// Renders profile/session-analytics.json into the README's session analytics block. No dependencies; Node 20+.
//
//   node scripts/session-analytics/render.mjs [--data profile/session-analytics.json] [--readme README.md]
//   node scripts/session-analytics/render.mjs guard --before FILE --after FILE
//
// Two generated blocks: the badge row near the top of the README (BADGES_START/BADGES_END) and the full section
// (START/END). Only the text between those markers is ever changed. The data file is written on the machine where the
// sessions run (scripts/session-analytics/collect.mjs); when it is older than STALE_DAYS the block says so.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const START = "<!-- session-analytics:start (generated; edits here are overwritten) -->";
export const END = "<!-- session-analytics:end -->";
export const BADGES_START = "<!-- session-analytics-badges:start (generated; edits here are overwritten) -->";
export const BADGES_END = "<!-- session-analytics-badges:end -->";
export const STALE_DAYS = 3;
const COLOR = "D97757";
const ANCHOR = "#claude-code-measured";

const int = (n) => Math.round(n).toLocaleString("en-US");
const usd = (n) => `$${int(n)}`;
const compact = (n) => {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
};
const MODEL_NAMES = { "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5": "Sonnet 5", "claude-opus-4-8": "Opus 4.8", "claude-haiku-5-5": "Haiku 5.5" };
const modelName = (id) => MODEL_NAMES[id] ?? id;

/** shields.io static badge path segment: dashes and underscores doubled, the rest URL-encoded. */
const shield = (text) => encodeURIComponent(text.replace(/-/g, "--").replace(/_/g, "__"));
const pct = (n) => `${Math.round(n)}%`;
const usdShort = (n) => (n >= 1000 ? `$${(n / 1000).toFixed(1)}K` : usd(n));

/** The badge row, markers included: headline numbers linking to the full section. */
export function badges(data) {
  const v = Object.fromEntries(Object.entries(data.values).map(([k, x]) => [k, x.value]));
  const asOf = data.generatedAt.slice(0, 10);
  const items = [
    ["Claude Code", `${int(v.sessions)} sessions`, `Claude Code: ${int(v.sessions)} sessions over ${v.activeDays} active days`],
    ["Tokens generated", compact(v.outputTokens), `Claude Code output tokens: ${compact(v.outputTokens)}, each response counted once`],
    ["Served from cache", `${v.cacheReadSharePct.toFixed(1)}%`, `Claude Code input tokens served from prompt cache: ${v.cacheReadSharePct}%`],
    ["Subagents", `${pct(v.subagentSessionsPct)} of sessions`, `Subagents used in ${v.subagentSessionsPct}% of sessions`],
    ["MCP", `${pct(v.mcpSessionsPct)} of sessions`, `MCP tools used in ${v.mcpSessionsPct}% of sessions`],
    ["API-equivalent cost", usdShort(v.costTotalUsd), `Claude Code cost at Anthropic list prices: ${usd(v.costTotalUsd)} (not subscription billing)`],
  ];
  return [
    BADGES_START,
    `<p>`,
    ...items.map(([label, message, alt]) =>
      `  <a href="${ANCHOR}"><img alt="${alt} (${asOf})" src="https://img.shields.io/badge/${shield(label)}-${shield(message)}-${COLOR}"></a>`),
    `</p>`,
    BADGES_END,
  ].join("\n");
}

/** The generated block, markers included. `now` decides whether the data is stale. */
export function block(data, now = new Date()) {
  const v = Object.fromEntries(Object.entries(data.values).map(([k, x]) => [k, x.value]));
  const asOf = data.generatedAt.slice(0, 10);
  const age = Math.floor((now - new Date(data.generatedAt)) / 86_400_000);
  const stale = age > STALE_DAYS ? ` <b>Not refreshed for ${age} days.</b>` : "";
  const models = v.models.map((m) => `${modelName(m.model)} ${usd(m.costUsd)}`).join(" · ");
  const tools = v.topTools.map((t) => `${t.name} ${int(t.calls)}`).join(" · ");
  const lines = [
    START,
    "## Claude Code, measured",
    "",
    `<sub>From my local Claude Code transcripts since ${v.firstSession}, as of ${asOf}.${stale} Aggregates only. Tokens count each API response once; costs are API-equivalent at Anthropic list prices, not what my subscription bills. Every value and its source: [profile/session-analytics.json](./profile/session-analytics.json).</sub>`,
    "",
    "| | |",
    "|---|---|",
    `| Sessions | **${int(v.sessions)}** (${v.sessionsLast7Days} in the last 7 days, ${v.sessionsLast30Days} in 30) over ${v.activeDays} active days; longest streak ${v.longestStreakDays} days |`,
    `| Volume | ${int(v.apiResponses)} model responses, ${int(v.toolCalls)} tool calls |`,
    `| Most used tools | ${tools} |`,
    `| Workflow | subagents in ${v.subagentSessionsPct}% of sessions, MCP tools in ${v.mcpSessionsPct}%, plan mode in ${v.planModeSessionsPct}% |`,
    `| Tokens | **${compact(v.outputTokens)}** generated; input ${compact(v.cacheReadTokens)} cache reads, ${compact(v.cacheWriteTokens)} cache writes, ${compact(v.freshInputTokens)} uncached (${v.cacheReadSharePct}% of input served from cache) |`,
    `| Context | ${v.compactedSessionsPct}% of last-30-day sessions ran long enough to compact |`,
    `| Cost (API-equivalent) | **${usd(v.costTotalUsd)}** all time (${usd(v.costLast30DaysUsd)} last 30 days, ${usd(v.costLast7DaysUsd)} last 7); by model: ${models} |`,
    "",
    "<sub>Generated daily by [scripts/session-analytics](./scripts/session-analytics): tokens and cost from the transcripts, sessions and tools from cc-lens, run locally.</sub>",
    END,
  ];
  return lines.join("\n");
}

function markers(text, start = START, end = END) {
  const starts = text.split(start).length - 1;
  const ends = text.split(end).length - 1;
  if (starts !== 1 || ends !== 1 || text.indexOf(end) < text.indexOf(start)) throw new Error("README session-analytics markers are broken");
  return [text.indexOf(start), text.indexOf(end) + end.length];
}

export function applyBlock(readme, generated, start = START, end = END) {
  const eol = readme.includes("\r\n") ? "\r\n" : "\n";
  const text = readme.replace(/\r\n/g, "\n");
  const [from, to] = markers(text, start, end);
  return (text.slice(0, from) + generated + text.slice(to)).replace(/\n/g, eol);
}

/** True when the two READMEs differ only inside the generated blocks. */
export function onlyBlockChanged(before, after) {
  const outside = (readme) => {
    let text = readme.replace(/\r\n/g, "\n");
    for (const [start, end] of [[START, END], [BADGES_START, BADGES_END]]) {
      const [from, to] = markers(text, start, end);
      text = text.slice(0, from) + text.slice(to);
    }
    return text;
  };
  return outside(before) === outside(after);
}

function parse(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, "")] = argv[i + 1];
  return options;
}

function main() {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "guard") {
    const { before, after } = parse(rest);
    if (!onlyBlockChanged(readFileSync(before, "utf8"), readFileSync(after, "utf8"))) {
      throw new Error("README changed outside the session-analytics block");
    }
    return;
  }
  const options = parse(process.argv.slice(2));
  const readmePath = options.readme ?? "README.md";
  const data = JSON.parse(readFileSync(options.data ?? "profile/session-analytics.json", "utf8"));
  const readme = readFileSync(readmePath, "utf8");
  const next = applyBlock(applyBlock(readme, block(data)), badges(data), BADGES_START, BADGES_END);
  const changed = next !== readme;
  if (changed) writeFileSync(readmePath, next);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  console.log(`session-analytics: README ${changed ? "updated" : "unchanged"}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error(`session-analytics: ${error.message}`);
    process.exit(1);
  }
}
