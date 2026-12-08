import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRow, pickRank, rankRow } from "./git-ranker.mjs";

const body = {
  result: "SUCCESS",
  data: { username: "u", email: "someone@example.com", tier: "DIAMOND", totalScore: 10546, ranking: 43, percentile: 11.4666, updatedAt: "2026-12-08T17:10:24" },
};
const readme = "# T\n\n| Name | Value | Source |\n|---|---|---|\n| Git Ranker | Emerald tier, score 8,714 | old |\n| Other | x | y |\n";

test("keeps only the ranking fields, never the email", () => {
  const rank = pickRank(body);
  assert.deepEqual(Object.keys(rank).sort(), ["percentile", "ranking", "tier", "totalScore", "updatedAt"]);
  assert.ok(!JSON.stringify(rank).includes("@"));
});

test("rejects an error response", () => {
  assert.throws(() => pickRank({ result: "ERROR", error: { type: "UNAUTHORIZED" } }), /UNAUTHORIZED/);
});

test("formats the row", () => {
  assert.equal(rankRow("u", pickRank(body), "2026-12-08"),
    "| Git Ranker | Diamond tier, score 10,546, top 11.47% (rank #43) | [Git Ranker](https://www.git-ranker.com/users/u) API, read 2026-12-08 (live badge at the top) |");
});

test("replaces only the Git Ranker row", () => {
  const next = applyRow(readme, rankRow("u", pickRank(body), "2026-12-08"));
  assert.ok(next.includes("Diamond tier") && next.includes("| Other | x | y |") && !next.includes("Emerald"));
});

test("a newer date alone changes nothing", () => {
  const once = applyRow(readme, rankRow("u", pickRank(body), "2026-12-08"));
  assert.equal(applyRow(once, rankRow("u", pickRank(body), "2026-12-09")), once);
});

test("refuses a README without exactly one row", () => {
  assert.throws(() => applyRow("# none\n", "| Git Ranker | x | y |"), /found 0/);
});
