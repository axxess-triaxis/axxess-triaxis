import assert from "node:assert/strict";
import { test } from "node:test";
import { maxConcurrent, segments, summarize } from "./local-agents.mjs";
import { badge, badgeSpecs, card, compact, escapeXml } from "./render.mjs";

const ok = (value, extra = {}) => ({ status: "ok", value, source: "test", ...extra });
const data = {
  owner: "someone",
  generatedAt: "2026-12-03T17:45:00.000Z",
  scannedRepos: ["a", "b"],
  metrics: {
    loc: ok(123456),
    testCases: ok(2500),
    testFiles: ok(300),
    apiCallsLangsmith: { status: "not_tracked", value: null, reason: "no key" },
    apiCallsPosthog: { status: "unavailable", value: null, error: "PostHog 500" },
    codingHours: { status: "not_tracked", value: null },
    agentFrameworks: ok(["LangGraph", "MCP", "A", "B", "C"]),
    vectorStores: ok([]),
  },
};

test("compact numbers and XML escaping", () => {
  assert.equal(compact(999), "999");
  assert.equal(compact(12345), "12.3k");
  assert.equal(compact(123456), "123k");
  assert.equal(compact(1_234_567), "1.2M");
  assert.equal(escapeXml(`<a & "b">`), "&lt;a &amp; &quot;b&quot;&gt;");
});

test("badges never show a number for a missing source", () => {
  const specs = Object.fromEntries(badgeSpecs(data).map(([id, , message, status]) => [id, { message, status }]));
  assert.deepEqual(specs.loc, { message: "123k code", status: "ok" });
  assert.equal(specs.tests.message, "2,500 cases / 300 files");
  assert.deepEqual(specs["api-calls"], { message: "unavailable", status: "unavailable" });
  assert.equal(specs["coding-hours"].message, "not tracked");
  assert.equal(specs["agent-frameworks"].message, "LangGraph, MCP, A, B +1");
  assert.equal(specs["vector-stores"].message, "none detected");
  assert.equal(specs.months.message, "not tracked", "absent metric is not tracked");
});

test("badge and card are well-formed SVG", () => {
  const svg = badge("lines of code", "123k");
  assert.match(svg, /^<svg [^>]*width="\d+" height="20"/);
  assert.match(svg, /aria-label="lines of code: 123k"/);
  for (const theme of ["light", "dark"]) {
    const out = card(data, theme);
    assert.match(out, /^<svg /);
    assert.match(out, /<\/svg>\n$/);
    assert.ok(out.includes("generated 2026-12-03 17:45 UTC"));
    assert.ok(!out.includes("undefined") && !out.includes("NaN"));
  }
});

test("local agents: segments, concurrency and counts only", () => {
  const t = (iso) => Date.parse(iso);
  assert.deepEqual(segments([t("2026-12-01T10:00:00Z"), t("2026-12-01T10:20:00Z"), t("2026-12-01T12:00:00Z")]).length, 2);
  assert.deepEqual(maxConcurrent([[1, 10], [5, 15], [11, 20], [30, 40]]), { count: 2, at: "1970-01-01" });
  const summary = summarize(
    [
      { tool: "Claude Code", id: "c1", times: [t("2026-12-01T10:00:00Z"), t("2026-12-01T10:10:00Z")] },
      { tool: "Claude Code", id: "c2", times: [t("2026-12-01T10:05:00Z")] },
      { tool: "Codex", id: "x1", times: [t("2026-12-02T10:05:00Z")] },
      { tool: "Codex", id: "x2", times: [] },
    ],
    new Date("2026-12-03T00:00:00Z"),
  );
  assert.equal(summary.sessions, 3);
  assert.deepEqual(summary.tools, { "Claude Code": 2, Codex: 1 });
  assert.equal(summary.max.concurrent.count, 2);
  assert.equal(summary.max.distinct.day.count, 2);
  assert.equal(summary.max.distinct.week.count, 3);
  assert.deepEqual(Object.keys(summary).sort((a, b) => a.localeCompare(b)), ["generatedAt", "max", "sessions", "tools"]);
});

test("review round 3: a metric with failed API calls says partial, not a clean number", () => {
  const partial = { ...data, metrics: { ...data.metrics, appsGithubReleases: { status: "ok", value: 1, releases: 2, partial: ["a"] }, ciSuccessRate30d: { status: "ok", value: 90, partial: [] } } };
  const specs = Object.fromEntries(badgeSpecs(partial).map(([id, , message]) => [id, message]));
  assert.equal(specs["apps-github"], "1 repos / 2 releases (partial)");
  assert.equal(specs.ci, "90%");
});

test("review round 4: API calls badge shows a failed source instead of hiding it", () => {
  const mixed = { ...data, metrics: { ...data.metrics, apiCallsLangsmith: { status: "ok", value: 1200 }, apiCallsPosthog: { status: "unavailable", value: null } } };
  const spec = badgeSpecs(mixed).find(([id]) => id === "api-calls");
  assert.equal(spec[2], "1,200 LLM (partial)");
});

test("founder 2026-12-05: LOC and size badges show code next to the larger total", () => {
  const both = { ...data, metrics: { ...data.metrics, loc: ok(164705, { withDocs: 262000 }), codebaseMb: ok(8.7, { repoDiskMb: 123.6 }) } };
  const specs = Object.fromEntries(badgeSpecs(both).map(([id, , message]) => [id, message]));
  assert.equal(specs.loc, "165k code · 262k with docs");
  assert.equal(specs["codebase-size"], "8.7 MB code · 123.6 MB on GitHub");
  const bare = Object.fromEntries(badgeSpecs({ ...data, metrics: { ...data.metrics, codebaseMb: ok(8.7) } }).map(([id, , message]) => [id, message]));
  assert.equal(bare.loc, "123k code", "no docs total: code only, never a guess");
  assert.equal(bare["codebase-size"], "8.7 MB code");
});
