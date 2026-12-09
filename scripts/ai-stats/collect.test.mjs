import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkToken, integrationInventory, parseAddedLog, copySummary, walkthroughEntries, git, githubSizeMb, securityScope, scanOrder, sizeEntries, storeIdsToCheck, hidePrivateNames, nextLink, redact, repoLabel } from "./collect.mjs";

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

// ---- review round 4 ----
import { ciMetric, gh, linkPages, maskText, setPrivateNames } from "./collect.mjs";

const withFetch = async (impl, fn) => {
  const previous = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = previous;
  }
};

test("review round 4: every log or error text masks private repository names, API paths included", () => {
  setPrivateNames(["Secret-Lab"]);
  try {
    assert.equal(maskText("GitHub 502 for /repos/me/secret-lab/releases"), "GitHub 502 for /repos/me/(private repository)/releases");
    assert.equal(maskText("clone me/open-app"), "clone me/open-app");
  } finally {
    setPrivateNames([]);
  }
});

test("review round 4: a rate-limited 403 is retried, not treated as 'not readable'", async () => {
  let calls = 0;
  const result = await withFetch(
    async () => {
      calls += 1;
      return calls === 1
        ? new Response("{}", { status: 403, headers: { "retry-after": "1" } })
        : new Response("[1,2]", { status: 200 });
    },
    () => gh("/repos/o/r/releases", { allow: [403, 404] }),
  );
  assert.deepEqual(result, [1, 2]);
  assert.equal(calls, 2);
});

test("a secondary rate limit 403 with only a body message is retried, not thrown (run 47883522482)", async () => {
  const { retryTiming } = await import("./collect.mjs");
  const previousWait = retryTiming.secondaryWaitMs;
  retryTiming.secondaryWaitMs = 10;
  let calls = 0;
  try {
    const result = await withFetch(
      async () => {
        calls += 1;
        return calls === 1
          ? new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), {
              status: 403,
              headers: { "x-ratelimit-remaining": "25" },
            })
          : new Response('{"items":[]}', { status: 200 });
      },
      () => gh("/search/issues?q=x"),
    );
    assert.deepEqual(result, { items: [] });
    assert.equal(calls, 2);
  } finally {
    retryTiming.secondaryWaitMs = previousWait;
  }
});

test("a plain 403 without a rate limit message is still 'not readable'", async () => {
  let calls = 0;
  const result = await withFetch(
    async () => {
      calls += 1;
      return new Response(JSON.stringify({ message: "Resource not accessible by integration" }), { status: 403 });
    },
    () => gh("/repos/o/r/releases", { allow: [403, 404] }),
  );
  assert.equal(result, null);
  assert.equal(calls, 1);
});

const withShortSecondaryWait = async (fn) => {
  const { retryTiming } = await import("./collect.mjs");
  const previousWait = retryTiming.secondaryWaitMs;
  retryTiming.secondaryWaitMs = 10;
  try {
    return await fn();
  } finally {
    retryTiming.secondaryWaitMs = previousWait;
  }
};

test("a 429 with no rate limit headers and an empty body is retried, even when 429 is allowed", async () => {
  let calls = 0;
  const result = await withShortSecondaryWait(() =>
    withFetch(
      async () => {
        calls += 1;
        return calls === 1 ? new Response("", { status: 429 }) : new Response("[1]", { status: 200 });
      },
      () => gh("/repos/o/r/releases", { allow: [403, 404, 429] }),
    ),
  );
  assert.deepEqual(result, [1]);
  assert.equal(calls, 2);
});

test("a 429 with only a body message is retried", async () => {
  let calls = 0;
  const result = await withShortSecondaryWait(() =>
    withFetch(
      async () => {
        calls += 1;
        return calls === 1
          ? new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 429 })
          : new Response('{"items":[]}', { status: 200 });
      },
      () => gh("/search/issues?q=x"),
    ),
  );
  assert.deepEqual(result, { items: [] });
  assert.equal(calls, 2);
});

test("a secondary rate limit that never clears throws after four attempts instead of returning null", async () => {
  let calls = 0;
  await withShortSecondaryWait(() =>
    assert.rejects(
      () =>
        withFetch(
          async () => {
            calls += 1;
            return new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), { status: 403 });
          },
          () => gh("/search/issues?q=x", { allow: [403] }),
        ),
      /GitHub 403 for \/search\/issues/,
    ),
  );
  assert.equal(calls, 4);
});

test("review round 4: paging that hits the cap with more pages left fails instead of truncating", async () => {
  const page = () => new Response("[1]", { status: 200, headers: { link: '<https://api.github.com/x?page=9>; rel="next"' } });
  await assert.rejects(() => withFetch(async () => page(), () => linkPages("/x", 2)), /page cap/);
});

