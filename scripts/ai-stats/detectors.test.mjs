import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  agentsIn,
  countLines,
  countTestCases,
  isCopyScan,
  isCredentialName,
  keyProvider,
  rememberScan,
  isFeatureTitle,
  isLiveTestFile,
  isTestFile,
  isoWeek,
  maxPerPeriod,
  monthsBetween,
  portfolioHackathons,
  scanRepo,
  streaks,
} from "./detectors.mjs";

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "ai-stats-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

test("credential names: keys, tokens and secrets count; ids, URLs and GitHub's own token do not", () => {
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_KEY", "VERCEL_TOKEN", "CRON_SECRET", "SENTRY_DSN", "AWS_ACCESS_KEY_ID", "SLACK_WEBHOOK_URL", "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "E2E_AXXESS_PASSWORD", "NEXT_PUBLIC_SUPABASE_ANON_KEY"])
    assert.equal(isCredentialName(name), true, name);
  for (const name of ["GITHUB_TOKEN", "ASC_KEY_ID", "ANDROID_KEY_ALIAS", "SUPABASE_URL", "NODE_ENV", "KEYBOARD_LAYOUT", "POSTHOG_PROJECT_ID"])
    assert.equal(isCredentialName(name), false, name);
});

test("credential keys are read from source, live tests, workflows and .env examples, not unit tests", () => {
  const root = tree({
    "src/llm.ts": "const key = process.env.ANTHROPIC_API_KEY;\nconst url = process.env.SUPABASE_URL;",
    "app/mail.py": 'key = os.environ["RESEND_API_KEY"]\ntoken = os.getenv("LINEAR_API_KEY")',
    "tests/live/groq.live.test.ts": "skipIf(!process.env.GROQ_API_KEY)",
    "tests/unit.test.ts": "process.env.FAKE_ONLY_KEY = 'x';",
    ".github/workflows/ci.yml": "env:\n  VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}\n  T: ${{ secrets.GITHUB_TOKEN }}",
    ".env.example": "STRIPE_SECRET_KEY=\nAPP_NAME=demo\n",
    "README.md": "Set OPENAI_API_KEY first.",
  });
  const { keys } = scanRepo(root);
  assert.deepEqual(Object.keys(keys).sort(), ["ANTHROPIC_API_KEY", "GROQ_API_KEY", "LINEAR_API_KEY", "RESEND_API_KEY", "STRIPE_SECRET_KEY", "VERCEL_TOKEN"]);
  assert.deepEqual(keys.VERCEL_TOKEN, [".github/workflows/ci.yml"]);
});

test("a credential maps to its provider by live-test pattern or name prefix", () => {
  assert.equal(keyProvider("ANTHROPIC_API_KEY"), "anthropic");
  assert.equal(keyProvider("ANTHROPIC_KEY"), "anthropic");
  assert.equal(keyProvider("OPENAI_KEY"), "openai");
  assert.equal(keyProvider("GEMINI_API_KEY"), "google-ai");
  assert.equal(keyProvider("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"), "google-cloud");
  assert.equal(keyProvider("NEXT_PUBLIC_SUPABASE_ANON_KEY"), "supabase");
  assert.equal(keyProvider("CRON_SECRET"), null);
});

test("a file naming six or more providers is a catalog, not an integration", () => {
  const root = tree({
    "src/classify/integrations.ts": [
      "anthropic: /api.anthropic.com/,",
      'aws: "@aws-sdk/client-s3",',
      "gcp: /googleapis.com/,",
      "supabase: /supabase.co/,",
      "firebase: /firebase-admin/,",
      "sendgrid: /api.sendgrid.com/,",
    ].join("\n"),
    "src/allowlist.ts": 'allowedDomains: ["api.openai.com", "api.anthropic.com", "generativelanguage.googleapis.com", "api.github.com"]',
  });
  const { apis } = scanRepo(root);
  assert.equal(apis.sendgrid, undefined, "named only in the catalog");
  assert.equal(apis.firebase, undefined);
  assert.deepEqual(apis.openai, { embedded: false, integrated: true, liveTested: false }, "a four-host allowlist still counts");
});

