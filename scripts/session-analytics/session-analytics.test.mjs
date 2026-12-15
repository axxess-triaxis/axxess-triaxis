import assert from "node:assert/strict";
import { test } from "node:test";
import { summarise } from "./collect.mjs";
import { BADGES_END, BADGES_START, END, START, applyBlock, badges, block, onlyBlockChanged } from "./render.mjs";
import { addLine, costOf, newState, totals } from "./tokens.mjs";

const NOW = Date.parse("2026-12-15T00:00:00Z");
const line = ({ id, req, model = "claude-opus-5-5", ts = "2026-12-14T10:00:00Z", usage }) =>
  JSON.stringify({ type: "assistant", requestId: req, timestamp: ts, message: { id, model, usage } });
const U = { input_tokens: 10, output_tokens: 1_000_000, cache_read_input_tokens: 2_000_000, cache_creation_input_tokens: 300, cache_creation: { ephemeral_1h_input_tokens: 100 } };

test("addLine counts each response once and splits cache-write tiers", () => {
  const state = newState();
  addLine(state, line({ id: "m1", req: "r1", usage: U }), NOW);
  addLine(state, line({ id: "m1", req: "r1", usage: U }), NOW); // the same response written on a second line
  addLine(state, line({ id: "m2", req: "r2", usage: U, ts: "2026-10-01T00:00:00Z" }), NOW);
  addLine(state, JSON.stringify({ type: "user", message: { usage: U } }), NOW);
  addLine(state, "not json with \"usage\"", NOW);
  addLine(state, line({ id: "m3", req: "r3", model: "<synthetic>", usage: U }), NOW);
  const t = state.models["claude-opus-5-5"];
  assert.deepEqual(t, { responses: 2, input: 20, output: 2_000_000, cacheRead: 4_000_000, write5m: 400, write1h: 200 });
  assert.equal(state.last30["claude-opus-5-5"].responses, 1);
  assert.equal(state.last7["claude-opus-5-5"].responses, 1);
  assert.equal(state.models["<synthetic>"], undefined);
});

test("addLine keeps the highest output count when a response's first line is partial", () => {
  const state = newState();
  const at = (output_tokens) => addLine(state, line({ id: "m1", req: "r1", usage: { ...U, output_tokens } }), NOW);
  at(5);
  at(700);
  at(700);
  at(300); // a lower count never reduces the total
  const expected = { responses: 1, input: 10, output: 700, cacheRead: 2_000_000, write5m: 200, write1h: 100 };
  for (const period of [state.models, state.last30, state.last7]) assert.deepEqual(period["claude-opus-5-5"], expected);
});

test("costOf uses list prices and leaves unknown models unpriced", () => {
  const t = { input: 1e6, output: 1e6, cacheRead: 1e6, write5m: 1e6, write1h: 1e6 };
  assert.equal(costOf("claude-opus-5-5", t), 4 + 20 + 0.2 + 5 + 8);
  assert.equal(costOf("claude-sonnet-5", t), 2 + 10 + 0.2 + 2.5 + 4);
  assert.equal(costOf("some-future-model", t), null);
  const all = totals({ "claude-sonnet-5": { responses: 1, ...t }, "some-future-model": { responses: 1, ...t } });
  assert.equal(all.output, 2e6);
  assert.deepEqual(all.unpriced, ["some-future-model"]);
});

const CC = {
  stats: { stats: { firstSessionDate: "2026-07-26T11:14:12.349Z" }, computed: { sessionCount: 122, totalToolCalls: 500, activeDays: 49 } },
  tools: {
    tools: [{ name: "Bash", total_calls: 300 }, { name: "mcp__ccd_turn__update_plan", total_calls: 200 }, { name: "Edit", total_calls: 100 }],
    feature_adoption: { task_agents: { pct: 0.459 }, mcp: { pct: 0.844 }, plan_mode: { pct: 0.115 } },
  },
  insights: { insights: [{ id: "compaction-thrash", affected_sessions: 25 }] },
  activity: { streaks: { longest: 6 } },
  digest7: { sessions: 14 },
  digest30: { sessions: 70 },
};

function usage() {
  const state = newState();
  addLine(state, line({ id: "a", req: "1", usage: U }), NOW);
  addLine(state, line({ id: "b", req: "2", model: "claude-sonnet-5", usage: U, ts: "2026-09-01T00:00:00Z" }), NOW);
  return state;
}

test("summarise keeps aggregates only, with sources, and prices from the transcripts", () => {
  const s = summarise(CC, usage());
  assert.ok(!JSON.stringify(s).includes("mcp__"), "no MCP tool names");
  assert.equal(s.sessions.value, 122);
  assert.equal(s.compactedSessionsPct.value, 35.7);
  assert.equal(s.apiResponses.value, 2);
  assert.equal(s.outputTokens.value, 2_000_000);
  assert.equal(s.cacheWriteTokens.value, 600);
  assert.equal(s.costTotalUsd.value, Math.round(costOf("claude-opus-5-5", usage().models["claude-opus-5-5"]) + costOf("claude-sonnet-5", usage().models["claude-sonnet-5"])));
  assert.equal(s.costLast7DaysUsd.value, 20); // only the Opus response is recent: 1M output at $20 + small reads
  assert.deepEqual(s.models.value.map((m) => m.model), ["claude-opus-5-5", "claude-sonnet-5"]);
  assert.match(s.costTotalUsd.source, /list prices/);
  for (const [key, entry] of Object.entries(s)) assert.ok(entry.source, `${key} has a source`);
});

const DATA = { generatedAt: "2026-12-14T16:00:00.000Z", values: summarise(CC, usage()) };

test("block renders tokens, costs and the caveats", () => {
  const text = block(DATA, new Date("2026-12-15T00:00:00Z"));
  assert.ok(text.startsWith(START) && text.endsWith(END));
  assert.match(text, /\*\*122\*\*/);
  assert.match(text, /\*\*2\.0M\*\* generated/);
  assert.match(text, /each API response once/);
  assert.match(text, /API-equivalent at Anthropic list prices/);
  assert.match(text, /Opus 5\.5 \$/);
  assert.doesNotMatch(text, /Not refreshed/);
});

test("block flags stale data", () => {
  assert.match(block(DATA, new Date("2026-12-24T00:00:00Z")), /Not refreshed for 9 days/);
});

test("badges render shields that link to the section", () => {
  const text = badges(DATA);
  assert.ok(text.startsWith(BADGES_START) && text.endsWith(BADGES_END));
  assert.match(text, /Claude%20Code-122%20sessions-D97757/);
  assert.match(text, /API--equivalent%20cost-/);
  assert.equal(text.match(/href="#claude-code-measured"/g).length, 6);
});

test("applyBlock replaces only the marked block and keeps CRLF", () => {
  const readme = `# Me\r\n${BADGES_START}\r\n${BADGES_END}\r\n\r\n${START}\r\nold\r\n${END}\r\n\r\n## After\r\n`;
  const next = applyBlock(readme, block(DATA));
  assert.ok(next.startsWith(`# Me\r\n${BADGES_START}`) && next.endsWith(`${END}\r\n\r\n## After\r\n`));
  const both = applyBlock(next, badges(DATA), BADGES_START, BADGES_END);
  assert.ok(onlyBlockChanged(readme, both));
  assert.ok(!next.includes("old"));
  assert.ok(onlyBlockChanged(readme, next));
  assert.ok(!onlyBlockChanged(readme, next.replace("## After", "## Changed")));
  assert.throws(() => applyBlock("no markers", "x"), /markers are broken/);
});