test("review round 4: a 403 after successful pages is a failure, not a clean empty result", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withFetch(async () => {
        calls += 1;
        return calls === 1
          ? new Response("[1]", { status: 200, headers: { link: '<https://api.github.com/x?page=2>; rel="next"' } })
          : new Response("{}", { status: 403 });
      }, () => linkPages("/x")),
    /403/,
  );
});

test("review round 4: CI metric with failed run calls is unavailable or partial, never 'no runs'", () => {
  assert.equal(ciMetric({ success: 0, failure: 0 }, ["a"]).status, "unavailable");
  assert.equal(ciMetric({ success: 0, failure: 0 }, []).status, "not_tracked");
  const partial = ciMetric({ success: 9, failure: 1 }, ["a"]);
  assert.equal(partial.value, 90);
  assert.deepEqual(partial.partial, ["a"]);
});

test("founder 2026-12-06: GitHub size leaves out repositories that are mostly copies", () => {
  const entries = [
    { repo: { size: 2048 }, scan: { bytes: 900, duplicateBytes: 100 } },
    { repo: { size: 4096 }, scan: { bytes: 100, duplicateBytes: 900, duplicateFiles: 30 } },
    { repo: { size: 1024 }, scan: { bytes: 0, duplicateBytes: 0 } },
  ];
  assert.deepEqual(githubSizeMb(entries), { mb: 3, copiesLeftOut: 1 });
});

test("founder 2026-12-06: repositories are scanned oldest first, so the original wins over a later copy", () => {
  const repos = [
    { name: "backup", created_at: "2026-12-06T10:00:00Z" },
    { name: "original", created_at: "2026-07-01T10:00:00Z" },
    { name: "middle", created_at: "2026-11-01T10:00:00Z" },
  ];
  assert.deepEqual(scanOrder(repos).map((repo) => repo.name), ["original", "middle", "backup"]);
  assert.equal(repos[0].name, "backup", "input left unchanged");
});

test("review PR 27: only app IDs the owner's native projects declare are checked, never store links", () => {
  const scans = [
    { scan: { apps: { androidIds: ["com.triaxis.axxess"], iosBundleIds: ["com.triaxis.axxess"], playStore: ["com.google.android.dialer", "com.triaxis.axxess"], appStore: ["434613896"] } } },
    { scan: { apps: { androidIds: [], iosBundleIds: [], playStore: ["trai.gov.in.dnd"], appStore: ["1447098963"] } } },
  ];
  assert.deepEqual(storeIdsToCheck(scans), { android: ["com.triaxis.axxess"], iosBundles: ["com.triaxis.axxess"] });
});

test("review PR 27: a repository that failed to clone keeps its GitHub size", () => {
  const own = [{ full_name: "o/a", size: 1024 }, { full_name: "o/b", size: 2048 }, { full_name: "o/copy", size: 4096 }];
  const scanned = [
    { repo: own[0], scan: { bytes: 10, duplicateBytes: 0, pathOverlapBytes: 0 } },
    { repo: own[2], scan: { bytes: 10, duplicateBytes: 90, duplicateFiles: 12, pathOverlapBytes: 0 } },
  ];
  assert.deepEqual(githubSizeMb(sizeEntries(own, scanned)), { mb: 3, copiesLeftOut: 1 });
});

test("review PR 27: the copy summary gives a count, never a repository name", () => {
  const copies = [{ repo: { name: "public-site", full_name: "o/public-site", private: false } }, { repo: { name: "secret", full_name: "o/secret", private: true } }];
  const line = copySummary(copies);
  assert.equal(line, "left out as copies of other repositories: 2");
  assert.equal(copySummary([]), null);
});

test("review PR 27: security coverage and alerts share one scope, copies included", () => {
  const scans = [
    { scan: { codeql: true, dependabot: true }, facts: { openAlerts: 3 } },
    { scan: { codeql: false, dependabot: true }, facts: { openAlerts: 2 } },
  ];
  assert.deepEqual(securityScope(scans), { codeql: 1, dependabot: 2, repos: 2, openDependabotAlerts: 5, alertReposReadable: 2 });
});

test("follow-up PR 27: walkthroughs are decided by public inputs, never by copy classification", () => {
  const entry = (name, isPrivate, files) => ({ repo: { name, private: isPrivate }, scan: { walkthroughs: files, bytes: 1, duplicateBytes: 99 } });
  const scans = [
    entry("secret", true, ["docs/WALKTHROUGH.md", "docs/only-private-walkthrough.md"]),
    entry("public-site", false, ["docs/WALKTHROUGH.md"]),
    entry("public-copy", false, ["docs/WALKTHROUGH.md"]),
  ];
  const result = walkthroughEntries(scans);
  assert.deepEqual(result.files, ["public-site/docs/WALKTHROUGH.md", "public-copy/docs/WALKTHROUGH.md"]);
  assert.equal(result.privateCount, 1, "a private walkthrough at a path no public repository has is counted");
  assert.equal(result.count, 3);
  assert.ok(!JSON.stringify(result).includes("only-private"), "private document paths are never published");
});

