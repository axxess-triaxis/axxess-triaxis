// Collects aggregate Claude Code session analytics on the machine where the sessions run. No npm dependencies; Node 20+.
//
//   node scripts/session-analytics/collect.mjs [--out profile/session-analytics.json]
//        [--tools ~/.claude/tools/session-analyzers] [--projects ~/.claude/projects] [--python python]
//
// Runs two pinned, reviewed analyzers locally (see ~/.claude/tools/session-analyzers/VERSIONS.md):
//   cc-lens 0.4.1  - its Next.js server on 127.0.0.1 only; this script reads its JSON API and stops it
//   yonk-labs/claude-session-analyzer - token totals from its text report (its spend default-prices models it does
//   not know, such as Sonnet 5, so it is kept in the JSON for comparison but not shown)
// cc-lens /api/costs covers the last 90 days unless asked for range=all; the all-time figure is the one used.
// Only aggregates leave this script: no project names, paths, session ids, prompts or tool arguments.
// Every value carries its source. Costs are API-equivalent at list prices, not what a subscription bills.
// Exits non-zero without writing when either analyzer fails, so a stale file is never overwritten by a partial one.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const CC_LENS = "cc-lens 0.4.1 (local API)";
const YONK = "yonk-labs/claude-session-analyzer@4ee2672";

const round = (n, digits = 0) => Number(n.toFixed(digits));
const value = (v, source, extra = {}) => ({ value: v, source, ...extra });

/** Parse the totals block of yonk's text report. */
export function parseYonk(text) {
  const num = (label) => {
    const match = text.match(new RegExp(`${label}\\s*:\\s*~?\\$?([\\d,.]+)`));
    if (!match) throw new Error(`yonk report has no "${label}" line`);
    return Number(match[1].replace(/,/g, ""));
  };
  const sessions = text.match(/USAGE PROFILE\s+\((\d+) sessions/);
  if (!sessions) throw new Error("yonk report has no session count");
  return {
    sessions: Number(sessions[1]),
    outputTokens: num("OUT \\(generated\\)"),
    freshInputTokens: num("IN  fresh \\(full \\$\\)"),
    cacheReadTokens: num("IN  cache-read"),
    cacheWriteTokens: num("IN  cache-write"),
    spendUsd: num("EST\\. SPEND"),
  };
}

/** Keep only aggregate, non-identifying numbers from cc-lens API responses. */
export function summarise({ stats, costs, tools, insights, activity, digest7, digest30 }, yonk) {
  const c = stats.computed;
  const pct = (part, whole) => (whole ? round((100 * part) / whole, 1) : 0);
  const compaction = insights.insights?.find((i) => i.id === "compaction-thrash");
  const adoption = tools.feature_adoption ?? {};
  const topTools = (tools.tools ?? [])
    .filter((t) => !t.name.startsWith("mcp__"))
    .slice(0, 5)
    .map((t) => ({ name: t.name, calls: t.total_calls }));
  const models = (costs.models ?? [])
    .filter((m) => m.estimated_cost >= 1)
    .map((m) => ({ model: m.model, outputTokens: m.output_tokens, costUsd: round(m.estimated_cost) }));
  return {
    sessions: value(c.sessionCount, CC_LENS),
    messages: value(stats.stats.totalMessages, CC_LENS),
    toolCalls: value(c.totalToolCalls, CC_LENS),
    activeDays: value(c.activeDays, CC_LENS),
    firstSession: value(stats.stats.firstSessionDate?.slice(0, 10) ?? null, CC_LENS),
    longestStreakDays: value(activity.streaks?.longest ?? null, CC_LENS),
    sessionsLast7Days: value(digest7.sessions, CC_LENS),
    sessionsLast30Days: value(digest30.sessions, CC_LENS),
    cacheHitRatePct: value(round(100 * (digest30.cache_hit_rate ?? insights.cache_hit_rate), 2), CC_LENS),
    compactedSessionsPct: value(
      compaction ? pct(compaction.affected_sessions, digest30.sessions) : 0,
      `${CC_LENS}, last 30 days`,
    ),
    subagentSessionsPct: value(round(100 * (adoption.task_agents?.pct ?? 0), 1), CC_LENS),
    mcpSessionsPct: value(round(100 * (adoption.mcp?.pct ?? 0), 1), CC_LENS),
    planModeSessionsPct: value(round(100 * (adoption.plan_mode?.pct ?? 0), 1), CC_LENS),
    topTools: value(topTools, CC_LENS),
    models: value(models, `${CC_LENS} /api/costs?range=all, API-equivalent at list prices`),
    costTotalUsd: value(round(costs.total_cost), `${CC_LENS} /api/costs?range=all, API-equivalent at list prices`),
    costLast7DaysUsd: value(round(digest7.total_cost), `${CC_LENS}, API-equivalent at list prices`),
    costLast30DaysUsd: value(round(digest30.total_cost), `${CC_LENS}, API-equivalent at list prices`),
    costAltEstimateUsd: value(round(yonk.spendUsd), `${YONK}, API-equivalent; prices models it does not know (e.g. Sonnet 5) at a default, so not comparable`),
    outputTokens: value(yonk.outputTokens, YONK),
    cacheReadTokens: value(yonk.cacheReadTokens, YONK),
    freshInputTokens: value(yonk.freshInputTokens, YONK),
  };
}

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
  const base = `http://127.0.0.1:${port}/api`;
  const get = async (path) => {
    const response = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok) throw new Error(`cc-lens /api/${path} returned ${response.status}`);
    return response.json();
  };
  try {
    for (let i = 0; ; i++) {
      try {
        await fetch(`${base}/usage`, { signal: AbortSignal.timeout(5_000) });
        break;
      } catch {
        if (i > 60) throw new Error("cc-lens server did not start");
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
    const [stats, costs, tools, insights, activity, digest7, digest30] = [
      await get("stats"), await get("costs?range=all"), await get("tools"), await get("insights"), await get("activity"),
      await get("digest?days=7&scope=local"), await get("digest?days=30&scope=local"),
    ];
    return { stats, costs, tools, insights, activity, digest7, digest30 };
  } finally {
    child.kill();
  }
}

function readYonk(dir, projects, python) {
  const code = "import sys; sys.path.insert(0, sys.argv[1]); from csa.cli import main; sys.argv = ['csa', sys.argv[2], '--top', '1']; main()";
  const run = spawnSync(python, ["-I", "-c", code, dir, projects], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`yonk analyzer failed: ${(run.stderr || "").slice(-400)}`);
  return parseYonk(run.stdout);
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
  const yonk = readYonk(join(tools, "yonk-csa"), projects, options.python ?? "python");
  const data = { generatedAt: new Date().toISOString(), note: "Aggregates only. Costs are API-equivalent at list prices, not subscription billing.", values: summarise(ccLens, yonk) };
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
