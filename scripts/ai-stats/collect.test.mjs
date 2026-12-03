import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkToken, git, hidePrivateNames, nextLink, redact, repoLabel } from "./collect.mjs";

test("cursor pagination follows rel=next", () => {
  const header =
    '<https://api.github.com/repos/o/r/dependabot/alerts?per_page=100&after=Y3Vyc29y>; rel="next", <https://api.github.com/repos/o/r/dependabot/alerts?per_page=100&before=YQ>; rel="prev"';
  assert.equal(nextLink(header), "https://api.github.com/repos/o/r/dependabot/alerts?per_page=100&after=Y3Vyc29y");
  assert.equal(nextLink('<https://x>; rel="prev"'), null);
  assert.equal(nextLink(null), null);
});

test("private repository names never reach the public JSON", () => {
  const result = {
    scannedRepos: ["public-app", "SecretLab"],
    errors: [{ repo: "me/SecretLab", error: "x" }],
    m: { files: ["SecretLab/docs/a.md"], urls: ["https://secretlab-ed6tpbso5.vercel.app", "https://secretlab.example.com"] },
  };
  const out = JSON.stringify(hidePrivateNames(result, ["SecretLab"]));
  assert.ok(!/secretlab/i.test(out), out);
  assert.ok(out.includes("public-app"));
  assert.ok(out.includes("me/(private repository)"));
  assert.ok(out.includes("https://(private repository)-ed6tpbso5.vercel.app"));
});

test("a token GitHub rejects is dropped, so the run continues with public data", async () => {
  const previous = { token: process.env.GITHUB_TOKEN, fetch: globalThis.fetch };
  try {
    process.env.GITHUB_TOKEN = TOKEN;
    globalThis.fetch = async () => new Response("{}", { status: 401 });
    assert.equal(await checkToken(), "rejected");
    assert.equal(process.env.GITHUB_TOKEN, "");
    process.env.GITHUB_TOKEN = TOKEN;
    globalThis.fetch = async () => new Response("{}", { status: 200 });
    assert.equal(await checkToken(), "valid");
    assert.equal(process.env.GITHUB_TOKEN, TOKEN);
    delete process.env.GITHUB_TOKEN;
    assert.equal(await checkToken(), "none");
  } finally {
    globalThis.fetch = previous.fetch;
    if (previous.token === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previous.token;
  }
});

const TOKEN = "ghp_regressionTestToken0123456789abcdef";
const forms = [TOKEN, Buffer.from(`x-access-token:${TOKEN}`).toString("base64")];

test("a failing git command never puts the token, or its base64, in the error", () => {
  const previous = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = TOKEN;
  const dir = mkdtempSync(join(tmpdir(), "ai-stats-leak-"));
  try {
    assert.throws(
      () => git(["clone", "--quiet", "https://127.0.0.1:9/none.git", join(dir, "x")]),
      (error) => {
        for (const form of forms) assert.ok(!String(error.message).includes(form), "token leaked into error.message");
        for (const form of forms) assert.ok(!String(error.stack).includes(form), "token leaked into error.stack");
        assert.match(error.message, /^git clone failed/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previous;
  }
});

test("redact removes tokens, their base64 and basic auth headers", () => {
  const previous = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = TOKEN;
  try {
    const text = `a ${forms[0]} b ${forms[1]} c Authorization: Basic Zm9vOmJhcg== d gho_abcdefghijklmnopqrstuvwxyz0123456789 e`;
    const out = redact(text);
    for (const form of forms) assert.ok(!out.includes(form));
    assert.ok(!out.includes("Zm9vOmJhcg=="));
    assert.ok(!out.includes("gho_abcdefghijklmnopqrstuvwxyz0123456789"));
  } finally {
    if (previous === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previous;
  }
});

test("review round 3: private names are replaced in data values only, never in keys or structural fields", () => {
  const result = {
    tokenStatus: "valid",
    metrics: {
      stack: { status: "ok", value: ["stack"], items: ["stack/README.md"], unit: "%" },
      loc: { status: "ok", value: 1, best: { period: "2026-W49", count: 2 } },
    },
  };
  const out = hidePrivateNames(result, ["stack", "ok", "valid", "2026-W49"]);
  assert.deepEqual(Object.keys(out.metrics), ["stack", "loc"], "keys kept");
  assert.equal(out.metrics.loc.status, "ok", "structural field kept");
  assert.equal(out.tokenStatus, "valid", "structural field kept");
  assert.equal(out.metrics.loc.best.period, "2026-W49", "structural field kept");
  assert.deepEqual(out.metrics.stack.value, ["(private repository)"]);
  assert.deepEqual(out.metrics.stack.items, ["(private repository)/README.md"]);
});

test("review round 3: log lines never carry a private repository name", () => {
  assert.equal(repoLabel({ full_name: "me/secret", private: true }), "(private repository)");
  assert.equal(repoLabel({ full_name: "me/open", private: false }), "me/open");
});
