// Collects aggregate Claude Code session analytics on the machine where the sessions run. No npm dependencies; Node 20+.
//
//   node scripts/session-analytics/collect.mjs [--out profile/session-analytics.json]
//        [--tools ~/.claude/tools/session-analyzers] [--projects ~/.claude/projects]
//
// Two sources, both local:
//   tokens.mjs  - token usage and API-equivalent cost read straight from the transcripts, each API response counted
//                 once (Claude Code repeats a response's usage on every line it writes), priced at list prices
//   cc-lens 0.4.1 (pinned, reviewed; see ~/.claude/tools/session-analyzers/VERSIONS.md) - sessions, active days,
//                 tool calls and feature adoption from its JSON API; its server listens on 127.0.0.1 only and is
//                 stopped afterwards. Its token and cost figures are not used: it counts every repeated line and
//                 prices models it does not know at Opus 4 rates.
// Only aggregates leave this script: no project names, paths, session ids, prompts or tool arguments.
// Every value carries its source. Costs are API-equivalent at list prices, not what a subscription bills.
// Exits non-zero without writing when a source fails, so a stale file is never overwritten by a partial one.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PRICE_SOURCE, costOf, countTokens, totals } from "./tokens.mjs";

const CC_LENS = "cc-lens 0.4.1 (local API)";
const TRANSCRIPTS = "local transcripts (scripts/session-analytics/tokens.mjs), each API response counted once";
const PRICED = `${TRANSCRIPTS}; ${PRICE_SOURCE}`;

const round = (n, digits = 0) => Number(n.toFixed(digits));
const value = (v, source, extra = {}) => ({ value: v, source, ...extra });

/** Keep only aggregate, non-identifying numbers from cc-lens and the transcript token count. */
export function summarise({ stats, tools, insights, activity, digest7, digest30 }, usage) {
  const c = stats.computed;
  const pct = (part, whole) => (whole ? round((100 * part) / whole, 1) : 0);
  const compaction = insights.insights?.find((i) => i.id === "compaction-thrash");
  const adoption = tools.feature_adoption ?? {};
  const topTools = (tools.tools ?? [])
    .filter((t) => !t.name.startsWith("mcp__"))
    .slice(0, 5)
    .map((t) => ({ name: t.name, calls: t.total_calls }));
  const all = totals(usage.models);
  const last30 = totals(usage.last30);
  const last7 = totals(usage.last7);
  const models = Object.entries(usage.models)
    .map(([model, t]) => ({ model, responses: t.responses, outputTokens: t.output, costUsd: costOf(model, t) }))
    .filter((m) => m.costUsd !== null && m.costUsd >= 1)
    .sort((a, b) => b.costUsd - a.costUsd)
    .map((m) => ({ ...m, costUsd: round(m.costUsd) }));
  const cacheWrite = all.write5m + all.write1h;
  const contextIn = all.input + all.cacheRead + cacheWrite;
  return {
    sessions: value(c.sessionCount, CC_LENS),
    activeDays: value(c.activeDays, CC_LENS),
    firstSession: value(stats.stats.firstSessionDate?.slice(0, 10) ?? null, CC_LENS),
    longestStreakDays: value(activity.streaks?.longest ?? null, CC_LENS),
    sessionsLast7Days: value(digest7.sessions, CC_LENS),
    sessionsLast30Days: value(digest30.sessions, CC_LENS),
    toolCalls: value(c.totalToolCalls, CC_LENS),
    topTools: value(topTools, CC_LENS),
    compactedSessionsPct: value(compaction ? pct(compaction.affected_sessions, digest30.sessions) : 0, `${CC_LENS}, last 30 days`),
    subagentSessionsPct: value(round(100 * (adoption.task_agents?.pct ?? 0), 1), CC_LENS),
    mcpSessionsPct: value(round(100 * (adoption.mcp?.pct ?? 0), 1), CC_LENS),
    planModeSessionsPct: value(round(100 * (adoption.plan_mode?.pct ?? 0), 1), CC_LENS),
    apiResponses: value(all.responses, TRANSCRIPTS),
    outputTokens: value(all.output, TRANSCRIPTS),
    freshInputTokens: value(all.input, TRANSCRIPTS),
    cacheReadTokens: value(all.cacheRead, TRANSCRIPTS),
    cacheWriteTokens: value(cacheWrite, TRANSCRIPTS),
    cacheReadSharePct: value(contextIn ? round((100 * all.cacheRead) / contextIn, 2) : 0, `${TRANSCRIPTS}; cache reads / all input tokens`),
    models: value(models, PRICED),
    costTotalUsd: value(round(all.cost), PRICED),
    costLast30DaysUsd: value(round(last30.cost), PRICED),
    costLast7DaysUsd: value(round(last7.cost), PRICED),
    unpricedModels: value(all.unpriced, `${TRANSCRIPTS}; models with no list price in tokens.mjs, tokens counted but not priced`),
  };
}

/** How long cc-lens may take to answer its first request: it reads every transcript, 30 s or more. Giving up early and asking again only adds to its work. */
const START_LIMIT_MS = 300_000;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function readCcLens(dir) {
  const serverJs = join(dir, ".next", "standalone", "server.js");
  if (!existsSync(serverJs)) throw new Error(`cc-lens build not found at ${serverJs}`);
  const port = await freePort();
  const child = spawn(process.execPath, [serverJs], {
    cwd: dirname(serverJs),
    env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1", NEXT_TELEMETRY_DISABLED: "1" },
    stdio: "ignore",
  });
  let exited = false;
  child.on("error", () => (exited = true));
  child.on("exit", () => (exited = true));
  const base = `http://127.0.0.1:${port}/api`;
  const get = async (path) => {
    const response = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok) throw new Error(`cc-lens /api/${path} returned ${response.status}`);
    return response.json();
  };
  try {
    const deadline = Date.now() + START_LIMIT_MS;
    for (;;) {
      try {
        await fetch(`${base}/usage`, { signal: AbortSignal.timeout(START_LIMIT_MS) });
        break;
      } catch {
        if (exited) throw new Error("cc-lens server exited before it answered");
        if (Date.now() > deadline) throw new Error("cc-lens server did not start");
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
    const [stats, tools, insights, activity, digest7, digest30] = [
      await get("stats"), await get("tools"), await get("insights"), await get("activity"),
      await get("digest?days=7&scope=local"), await get("digest?days=30&scope=local"),
    ];
    return { stats, tools, insights, activity, digest7, digest30 };
  } finally {
    child.kill();
  }
}

function parse(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`);
    options[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  return options;
}

async function main() {
  const options = parse(process.argv.slice(2));
  const tools = options.tools ?? join(homedir(), ".claude", "tools", "session-analyzers");
  const projects = options.projects ?? join(homedir(), ".claude", "projects");
  const out = options.out ?? "profile/session-analytics.json";
  const ccLens = await readCcLens(join(tools, "cc-lens"));
  const usage = await countTokens(projects);
  const data = {
    generatedAt: new Date().toISOString(),
    note: "Aggregates only. Costs are API-equivalent at list prices, not subscription billing.",
    values: summarise(ccLens, usage),
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`session-analytics: wrote ${out} (${data.values.sessions.value} sessions)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`session-analytics: ${error.message}`);
    process.exit(1);
  });
}
