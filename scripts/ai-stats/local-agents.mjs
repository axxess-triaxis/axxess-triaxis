// Counts local AI agent sessions (Claude Code and Codex) and writes only aggregate numbers. No dependencies; Node 20+.
//
//   node scripts/ai-stats/local-agents.mjs [--out profile/agents-local.json] [--dry-run true] [--home DIR]
//
// Reads only the "timestamp" fields of ~/.claude/projects/*/*.jsonl and ~/.codex/sessions/**/*.jsonl. No prompt,
// message, path or project name leaves the machine: the output holds counts, period keys (dates) and tool totals.
// Commit the output file to the profile repository; the ai-stats workflow shows it for 14 days.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { maxPerPeriod } from "./detectors.mjs";

const GAP_MS = 30 * 60_000; // a pause longer than this ends an active stretch
const TIMESTAMP = /"timestamp"\s*:\s*"(\d{4}-\d{2}-\d{2}T[^"]+)"/g;

function jsonlFiles(dir, recursive) {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(full);
    else if (entry.isDirectory() && recursive) files.push(...jsonlFiles(full, true));
  }
  return files;
}

/** Active stretches of one session: [start, end] in ms, split at pauses longer than GAP_MS. */
export function segments(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const result = [];
  for (const time of sorted) {
    const last = result.at(-1);
    if (last && time - last[1] <= GAP_MS) last[1] = time;
    else result.push([time, time]);
  }
  return result;
}

/** Highest number of sessions active at the same moment. */
export function maxConcurrent(intervals) {
  const events = intervals.flatMap(([start, end]) => [[start, 1], [end + 1, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let best = { count: 0, at: null };
  for (const [time, delta] of events) {
    current += delta;
    if (current > best.count) best = { count: current, at: new Date(time).toISOString().slice(0, 10) };
  }
  return best;
}

export function summarize(sessions, now = new Date()) {
  const intervals = [];
  const items = [];
  const tools = {};
  for (const session of sessions) {
    if (!session.times.length) continue;
    tools[session.tool] = (tools[session.tool] ?? 0) + 1;
    const segs = segments(session.times);
    intervals.push(...segs);
    // One item per active stretch, keyed by session, so a session counts once per day, week and month.
    for (const [start] of segs) items.push({ at: new Date(start).toISOString(), key: session.id });
  }
  return {
    generatedAt: now.toISOString(),
    sessions: Object.values(tools).reduce((a, b) => a + b, 0),
    tools,
    max: { distinct: maxPerPeriod(items), concurrent: maxConcurrent(intervals) },
  };
}

function readSessions(home) {
  const sources = [
    ["Claude Code", join(home, ".claude", "projects"), false],
    ["Codex", join(home, ".codex", "sessions"), true],
  ];
  const sessions = [];
  let n = 0;
  for (const [tool, root, recursive] of sources) {
    // Claude Code keeps one file per session directly in each project folder; subagent files sit deeper and are left out.
    const files = recursive ? jsonlFiles(root, true) : (existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [])
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => jsonlFiles(join(root, entry.name), false));
    for (const file of files) {
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const times = [...text.matchAll(TIMESTAMP)].map((match) => Date.parse(match[1])).filter(Number.isFinite);
      sessions.push({ tool, id: `${tool}#${(n += 1)}`, times });
    }
  }
  return sessions;
}

function main(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, "")] = argv[i + 1];
  const summary = summarize(readSessions(options.home ?? homedir()));
  const text = `${JSON.stringify(summary, null, 2)}\n`;
  if (options["dry-run"]) {
    process.stdout.write(text);
    return;
  }
  const out = options.out ?? "profile/agents-local.json";
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  console.log(`[ai-stats] wrote ${out}: ${summary.sessions} sessions; commit it to the profile repository`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
