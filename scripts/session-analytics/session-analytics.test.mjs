import assert from "node:assert/strict";
import { test } from "node:test";
import { parseYonk, summarise } from "./collect.mjs";
import { END, START, applyBlock, block, onlyBlockChanged } from "./render.mjs";

const YONK = `==========
USAGE PROFILE  (122 sessions under /home/me/.claude/projects)
==========
  OUT (generated)    :      33,991,784 tok
  IN  fresh (full $) :         889,065 tok
  IN  cache-read     :  17,722,939,467 tok   <- standing context, replayed
  IN  cache-write    :     306,998,280 tok
  BLOAT (read/fresh) :         19934.4x
  EST. SPEND         :      ~$9,373.43   (some models default-priced)
`;

const CC = {
  stats: { stats: { totalMessages: 1000, firstSessionDate: "2026-07-26T11:14:12.349Z" }, computed: { sessionCount: 122, totalToolCalls: 500, activeDays: 49 } },
  costs: {
    total_cost: 11151.2,
    models: [
      { model: "claude-opus-5-5", output_tokens: 10, estimated_cost: 9370.9 },
      { model: "claude-haiku", output_tokens: 1, estimated_cost: 0.2 },
    ],
    by_project: [{ slug: "C:\\secret\\private-repo", display_name: "private-repo", estimated_cost: 5 }],
  },
  tools: {
    tools: [{ name: "Bash", total_calls: 300 }, { name: "mcp__ccd_turn__update_plan", total_calls: 200 }, { name: "Edit", total_calls: 100 }],
    feature_adoption: { task_agents: { pct: 0.459 }, mcp: { pct: 0.844 }, plan_mode: { pct: 0.115 } },
  },
  insights: { cache_hit_rate: 0.9996, insights: [{ id: "compaction-thrash", affected_sessions: 25 }] },
  activity: { streaks: { longest: 6 } },
  digest7: { sessions: 14, total_cost: 1613.4, cache_hit_rate: 0.9999 },
  digest30: { sessions: 70, total_cost: 4090.6, cache_hit_rate: 0.99967 },
};

test("parseYonk reads the totals block", () => {
  assert.deepEqual(parseYonk(YONK), {
    sessions: 122, outputTokens: 33991784, freshInputTokens: 889065, cacheReadTokens: 17722939467, cacheWriteTokens: 306998280, spendUsd: 9373.43,
  });
  assert.throws(() => parseYonk("nothing here"), /session count/);
});

test("summarise keeps aggregates only and labels costs", () => {
  const s = summarise(CC, parseYonk(YONK));
  const text = JSON.stringify(s);
  assert.ok(!text.includes("private-repo") && !text.includes("secret"), "no project names or paths");
  assert.ok(!text.includes("mcp__"), "no MCP tool names");
  assert.equal(s.sessions.value, 122);
  assert.equal(s.compactedSessionsPct.value, 35.7);
  assert.equal(s.cacheHitRatePct.value, 99.97);
  assert.deepEqual(s.models.value, [{ model: "claude-opus-5-5", outputTokens: 10, costUsd: 9371 }]);
  assert.match(s.costTotalUsd.source, /API-equivalent/);
  for (const [key, entry] of Object.entries(s)) assert.ok(entry.source, `${key} has a source`);
});

const DATA = { generatedAt: "2026-12-10T16:00:00.000Z", values: summarise(CC, parseYonk(YONK)) };

test("block renders the numbers and the API-equivalent caveat", () => {
  const text = block(DATA, new Date("2026-12-11T00:00:00Z"));
  assert.ok(text.startsWith(START) && text.endsWith(END));
  assert.match(text, /\*\*122\*\*/);
  assert.match(text, /\*\*\$11,151\*\* all time/);
  assert.doesNotMatch(text, /second analyzer/);
  assert.match(text, /Opus 5\.5 \$9,371/);
  assert.match(text, /API-equivalent at list prices/);
  assert.doesNotMatch(text, /Not refreshed/);
});

test("block flags stale data", () => {
  assert.match(block(DATA, new Date("2026-12-20T00:00:00Z")), /Not refreshed for 9 days/);
});

test("applyBlock replaces only the marked block and keeps CRLF", () => {
  const readme = `# Me\r\n\r\n${START}\r\nold\r\n${END}\r\n\r\n## After\r\n`;
  const next = applyBlock(readme, block(DATA));
  assert.ok(next.startsWith("# Me\r\n\r\n") && next.endsWith(`${END}\r\n\r\n## After\r\n`));
  assert.ok(!next.includes("old"));
  assert.ok(onlyBlockChanged(readme, next));
  assert.ok(!onlyBlockChanged(readme, next.replace("## After", "## Changed")));
  assert.throws(() => applyBlock("no markers", "x"), /markers are broken/);
});