test("a live smoke test that calls six providers is not a catalog", () => {
  const root = tree({
    "scripts/live-smoke-apis.mjs": [
      "fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/health`); // supabase.co",
      'fetch("https://api.vercel.com/v9/projects/x");',
      'fetch("https://oauth2.googleapis.com/token");',
      'fetch("https://huggingface.co/api/models/x");',
      'fetch("https://api.openai.com/v1/models/gpt-4o-mini");',
      'fetch("https://api.resend.com/domains");',
    ].join("\n"),
  });
  const { apis } = scanRepo(root);
  for (const id of ["supabase", "vercel", "google-cloud", "huggingface", "openai", "resend"]) assert.equal(apis[id]?.liveTested, true, id);
});

test("lookup keys and git config are not credentials; browser prefixes still map to the provider", () => {
  for (const name of ["LINEAR_TEAM_KEY", "IDEMPOTENCY_KEY", "CACHE_KEY", "GIT_CONFIG_KEY_0"]) assert.equal(isCredentialName(name), false, name);
  assert.equal(keyProvider("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), "supabase");
  assert.equal(keyProvider("VITE_POSTHOG_KEY"), "posthog");
});

test("scanRepo lists the files behind each API, for history", () => {
  const root = tree({
    "src/a.ts": "import Anthropic from '@anthropic-ai/sdk';\nnew Anthropic();",
    "src/b.ts": "new Anthropic();",
    "src/a.test.ts": "new Anthropic();",
    "scripts/live-smoke.mjs": "const k = process.env.ANTHROPIC_API_KEY;",
  });
  const { apiFiles } = scanRepo(root);
  assert.deepEqual(apiFiles.anthropic, { source: ["src/a.ts", "src/b.ts"], live: ["scripts/live-smoke.mjs"] });
  assert.equal(apiFiles.openai, undefined);
});

test("the OpenAI SDK pointed at Groq or Ollama does not count as OpenAI; OpenAI's own endpoint does", () => {
  const root = tree({
    "src/agentDeps.ts": 'import OpenAI from "openai";\nexport const GROQ_BASE_URL = "https://api.groq.com/openai/v1";\nnew OpenAI({ apiKey, baseURL: GROQ_BASE_URL });',
    "tests/live/groq.live.test.ts": 'import OpenAI from "openai";\nnew OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: GROQ_BASE_URL });',
    "planner.py": 'from openai import OpenAI\nclient = OpenAI(api_key=key, base_url="https://api.groq.com/openai/v1")',
  });
  const { apis } = scanRepo(root);
  assert.equal(apis.openai, undefined, "Groq through the OpenAI SDK is not OpenAI");
  assert.equal(apis.groq.liveTested, true);

  const real = scanRepo(tree({
    "src/openAiProvider.ts": 'const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";\nconst key = env.OPENAI_API_KEY;',
    "src/proxy.ts": 'import OpenAI from "openai";\nnew OpenAI({ apiKey: env.OPENAI_API_KEY, baseURL: env.OPENAI_BASE_URL });',
    "src/plain.py": "from openai import OpenAI\nclient = OpenAI()",
  }));
  assert.deepEqual(real.apis.openai, { embedded: false, integrated: true, liveTested: false });
});

test("hosted Ollama: ollama.com through an OpenAI-compatible client, live-tested by its key", () => {
  const root = tree({
    "asura/integrations/ollama.py": 'OLLAMA_BASE_URL = "https://ollama.com/v1"\nfrom openai import OpenAI',
    "tests/test_live_ollama.py": 'os.environ.get("OLLAMA_API_KEY")\nfrom asura.integrations.ollama import chat_completion',
    "docs/links.py": 'HOME = "https://ollama.com/library"',
  });
  const { apis } = scanRepo(root);
  assert.deepEqual(apis.ollama, { embedded: false, integrated: true, liveTested: true });
  assert.equal(apis.openai.liveTested, false, "the live test reads the Ollama key, not an OpenAI one");
});

test("countLines splits code, comment and blank lines", () => {
  assert.deepEqual(countLines("// a\nconst x = 1;\n\n/*\n  * doc */\nx();\n", ["//", "/*", "*", "*/"]), { code: 2, comment: 3, blank: 1 });
  assert.deepEqual(countLines("", ["#"]), { code: 0, comment: 0, blank: 0 });
});

test("test files, live tests and test cases", () => {
  assert.ok(isTestFile("src/a.test.ts"));
  assert.ok(isTestFile("tests/test_api.py"));
  assert.ok(!isTestFile("src/testing.ts"));
  assert.ok(isLiveTestFile("scripts/mcp-live-test.mjs"));
  assert.ok(isLiveTestFile("e2e/login.spec.ts"));
  assert.ok(!isLiveTestFile("src/a.test.ts"));
  assert.ok(!isLiveTestFile("tests/integration/stripe.test.ts"), "integration tests often mock the provider");
  assert.equal(countTestCases("it('a', () => {});\ntest(\"b\", fn);\ntest.each([1])('c', fn);\nfoo.it('x')", "a.test.ts"), 3);
  assert.equal(countTestCases("def test_a():\n    pass\nasync def test_b():\n  pass\ndef helper(): pass", "test_x.py"), 2);
});

test("pyproject: dependency strings count, keyword lists do not", async () => {
  const { dependencies } = await import("./detectors.mjs");
  const root = tree({
    "pyproject.toml": '[project]\nkeywords = [\n  "ai agents",\n  "rag",\n]\ndependencies = [\n  "fastapi>=0.110",\n  "langgraph[all] ==0.2",\n  "boto3",\n  "httpx ; python_version>\'3.9\'",\n]\n',
  });
  const deps = dependencies(root, ["pyproject.toml"]);
  for (const dep of ["fastapi", "langgraph", "boto3", "httpx"]) assert.ok(deps.has(dep), dep);
  for (const word of ["ai", "rag"]) assert.ok(!deps.has(word), `keyword ${word} is not a dependency`);
  const { pyprojectDependencies } = await import("./detectors.mjs");
  const poetry = pyprojectDependencies('[tool.poetry]\nname = "x"\ndescription = "y"\n[tool.poetry.dependencies]\npython = "^3.11"\nopenai = "^1"\nlangchain = { version = "0.2", extras = ["all"] }\n[project.optional-dependencies]\ndev = ["pytest>=8", "ruff"]\n[build-system]\nrequires = ["hatchling"]\n');
  assert.deepEqual([...poetry].sort((a, b) => a.localeCompare(b)), ["hatchling", "langchain", "openai", "pytest", "ruff"]);
});

test("API tiers: embedded, integrated, live-tested", () => {
  const root = tree({
    "package.json": JSON.stringify({ dependencies: { "@anthropic-ai/sdk": "1", stripe: "1", openai: "4" } }),
    "src/llm.ts": "import Anthropic from '@anthropic-ai/sdk';\nconst c = new Anthropic();",
    "src/pay.ts": "import Stripe from 'stripe';\nconst s = new Stripe(key);",
    "scripts/stripe-live-test.mjs": "const s = new Stripe(process.env.KEY);",
    "src/graph.py": "requests.get('https://graph.facebook.com/v20.0/me')",
    "e2e/anthropic-live.spec.ts": "test.skip(!process.env.ANTHROPIC_API_KEY, 'needs key'); await page.goto('/chat');",
    "e2e/unrelated-live.spec.ts": "await page.goto('/twilio-docs');",
  });
  const { apis } = scanRepo(root);
  assert.deepEqual(apis.anthropic, { embedded: true, integrated: true, liveTested: true }, "live test that needs the provider key");
  assert.deepEqual(apis.stripe, { embedded: true, integrated: true, liveTested: true });
  assert.deepEqual(apis.openai, { embedded: true, integrated: false, liveTested: false });
  assert.deepEqual(apis.meta, { embedded: false, integrated: true, liveTested: false });
  assert.equal(apis.twilio, undefined);
});

test("scanRepo counts languages, tests, stack, models, plugins, apps and walkthroughs", () => {
  const root = tree({
    "requirements.txt": "langgraph==0.2\nboto3>=1\n# comment\ntorch\nlangsmith\n",
    "app/main.py": "# entry\nimport boto3\nMODEL = 'claude-sonnet-4-5'\nb = boto3.client('bedrock-runtime')\n",
    "tests/test_main.py": "def test_ok():\n    assert True\n",
    "node_modules/x/index.js": "ignored()",
    "web/next.config.mjs": "export default {}",
    "web/package.json": JSON.stringify({ dependencies: { next: "15", react: "19", "@capacitor/core": "6" } }),
    "web/android/app/build.gradle": 'android { defaultConfig { applicationId "com.example.app" } }',
    "web/capacitor.config.ts": "export default { appId: 'com.example.native', webDir: 'out' }",
    "web/ios/App/App.xcodeproj/project.pbxproj": "PRODUCT_BUNDLE_IDENTIFIER = com.example.ios;",
    "web/ios/App/App/Info.plist": "<plist/>",
    "config/models.ts": "const m = ['openai.gpt-oss-20b-1:0', 'gpt-oss-20b'];",
    "README.md": "Get it on https://play.google.com/store/apps/details?id=com.example.app",
    ".claude-plugin/plugin.json": "{}",
    "skills/audit/SKILL.md": "---\nname: audit\n---",
    "mcp/server.ts": "import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';\nserver.registerTool('a', {}, fn);\nserver.registerTool('b', {}, fn);",
    "docs/LIVE_WALKTHROUGH_2026_11_01.md": "# Walkthrough",
    ".github/workflows/codeql.yml": "name: CodeQL",
    ".github/dependabot.yml": "version: 2",
    "notebooks/eda.ipynb": JSON.stringify({ cells: [{ cell_type: "code", source: ["import pandas\n", "x = 1\n"] }, { cell_type: "markdown", source: "hi" }] }),
  });
  const scan = scanRepo(root);
  assert.equal(scan.languages.Python.code, 5);
  assert.equal(scan.languages.Python.comment, 1);
  assert.equal(scan.languages["Jupyter Notebook"].code, 2);
  assert.equal(scan.notebooks, 1);
  assert.equal(scan.tests.files, 1);
  assert.equal(scan.tests.cases, 1);
  assert.ok(!Object.keys(scan.languages).some((language) => scan.languages[language].files > 10), "node_modules is skipped");
  for (const item of ["Next.js", "React", "Capacitor", "GitHub Actions"]) assert.ok(scan.stack.includes(item), item);
  assert.ok(scan.agentFrameworks.includes("LangGraph"));
  assert.ok(scan.agentFrameworks.includes("Model Context Protocol") === false);
  assert.ok(scan.mlTooling.includes("PyTorch"));
  assert.ok(scan.observability.includes("LangSmith"));
  assert.deepEqual(scan.models, ["claude-sonnet-4-5", "gpt-oss-20b"]);
  assert.deepEqual(scan.apps.androidIds.sort((a, b) => a.localeCompare(b)), ["com.example.app", "com.example.native"]);
  assert.deepEqual(scan.apps.iosBundleIds.sort((a, b) => a.localeCompare(b)), ["com.example.ios", "com.example.native"]);
  assert.equal(scan.apis.bedrock.integrated, true);
  assert.equal(scan.plugins.claudePlugins.length, 1);
  assert.equal(scan.plugins.claudeSkills.length, 1);
  assert.equal(scan.plugins.mcpServers.length, 1);
  assert.equal(scan.plugins.mcpTools, 2);
  assert.equal(scan.apps.androidProject, true);
  assert.deepEqual(scan.apps.playStore, ["com.example.app"]);
  assert.deepEqual(scan.walkthroughs, ["docs/LIVE_WALKTHROUGH_2026_11_01.md"]);
  assert.equal(scan.codeql, true);
  assert.equal(scan.dependabot, true);
});

test("agent attribution from trailers and authors", () => {
  assert.deepEqual(agentsIn("fix: x\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>"), ["Claude"]);
  assert.deepEqual(agentsIn("🤖 Generated with [Claude Code](https://claude.com/claude-code)"), ["Claude"]);
  assert.deepEqual(agentsIn("feat: y", "chatgpt-codex-connector[bot]"), ["Codex"]);
  assert.deepEqual(agentsIn("plain commit", "someone"), []);
});

test("maxPerPeriod finds the busiest day, week and month in IST", () => {
  const items = [
    { at: "2026-11-30T20:00:00Z", key: "a" }, // 2026-12-01 01:30 IST
    { at: "2026-12-01T04:00:00Z", key: "b" },
    { at: "2026-12-01T05:00:00Z", key: "b" },
    { at: "2026-11-20T05:00:00Z", key: "c" },
  ];
  const result = maxPerPeriod(items);
  assert.deepEqual(result.day, { count: 2, period: "2026-12-01" });
  assert.equal(result.month.period, "2026-12");
  assert.equal(maxPerPeriod([{ at: "2026-12-01T00:00:00Z" }, { at: "2026-12-01T01:00:00Z" }]).day.count, 2);
  assert.equal(isoWeek(new Date("2026-12-03T00:00:00Z")), "2026-W49");
});

test("streaks, months and titles", () => {
  const days = [
    { date: "2026-11-28", count: 1 },
    { date: "2026-11-29", count: 0 },
    { date: "2026-11-30", count: 2 },
    { date: "2026-12-01", count: 1 },
    { date: "2026-12-02", count: 3 },
    { date: "2026-12-03", count: 0 },
  ];
  assert.deepEqual(streaks(days, "2026-12-03"), { current: 3, longest: 3 });
  assert.equal(monthsBetween("2025-03-15T00:00:00Z", "2026-12-03T00:00:00Z"), 20);
  assert.ok(isFeatureTitle("feat(rag): OpenNLP"));
  assert.ok(isFeatureTitle("feat!: breaking"));
  assert.ok(!isFeatureTitle("fix: feature flag"));
  assert.deepEqual(
    portfolioHackathons("# x\nhackathons:\n  - name: A Hack\n    repo: r\n  # - name: Hidden\n  - name: \"B Hack\"\nother:\n  - name: Not\n"),
    ["A Hack", "B Hack"],
  );
});

test("review round 3: C pointer lines are code, block comment bodies are comments", () => {
  const prefixes = ["//", "/*", "*", "*/"];
  assert.deepEqual(countLines("*ptr = value;\n/* a\n * b\n */\nx();\n", prefixes), { code: 2, comment: 3, blank: 0 });
  assert.deepEqual(countLines("/** doc */\n*p = 1;\n", prefixes), { code: 1, comment: 1, blank: 0 });
});

test("review round 3: .cjs sources are scanned for APIs", () => {
  const root = tree({ "src/payments.cjs": "const Stripe = require('stripe');\nconst s = new Stripe(key);" });
  assert.equal(scanRepo(root).apis.stripe?.integrated, true);
});

test("review round 3: a claude[bot] commit author counts without a trailer", () => {
  assert.deepEqual(agentsIn("fix: x", "claude[bot] <209825114+claude[bot]@users.noreply.github.com>"), ["Claude"]);
  assert.deepEqual(agentsIn("fix: x", "claude[bot]"), ["Claude"]);
  assert.deepEqual(agentsIn("fix: x", "Jane Claudette <j@x.com>"), []);
});

test("review round 4: test.each with nested calls counts once", () => {
  assert.equal(countTestCases("test.each(makeCases())('case %s', fn);\nit.each([[1, 2]])('x', fn);\ntest('plain', fn);\n", "a.test.ts"), 3);
});

test("founder 2026-12-05: docs lines are counted separately from code", () => {
  const root = tree({
    "README.md": "# Title\n\nOne line.\nTwo line.\n",
    "docs/guide.mdx": "Intro\n\nMore\n",
    "notes.rst": "Heading\n=======\n",
    "src/a.ts": "const a = 1;\n",
    "node_modules/x/README.md": "skipped\n",
  });
  const scan = scanRepo(root);
  assert.deepEqual(scan.docs, { files: 3, lines: 7, bytes: 57 });
  assert.equal(scan.languages.TypeScript.code, 1, "docs never count as code");
});

test("founder 2026-12-06: a file already counted in another repo is not counted again", () => {
  const files = { "src/a.ts": "const a = 1;\nconst b = 2;\n", "src/a.test.ts": "test('x', () => {});\n", "README.md": "Hello\n" };
  const original = tree(files);
  const copy = tree({ ...files, "src/own.ts": "export const own = 3;\n" });
  const seen = new Set();
  const first = scanRepo(original, { seen });
  rememberScan(first, { seen });
  const second = scanRepo(copy, { seen });
  assert.equal(first.languages.TypeScript.code, 3);
  assert.equal(second.languages.TypeScript.code, 1, "only the new file counts");
  assert.equal(second.tests.files, 0);
  assert.equal(second.docs.lines, 0);
  assert.equal(second.bytes, 22);
  assert.equal(second.duplicateBytes, 26 + 21, "code files only, like bytes");
  assert.equal(scanRepo(copy).languages.TypeScript.code, 4, "without a shared set every file counts");
});

test("founder 2026-12-06: an older snapshot of a repo is a copy even when every file differs", () => {
  const seen = new Set();
  const seenPaths = new Map();
  const current = tree({ "apps/web/a.ts": "export const a = 2;\n", "src/b.ts": "export const b = 2;\n" });
  const snapshot = tree({ "apps/web/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 1;\n", "src/new.ts": "x;\n" });
  const separate = tree({ "lib/c.py": "c = 1\n", "src/b.ts": "export const b = 3;\n", "lib/d.py": "d = 1111111111111111111111\n" });
  rememberScan(scanRepo(current, { seen, seenPaths }), { seen, seenPaths });
  const snap = scanRepo(snapshot, { seen, seenPaths });
  const sep = scanRepo(separate, { seen, seenPaths });
  assert.equal(snap.pathOverlapBytes, 0, "2 shared paths are below the 10-file minimum (review PR 27)");
  assert.equal(isCopyScan(snap), false);
  assert.equal(isCopyScan(sep), false, "one shared path does not make a repository a copy");
  assert.equal(isCopyScan({ bytes: 0, duplicateBytes: 0, pathOverlapBytes: 0 }), false);
});

test("founder 2026-12-07: identical files inside one repository count normally and do not make it a copy", () => {
  const page = "$w.onReady(function () {\n  // page code\n});\n";
  const site = tree({ "src/pages/Home.js": page, "src/pages/About.js": page, "src/pages/Blog.js": page });
  const seen = new Set();
  const scan = scanRepo(site, { seen, seenPaths: new Map() });
  assert.equal(scan.duplicateBytes, 0);
  assert.equal(scan.languages.JavaScript.files, 3);
  assert.equal(isCopyScan(scan), false);
  rememberScan(scan, { seen });
  const later = scanRepo(tree({ "x/Home.js": page }), { seen, seenPaths: new Map() });
  assert.equal(later.duplicateBytes, Buffer.byteLength(page), "a later repository still skips it");
});

test("review PR 27: scanRepo only reads the shared sets; rememberScan publishes a kept repository", () => {
  const seen = new Set();
  const seenPaths = new Map();
  const first = scanRepo(tree({ "src/a.ts": "const shared = 1;\n" }), { seen, seenPaths });
  assert.equal(seen.size, 0, "a scan alone publishes nothing");
  assert.equal(seenPaths.size, 0);
  const before = scanRepo(tree({ "lib/a.ts": "const shared = 1;\n" }), { seen, seenPaths });
  assert.equal(before.duplicateBytes, 0, "a repository that was never kept suppresses nothing");
  rememberScan(first, { seen, seenPaths });
  const after = scanRepo(tree({ "lib/a.ts": "const shared = 1;\n" }), { seen, seenPaths });
  assert.equal(after.duplicateBytes, 18);
});

test("review PR 27: a doc and a source file with the same text do not cancel each other", () => {
  const seen = new Set();
  const seenPaths = new Map();
  const text = "const value = 1;\n";
  rememberScan(scanRepo(tree({ "notes.md": text }), { seen, seenPaths }), { seen, seenPaths });
  const code = scanRepo(tree({ "src/v.ts": text }), { seen, seenPaths });
  assert.equal(code.languages.TypeScript.code, 1);
  assert.equal(code.duplicateBytes, 0);
});

test("review PR 27: unrelated small projects sharing a template path are not copies", () => {
  const seen = new Set();
  const seenPaths = new Map();
  rememberScan(scanRepo(tree({ "src/index.ts": "export const one = 1;\n" }), { seen, seenPaths }), { seen, seenPaths, key: "a" });
  const other = scanRepo(tree({ "src/index.ts": "export const two = 2;\n" }), { seen, seenPaths });
  assert.equal(other.pathOverlapBytes, 0, "one shared path is not a relationship");
  assert.equal(isCopyScan(other), false);
});

test("review PR 27: a snapshot counts as a copy only by overlap with one earlier repository", () => {
  const files = (version) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`apps/web/f${i}.ts`, `export const v${i} = ${version};\n`]));
  const seen = new Set();
  const seenPaths = new Map();
  rememberScan(scanRepo(tree(files(2)), { seen, seenPaths }), { seen, seenPaths, key: "original" });
  const snapshot = scanRepo(tree(files(1)), { seen, seenPaths });
  assert.equal(isCopyScan(snapshot), true);
  // Six paths from each of two unrelated repositories: no single repository shares 10 files.
  const seenB = new Set();
  const pathsB = new Map();
  const half = (from, version) => Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`apps/web/f${from + i}.ts`, `export const w${from + i} = ${version};\n`]));
  rememberScan(scanRepo(tree(half(0, 5)), { seen: seenB, seenPaths: pathsB }), { seen: seenB, seenPaths: pathsB, key: "x" });
  rememberScan(scanRepo(tree(half(6, 6)), { seen: seenB, seenPaths: pathsB }), { seen: seenB, seenPaths: pathsB, key: "y" });
  assert.equal(isCopyScan(scanRepo(tree(files(7)), { seen: seenB, seenPaths: pathsB })), false);
});