test("follow-up PR 27: GitHub size is left out only with identical-file evidence", () => {
  const own = [{ full_name: "o/a", size: 1024 }, { full_name: "o/template", size: 2048 }, { full_name: "o/backup", size: 4096 }];
  const scanned = [
    { repo: own[0], scan: { bytes: 100, duplicateBytes: 0, duplicateFiles: 0, pathOverlapBytes: 0 } },
    { repo: own[1], scan: { bytes: 100, duplicateBytes: 0, duplicateFiles: 0, pathOverlapBytes: 90 } },
    { repo: own[2], scan: { bytes: 100, duplicateBytes: 300, duplicateFiles: 40, pathOverlapBytes: 90 } },
  ];
  assert.deepEqual(githubSizeMb(sizeEntries(own, scanned)), { mb: 3, copiesLeftOut: 1 }, "path overlap alone keeps the size");
});

test("parseAddedLog keeps the earliest date a path was added", () => {
  const added = parseAddedLog("@2026-12-09T10:00:00Z\nsrc/a.ts\n\n@2026-08-01T09:00:00Z\nsrc/b.ts\n\n@2026-07-01T09:00:00Z\nsrc/a.ts\n");
  assert.equal(added.get("src/a.ts"), "2026-07-01T09:00:00Z");
  assert.equal(added.get("src/b.ts"), "2026-08-01T09:00:00Z");
});

test("integrationInventory dates each API and key, counts private repositories without naming them", () => {
  const usage = { embedded: true, integrated: true, liveTested: true };
  const scans = [
    {
      repo: { name: "public-app", private: false },
      scan: {
        apis: { anthropic: usage },
        apiFiles: { anthropic: { source: ["src/llm.ts"], live: ["scripts/live-smoke.mjs"] } },
        keys: { ANTHROPIC_API_KEY: ["src/llm.ts"], CRON_SECRET: ["src/cron.ts"] },
        added: { "src/llm.ts": "2026-08-01T00:00:00Z", "scripts/live-smoke.mjs": "2026-12-09T00:00:00Z", "src/cron.ts": "2026-09-01T00:00:00Z" },
      },
    },
    {
      repo: { name: "SecretLab", private: true },
      scan: {
        apis: { anthropic: { embedded: false, integrated: true, liveTested: false } },
        apiFiles: { anthropic: { source: ["a.py"], live: [] } },
        keys: { ANTHROPIC_KEY: ["a.py"] },
        added: { "a.py": "2026-07-15T00:00:00Z" },
      },
    },
  ];
  const inventory = integrationInventory(scans);
  assert.deepEqual(inventory.providers, [
    { name: "Anthropic", tier: "live-tested", repos: 2, publicRepos: ["public-app"], integratedSince: "2026-07-15T00:00:00Z", liveTestedSince: "2026-12-09T00:00:00Z", keys: ["ANTHROPIC_API_KEY", "ANTHROPIC_KEY"] },
  ]);
  assert.deepEqual(inventory.keys.map((k) => [k.key, k.provider, k.repos, k.since]), [
    ["ANTHROPIC_API_KEY", "Anthropic", 1, "2026-08-01T00:00:00Z"],
    ["ANTHROPIC_KEY", "Anthropic", 1, "2026-07-15T00:00:00Z"],
  ]);
  assert.equal(inventory.otherCredentials, 1);
  const declaredOnly = integrationInventory([
    { repo: { name: "uses", private: false }, scan: { apis: { openai: { embedded: true, integrated: true, liveTested: false } }, apiFiles: { openai: { source: ["a.ts"], live: [] } }, keys: {}, added: {} } },
    { repo: { name: "sdk-only", private: false }, scan: { apis: { openai: { embedded: true, integrated: false, liveTested: false } }, apiFiles: {}, keys: {}, added: {} } },
    { repo: { name: "sdk-only-too", private: false }, scan: { apis: { cohere: { embedded: true, integrated: false, liveTested: false } }, apiFiles: {}, keys: {}, added: {} } },
  ]).providers;
  assert.deepEqual(declaredOnly.map((p) => [p.name, p.tier, p.publicRepos]), [["Cohere", "embedded", ["sdk-only-too"]], ["OpenAI", "integrated", ["uses"]]]);
  assert.deepEqual(inventory.byMonth, { "2026-07": 1 });
  assert.ok(!JSON.stringify(inventory).includes("SecretLab"));
});
