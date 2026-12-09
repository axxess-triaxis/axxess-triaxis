// Live smoke test of the data sources the AI stats read: each check calls the real service with the key CI holds
// (.github/workflows/live-smoke.yml), so an expired or revoked key shows up here before a stats run reports the
// metric as "unavailable". A check whose key is missing is reported as skipped, never as passed; any failed check
// fails the run. Read-only. Output names hosts and statuses only, never key values.
//
//   node scripts/ai-stats/live-smoke.mjs
const env = process.env;
const results = [];

async function check(name, needs, run) {
  const missing = needs.filter((key) => !env[key]);
  if (missing.length) return results.push({ name, status: "skipped", detail: `missing ${missing.join(", ")}` });
  try {
    results.push({ name, status: "pass", detail: await run() });
  } catch (error) {
    results.push({ name, status: "fail", detail: String(error?.message ?? error).slice(0, 200) });
  }
}

async function getJson(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.json();
}

await check("WakaTime", ["WAKATIME_API_KEY"], async () => {
  const { data } = await getJson("https://wakatime.com/api/v1/users/current", {
    authorization: `Basic ${Buffer.from(env.WAKATIME_API_KEY).toString("base64")}`,
  });
  if (!data?.id) throw new Error("no user in the WakaTime response");
  return "key accepted, current user readable";
});

await check("PostHog", ["POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID"], async () => {
  const host = (env.POSTHOG_HOST || "https://us.posthog.com").replace(/\/$/, "");
  const project = await getJson(`${host}/api/projects/${encodeURIComponent(env.POSTHOG_PROJECT_ID)}/`, {
    authorization: `Bearer ${env.POSTHOG_PERSONAL_API_KEY}`,
  });
  if (project.id === undefined) throw new Error("no project in the PostHog response");
  return "personal key reads the project";
});

await check("LangSmith", ["LANGSMITH_API_KEY"], async () => {
  const base = (env.LANGSMITH_ENDPOINT || "https://api.smith.langchain.com").replace(/\/$/, "");
  const sessions = await getJson(`${base}/api/v1/sessions?limit=1`, { "x-api-key": env.LANGSMITH_API_KEY });
  if (!Array.isArray(sessions)) throw new Error("sessions response is not a list");
  return "key lists projects";
});

await check("GitHub", ["GITHUB_TOKEN"], async () => {
  const user = await getJson("https://api.github.com/user", { authorization: `Bearer ${env.GITHUB_TOKEN}`, "user-agent": "ai-stats-live-smoke" });
  if (!user.login) throw new Error("no login in the GitHub response");
  return "token reads the user";
});

for (const { name, status, detail } of results) console.log(`${status.padEnd(7)} ${name}: ${detail}`);
const count = (status) => results.filter((result) => result.status === status).length;
console.log(`\n${count("pass")} passed, ${count("fail")} failed, ${count("skipped")} skipped`);
if (count("fail")) process.exit(1);