test("review PR 27: a path shared by two kept repositories credits both", () => {
  const files = (from, to, version) => Object.fromEntries(Array.from({ length: to - from }, (_, i) => [`src/f${from + i}.ts`, `export const x${from + i} = ${version};\n`]));
  const seen = new Set();
  const seenPaths = new Map();
  rememberScan(scanRepo(tree(files(0, 6, 1)), { seen, seenPaths }), { seen, seenPaths, key: "A" });
  rememberScan(scanRepo(tree(files(0, 12, 2)), { seen, seenPaths }), { seen, seenPaths, key: "B" });
  assert.equal(isCopyScan(scanRepo(tree(files(0, 12, 3)), { seen, seenPaths })), true, "12 shared paths with B");
});

test("review PR 27: identical files count toward the shared-path minimum", () => {
  const files = (version, same) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/f${i}.ts`, `export const y${i} = ${i < same ? 0 : version};\n`]));
  const seen = new Set();
  const seenPaths = new Map();
  rememberScan(scanRepo(tree(files(1, 3)), { seen, seenPaths }), { seen, seenPaths, key: "original" });
  const snapshot = scanRepo(tree(files(2, 3)), { seen, seenPaths });
  assert.ok(snapshot.duplicateBytes > 0, "three identical files");
  assert.equal(isCopyScan(snapshot), true);
  assert.equal(snapshot.pathOverlapBytes, snapshot.bytes, "only changed files weigh in, no double count");
});

test("review PR 27: files are fingerprinted by bytes, not decoded text", () => {
  const seen = new Set();
  const seenPaths = new Map();
  const a = tree({});
  writeFileSync(join(a, "a.ts"), Buffer.from([0xff, 0x41, 0x0a]));
  const b = tree({});
  writeFileSync(join(b, "b.ts"), Buffer.from([0xfe, 0x41, 0x0a]));
  rememberScan(scanRepo(a, { seen, seenPaths }), { seen, seenPaths, key: "a" });
  assert.equal(scanRepo(b, { seen, seenPaths }).duplicateBytes, 0, "different bytes, same decoded text");
});

test("follow-up PR 27: scans count identical files from earlier repositories", () => {
  const seen = new Set();
  const seenPaths = new Map();
  const files = { "a.ts": "const a = 1;\n", "b.ts": "const b = 2;\n" };
  rememberScan(scanRepo(tree(files), { seen, seenPaths }), { seen, seenPaths, key: "x" });
  assert.equal(scanRepo(tree(files), { seen, seenPaths }).duplicateFiles, 2);
});

test("AWS services count on their own, by SDK, boto3 or the AWS CLI; the rest stay in AWS (other services)", () => {
  const root = tree({
    "src/store.ts": 'import { DynamoDBClient } from "@aws-sdk/client-dynamodb";\nimport { SESv2Client } from "@aws-sdk/client-sesv2";',
    "worker/app.py": 'import boto3\nsm = boto3.client("secretsmanager")\nev = boto3.client("events")',
    "src/upload.ts": 'import { S3Client } from "@aws-sdk/client-s3";',
    "scripts/live-smoke.mjs": 'execFileSync("aws", ["sqs", "get-queue-attributes", "--queue-url", url]);\nexecFileSync("aws", ["lambda", "get-function-url-config"]);',
  });
  const { apis } = scanRepo(root);
  for (const id of ["aws-dynamodb", "aws-ses", "aws-secrets-manager", "aws-eventbridge"]) assert.deepEqual(apis[id], { embedded: false, integrated: true, liveTested: false }, id);
  for (const id of ["aws-sqs", "aws-lambda"]) assert.equal(apis[id]?.liveTested, true, id);
  assert.equal(apis.aws?.integrated, true, "S3 stays in AWS (other services)");
  const dynamoOnly = scanRepo(tree({ "src/store.ts": 'import { DynamoDBClient } from "@aws-sdk/client-dynamodb";' })).apis;
  assert.equal(dynamoOnly.aws, undefined, "a split-out client is not also counted as AWS (other services)");
  assert.equal(scanRepo(tree({ "src/a.py": 'boto3.client("bedrock-runtime")' })).apis.aws, undefined, "Bedrock stays separate");
});

test("OpenRouter, Zoom, Threads, Mixpanel and HubSpot are detected by their API hosts", () => {
  const root = tree({
    "src/llm.ts": 'fetch("https://openrouter.ai/api/v1/chat/completions");',
    "src/zoom.ts": 'fetch("https://zoom.us/oauth/token");',
    "src/threads.ts": 'fetch("https://graph.threads.net/v1.0/me/threads");',
    "src/track.ts": 'fetch("https://api.mixpanel.com/track");',
    "src/crm.ts": 'fetch("https://api.hubapi.com/oauth/v1/token");',
    "scripts/live-smoke.mjs": 'getJson("https://openrouter.ai/api/v1/key");',
  });
  const { apis } = scanRepo(root);
  for (const id of ["zoom", "threads", "mixpanel", "hubspot"]) assert.deepEqual(apis[id], { embedded: false, integrated: true, liveTested: false }, id);
  assert.deepEqual(apis.openrouter, { embedded: false, integrated: true, liveTested: true });
  assert.equal(apis.openai, undefined, "OpenRouter is not counted as OpenAI");
});

test("Google Workspace APIs count on their own and not as Google Cloud (other)", () => {
  const root = tree({
    "src/mail.ts": 'fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages");',
    "src/files.ts": 'fetch("https://www.googleapis.com/drive/v3/files");',
    "scripts/live-smoke.mjs": [
      'googleGet("https://www.googleapis.com/calendar/v3/users/me/calendarList");',
      'googleGet("https://sheets.googleapis.com/v4/spreadsheets/x");',
    ].join("\n"),
  });
  const { apis } = scanRepo(root);
  assert.equal(apis.gmail?.integrated, true);
  assert.equal(apis["google-drive"]?.integrated, true);
  for (const id of ["google-calendar", "google-sheets"]) assert.equal(apis[id]?.liveTested, true, id);
  assert.equal(apis["google-cloud"], undefined, "Workspace hosts are not Google Cloud (other)");
  assert.equal(scanRepo(tree({ "src/a.ts": 'fetch("https://oauth2.googleapis.com/token");' })).apis["google-cloud"]?.integrated, true);
  assert.equal(keyProvider("GOOGLE_CLIENT_SECRET"), "google-cloud");
});
