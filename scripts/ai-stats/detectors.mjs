// Pure detectors for the AI-builder stats. They scan a checked-out repository tree; no network. Node 20+, no dependencies.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";

const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", ".turbo", ".vercel", "coverage", "vendor", "venv", ".venv",
  "env", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", "target", "Pods", ".gradle", ".idea",
  "site-packages", "cdk.out", ".aws-sam", "playwright-report", "test-results", ".expo", "DerivedData",
]);
const MAX_SCAN_BYTES = 1_000_000;

/** Language by extension, with the line-comment prefixes used to tell comment lines from code. */
export const LANGUAGES = {
  ".ts": ["TypeScript", ["//", "/*", "*", "*/"]],
  ".tsx": ["TypeScript", ["//", "/*", "*", "*/"]],
  ".mts": ["TypeScript", ["//", "/*", "*", "*/"]],
  ".cts": ["TypeScript", ["//", "/*", "*", "*/"]],
  ".js": ["JavaScript", ["//", "/*", "*", "*/"]],
  ".jsx": ["JavaScript", ["//", "/*", "*", "*/"]],
  ".mjs": ["JavaScript", ["//", "/*", "*", "*/"]],
  ".cjs": ["JavaScript", ["//", "/*", "*", "*/"]],
  ".py": ["Python", ["#"]],
  ".ipynb": ["Jupyter Notebook", []],
  ".sql": ["SQL", ["--", "/*", "*", "*/"]],
  ".go": ["Go", ["//", "/*", "*", "*/"]],
  ".rs": ["Rust", ["//", "/*", "*", "*/"]],
  ".java": ["Java", ["//", "/*", "*", "*/"]],
  ".kt": ["Kotlin", ["//", "/*", "*", "*/"]],
  ".swift": ["Swift", ["//", "/*", "*", "*/"]],
  ".rb": ["Ruby", ["#"]],
  ".php": ["PHP", ["//", "#", "/*", "*", "*/"]],
  ".cs": ["C#", ["//", "/*", "*", "*/"]],
  ".c": ["C", ["//", "/*", "*", "*/"]],
  ".h": ["C", ["//", "/*", "*", "*/"]],
  ".cpp": ["C++", ["//", "/*", "*", "*/"]],
  ".sh": ["Shell", ["#"]],
  ".ps1": ["PowerShell", ["#"]],
  ".css": ["CSS", ["/*", "*", "*/"]],
  ".scss": ["CSS", ["//", "/*", "*", "*/"]],
  ".html": ["HTML", ["<!--"]],
  ".vue": ["Vue", ["//", "<!--"]],
  ".svelte": ["Svelte", ["//", "<!--"]],
  ".yml": ["YAML", ["#"]],
  ".yaml": ["YAML", ["#"]],
  ".tf": ["HCL", ["#", "//"]],
  ".dart": ["Dart", ["//"]],
  ".r": ["R", ["#"]],
};
const COUNTED = new Set(Object.keys(LANGUAGES));
// Documentation: counted apart from code, as non-blank lines, so "with docs" totals never inflate the code figure.
const DOCS = new Set([".md", ".mdx", ".rst", ".adoc"]);
// Generated or lock files are never code, whatever their extension.
const LOCK_FILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "uv.lock", "poetry.lock", "next-env.d.ts"]);
const GENERATED_SUFFIXES = [".min.js", ".min.css", ".d.ts", ".map"];
const GENERATED = {
  test(file) {
    const name = file.slice(file.lastIndexOf("/") + 1);
    return LOCK_FILES.has(name) || GENERATED_SUFFIXES.some((suffix) => name.endsWith(suffix));
  },
};
const byText = (a, b) => a.localeCompare(b);
/** Removes trailing characters in the given set, without a backtracking regular expression. */
const trimEndChars = (text, chars) => {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
};

/** Every file under root, as paths relative to root with forward slashes. */
export function listFiles(root) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile()) files.push(relative(root, full).split(sep).join("/"));
    }
  };
  walk(root);
  return files.sort(byText);
}

export function read(root, file) {
  try {
    const full = join(root, file);
    if (statSync(full).size > MAX_SCAN_BYTES) return "";
    return readFileSync(full, "utf8");
  } catch {
    return "";
  }
}

/** Code, comment and blank lines. A line counts as comment when it starts with a comment marker. */
export function countLines(text, prefixes) {
  const result = { code: 0, comment: 0, blank: 0 };
  if (!text) return result;
  // "*" and "*/" mark a comment line only inside a /* ... */ block; outside one, "*ptr = x;" is code.
  const blockAware = prefixes.includes("/*");
  const lineMarkers = prefixes.filter((prefix) => !["*", "*/", "/*"].includes(prefix));
  let inBlock = false;
  for (const raw of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      result.blank += 1;
      continue;
    }
    if (blockAware && inBlock) {
      result.comment += 1;
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (blockAware && line.startsWith("/*")) {
      result.comment += 1;
      inBlock = !line.slice(2).includes("*/");
      continue;
    }
    if (lineMarkers.some((prefix) => line.startsWith(prefix))) result.comment += 1;
    else result.code += 1;
  }
  return result;
}

/** Notebooks: only the source of code cells counts. */
export function notebookLines(text) {
  try {
    const cells = JSON.parse(text).cells ?? [];
    const source = cells
      .filter((cell) => cell.cell_type === "code")
      .map((cell) => (Array.isArray(cell.source) ? cell.source.join("") : String(cell.source ?? "")))
      .join("\n");
    return countLines(source, ["#"]);
  } catch {
    return { code: 0, comment: 0, blank: 0 };
  }
}

export const isTestFile = (file) =>
  /(^|\/)(__tests__|tests?|spec|e2e)\//i.test(file) ||
  /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i.test(file) ||
  /(^|\/)test_[^/]+\.py$/i.test(file) ||
  /_test\.(py|go)$/i.test(file);

/** Live tests call real services: named live/e2e/smoke, or scripts that say so. */
export const isLiveTestFile = (file) =>
  /(^|[/._-])(live|e2e|smoke)([/._-]|$)/i.test(file) && (isTestFile(file) || /(^|\/)scripts\//.test(file));

/** Test cases: one per test call site. */
export function countTestCases(text, file) {
  if (/\.py$/.test(file))
    return text.split(/\r?\n/).filter((line) => {
      const words = line.trim().split(/\s+/);
      const rest = words[0] === "async" ? words.slice(1) : words;
      return rest[0] === "def" && /^test_\w*\(/.test(rest.slice(1).join(""));
    }).length;
  if (/\.go$/.test(file)) return (text.match(/^func\s+Test\w*\s*\(/gm) ?? []).length;
  // Plain and modified calls need a title string; .each(...) is counted at the call site, whatever its
  // arguments contain (nested calls included).
  const plain = text.match(/(^|[^\w.])(it|test)(\.(only|concurrent|skip))?\s*\(\s*["'`]/gm) ?? [];
  const each = text.match(/(^|[^\w.])(it|test)\.each\s*[(`]/gm) ?? [];
  return plain.length + each.length;
}

/**
 * AWS services counted on their own: [id, name, SDK package names, boto3 / AWS CLI service names]. A service is used
 * through its SDK client, boto3.client("x"), or the AWS CLI ("aws x verb", or execFileSync("aws", ["x", "verb"])).
 */
const AWS_SERVICES = [
  ["aws-lambda", "AWS Lambda", "lambda", "lambda"],
  ["aws-secrets-manager", "AWS Secrets Manager", "secrets-manager", "secretsmanager"],
  ["aws-dynamodb", "Amazon DynamoDB", "dynamodb", "dynamodb"],
  ["aws-sqs", "Amazon SQS", "sqs", "sqs"],
  ["aws-eventbridge", "Amazon EventBridge", "eventbridge", "events"],
  ["aws-ses", "Amazon SES", "ses|sesv2", "ses|sesv2"],
  ["aws-social-messaging", "AWS End User Messaging Social (WhatsApp)", "socialmessaging", "socialmessaging"],
];
const awsProvider = ([id, name, sdk, cli]) => [
  id,
  name,
  [new RegExp(`^@aws-sdk/(client|lib)-(${sdk})$`)],
  new RegExp(
    `@aws-sdk/(client|lib)-(${sdk})["'/]|boto3\\.(client|resource)\\(\\s*["'](${cli})["']` +
      `|["'](${cli})["'],\\s*["'][a-z]+(-[a-z]+)+["']|\\baws (${cli}) [a-z]+(-[a-z]+)+`,
  ),
];
const AWS_SDK_NAMES = AWS_SERVICES.map(([, , sdk]) => sdk).join("|");
const AWS_CLI_NAMES = AWS_SERVICES.map(([, , , cli]) => cli).join("|");

/** External APIs, matched by package (embedded) and by use in code (integrated). */
export const PROVIDERS = [
  ["anthropic", "Anthropic", [/^@anthropic-ai\//, /^anthropic$/, /^claude-agent-sdk$/], /api\.anthropic\.com|from anthropic import|import anthropic|@anthropic-ai\/sdk|new Anthropic\(|anthropic\.Anthropic\(/],
  ["openai", "OpenAI", [/^openai$/, /^@openai\//, /^langchain-openai$/, /^@langchain\/openai$/], /api\.openai\.com|from openai import|import openai|new OpenAI\(|OpenAI\(\s*\)/],
  ["bedrock", "Amazon Bedrock", [/^@aws-sdk\/client-bedrock/, /^langchain-aws$/], /bedrock-runtime|BedrockRuntimeClient|client\(\s*["']bedrock|ConverseCommand|invoke_model/],
  ...AWS_SERVICES.map(awsProvider),
  [
    "aws",
    "AWS (other services)",
    [new RegExp(`^@aws-sdk/(?!client-bedrock|(client|lib)-(${AWS_SDK_NAMES})$)`), /^boto3$/, /^aws-cdk-lib$/, /^aws-lambda-powertools$/],
    new RegExp(
      `@aws-sdk/client-(?!bedrock|(${AWS_SDK_NAMES})["'/])|boto3\\.(client|resource)\\(\\s*["'](?!bedrock|(${AWS_CLI_NAMES})["'])|aws-cdk-lib`,
    ),
  ],
  ["google-ai", "Google Gemini / Vertex", [/^@google\/genai$/, /^@google\/generative-ai$/, /^google-genai$/, /^google-generativeai$/, /^google-cloud-aiplatform$/, /^vertexai$/], /generativelanguage\.googleapis\.com|from google import genai|GoogleGenAI\(|vertexai\.init/],
  ["google-cloud", "Google Cloud (other)", [/^@google-cloud\//, /^google-cloud-(?!aiplatform)/, /^googleapis$/], /@google-cloud\/|from google\.cloud import|(?<!(gmail|sheets|docs|slides)\.)googleapis\.com(?!\/(gmail|drive|upload\/drive|calendar))/],
  ["groq", "Groq", [/^groq$/, /^groq-sdk$/, /^langchain-groq$/], /api\.groq\.com|from groq import|new Groq\(/],
  ["mistral", "Mistral", [/^@mistralai\//, /^mistralai$/], /api\.mistral\.ai|from mistralai/],
  ["cohere", "Cohere", [/^cohere(-ai)?$/], /api\.cohere\.(ai|com)|import cohere/],
  ["huggingface", "Hugging Face", [/^@huggingface\//, /^huggingface[-_]hub$/, /^transformers$/], /huggingface\.co|from huggingface_hub|from transformers import/],
  ["ollama", "Ollama", [/^ollama$/], /localhost:11434|ollama\.com\/(v1|api)|from ollama|import ollama/],
  ["langsmith", "LangSmith", [/^langsmith$/], /api\.smith\.langchain\.com|from langsmith|["']langsmith["']|LANGSMITH_/],
  ["supabase", "Supabase", [/^@supabase\//, /^supabase$/], /supabase\.co\b|@supabase\/supabase-js|@supabase\/ssr|from supabase import/],
  ["firebase", "Firebase", [/^firebase(-admin)?$/, /^@firebase\//], /firebaseio\.com|["']firebase\/app["']|firebase-admin|firebase_admin/],
  ["stripe", "Stripe", [/^stripe$/, /^@stripe\//], /api\.stripe\.com|new Stripe\(|import stripe/],
  ["razorpay", "Razorpay", [/^razorpay$/], /api\.razorpay\.com|new Razorpay\(|import razorpay/],
  ["twilio", "Twilio", [/^twilio$/], /api\.twilio\.com|twilio\(|from twilio/],
  ["meta", "Meta WhatsApp / Graph", [/^whatsapp/i, /^facebook-business$/], /graph\.facebook\.com/],
  ["resend", "Resend", [/^resend$/], /api\.resend\.com|new Resend\(|import resend/],
  ["sendgrid", "SendGrid", [/^@sendgrid\//, /^sendgrid$/], /api\.sendgrid\.com|sendgrid/i],
  ["posthog", "PostHog", [/^posthog(-js|-node)?$/], /posthog\.com|posthog\.(init|capture)|from posthog|new PostHog\(/],
  ["sentry", "Sentry", [/^@sentry\//, /^sentry-sdk$/], /sentry\.io|Sentry\.init|sentry_sdk\.init/],
  ["github", "GitHub", [/^@octokit\//, /^PyGithub$/i, /^@actions\/github$/], /api\.github\.com|new Octokit\(|from github import/],
  ["linear", "Linear", [/^@linear\/sdk$/], /api\.linear\.app|new LinearClient\(/],
  ["slack", "Slack", [/^@slack\//, /^slack[-_]sdk$/, /^slack-bolt$/], /slack\.com\/api|@slack\/web-api|from slack_sdk/],
  // Google Workspace, one API each.
  ["gmail", "Gmail API", [/^@googleapis\/gmail$/], /gmail\.googleapis\.com|www\.googleapis\.com\/gmail/],
  ["google-drive", "Google Drive API", [/^@googleapis\/drive$/], /www\.googleapis\.com\/(upload\/)?drive/],
  ["google-calendar", "Google Calendar API", [/^@googleapis\/calendar$/], /www\.googleapis\.com\/calendar/],
  ["google-sheets", "Google Sheets API", [/^@googleapis\/sheets$/], /sheets\.googleapis\.com/],
  ["google-docs", "Google Docs API", [/^@googleapis\/docs$/], /docs\.googleapis\.com/],
  ["google-slides", "Google Slides API", [/^@googleapis\/slides$/], /slides\.googleapis\.com/],
  ["microsoft-graph", "Microsoft Graph", [/^@microsoft\/microsoft-graph-client$/, /^msgraph/], /graph\.microsoft\.com/],
  ["vapi", "Vapi", [/^@vapi-ai\//], /api\.vapi\.ai/],
  ["elevenlabs", "ElevenLabs", [/^elevenlabs$/, /^@elevenlabs\//], /api\.elevenlabs\.io/],
  ["deepgram", "Deepgram", [/^@deepgram\//, /^deepgram-sdk$/], /api\.deepgram\.com/],
  ["assemblyai", "AssemblyAI", [/^assemblyai$/], /api\.assemblyai\.com/],
  ["speechmatics", "Speechmatics", [/^speechmatics/, /^@speechmatics\//], /speechmatics\.com/],
  ["serpapi", "SerpApi", [/^serpapi$/, /^google-search-results$/], /serpapi\.com/],
  ["apollo", "Apollo.io", [], /api\.apollo\.io/],
  ["lusha", "Lusha", [], /api\.lusha\.com/],
  ["pinecone", "Pinecone", [/^@pinecone-database\//, /^pinecone(-client)?$/], /pinecone\.io|new Pinecone\(/],
  ["kaggle", "Kaggle", [/^kaggle$/], /kaggle\.com\/api|from kaggle/],
  ["mlflow", "MLflow", [/^mlflow$/], /import mlflow|mlflow\./],
  ["sentinel", "Copernicus / Sentinel Hub", [/^sentinelhub$/], /sentinel-hub\.com|dataspace\.copernicus\.eu/],
  ["openweather", "OpenWeather", [], /api\.openweathermap\.org/],
  ["vercel", "Vercel API", [/^@vercel\/(sdk|client)$/], /api\.vercel\.com/],
  ["render", "Render API", [], /api\.render\.com/],
  ["openrouter", "OpenRouter", [/^@openrouter\//, /^openrouter$/], /openrouter\.ai\/api/],
  ["zoom", "Zoom", [/^@zoom\//], /api\.zoom\.us|zoom\.us\/oauth/],
  ["threads", "Threads API", [], /graph\.threads\.net/],
  ["mixpanel", "Mixpanel", [/^mixpanel(-browser)?$/], /api(-js)?\.mixpanel\.com/],
  ["hubspot", "HubSpot", [/^@hubspot\/api-client$/, /^hubspot-api-client$/], /api\.hubapi\.com/],
  ["wakatime", "WakaTime", [], /wakatime\.com\/api/],
].map(([id, name, packages, code]) => ({ id, name, packages, code }));

/**
 * Credentials or endpoints a live test needs for a provider. A live test that reads one of these exercises that
 * provider for real, even when it goes through the app's own API rather than the provider's SDK.
 */
export const LIVE_ENV = {
  anthropic: /\bANTHROPIC_API_KEY\b/,
  openai: /\bOPENAI_API_KEY\b/,
  bedrock: /\bBEDROCK_[A-Z_]+\b/,
  aws: /\bAWS_(ACCESS_KEY_ID|PROFILE|ROLE_ARN|REGION)\b/,
  "google-ai": /\b(GEMINI|GOOGLE_GENAI|GOOGLE_AI)_API_KEY\b/,
  groq: /\bGROQ_API_KEY\b/,
  langsmith: /\bLANGSMITH_API_KEY\b|\bLANGCHAIN_API_KEY\b/,
  supabase: /\b(NEXT_PUBLIC_)?SUPABASE_(URL|ANON_KEY|SERVICE_ROLE_KEY)\b/,
  firebase: /\bFIREBASE_[A-Z_]+\b/,
  stripe: /\bSTRIPE_(SECRET|API)_KEY\b/,
  razorpay: /\bRAZORPAY_KEY_(ID|SECRET)\b/,
  twilio: /\bTWILIO_(ACCOUNT_SID|AUTH_TOKEN)\b/,
  meta: /\b(WHATSAPP|META)_(ACCESS_TOKEN|PHONE_NUMBER_ID|APP_SECRET)\b/,
  resend: /\bRESEND_API_KEY\b/,
  sendgrid: /\bSENDGRID_API_KEY\b/,
  posthog: /\b(NEXT_PUBLIC_)?POSTHOG_(KEY|API_KEY|HOST)\b/,
  sentry: /\bSENTRY_(DSN|AUTH_TOKEN)\b/,
  github: /\bGITHUB_TOKEN\b|\bGH_TOKEN\b/,
  linear: /\bLINEAR_API_KEY\b/,
  slack: /\bSLACK_(BOT_TOKEN|WEBHOOK_URL)\b/,
  "microsoft-graph": /\b(MICROSOFT|AZURE)_(CLIENT_ID|TENANT_ID)\b/,
  serpapi: /\bSERPAPI_(API_)?KEY\b/,
  speechmatics: /\bSPEECHMATICS_API_KEY\b/,
  assemblyai: /\bASSEMBLYAI_API_KEY\b/,
  elevenlabs: /\bELEVENLABS_API_KEY\b/,
  deepgram: /\bDEEPGRAM_API_KEY\b/,
  kaggle: /\bKAGGLE_(KEY|USERNAME)\b/,
  vercel: /\bVERCEL_TOKEN\b/,
  apollo: /\bAPOLLO_API_KEY\b/,
  lusha: /\bLUSHA_API_KEY\b/,
  ollama: /\bOLLAMA_API_KEY\b/,
};

/** Dependencies declared in the usual manifests. */
export function dependencies(root, files) {
  const deps = new Set();
  for (const file of files) {
    const name = basename(file);
    if (name === "package.json") {
      try {
        const json = JSON.parse(read(root, file));
        for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"])
          for (const dep of Object.keys(json[key] ?? {})) deps.add(dep);
      } catch {
        /* not JSON */
      }
    } else if (/^requirements.*\.txt$/.test(name)) {
      for (const line of read(root, file).split(/\r?\n/)) {
        const match = line.trim().match(/^([A-Za-z0-9_.-]+)/);
        if (match && !line.trim().startsWith("#") && !line.trim().startsWith("-")) deps.add(match[1].toLowerCase());
      }
    } else if (name === "pyproject.toml") {
      for (const dep of pyprojectDependencies(read(root, file))) deps.add(dep);
    }
  }
  return deps;
}

/**
 * Dependency names from pyproject.toml. Only quoted strings inside a dependency array (dependencies, requires,
 * optional-dependencies, dependency-groups) and keys of a Poetry dependency table count, so keyword or
 * classifier lists are never taken for packages.
 */
export function pyprojectDependencies(text) {
  const deps = new Set();
  let table = "";
  let inDepArray = false;
  const depTable = () => /dependencies$|^dependency-groups$|^project\.optional-dependencies$/.test(table);
  const addQuoted = (chunk) => {
    for (const piece of chunk.split(",")) {
      const value = piece.trim().replace(/^["']/, "");
      const name = value.match(/^[A-Za-z0-9_.-]+/)?.[0];
      if (name && /^["']/.test(piece.trim())) deps.add(name.toLowerCase());
    }
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[") && !line.startsWith("[\"")) {
      let start = 0;
      while (line[start] === "[") start += 1;
      table = trimEndChars(line.slice(start), "]").trim();
      inDepArray = false;
      continue;
    }
    // A "]" inside a quoted requirement (extras, as in "pkg[all]") does not close the array.
    const closes = (chunk) => chunk.replace(/"[^"]*"|'[^']*'/g, "").includes("]");
    if (inDepArray) {
      addQuoted(line);
      if (closes(line)) inDepArray = false;
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^["']|["']$/g, "");
    const value = line.slice(eq + 1).trim();
    const arrayKey = key === "dependencies" || key === "requires" || depTable();
    if (arrayKey && value.startsWith("[")) {
      addQuoted(value.slice(1));
      inDepArray = !closes(value.slice(1));
    } else if (depTable() && /^tool\.poetry\./.test(table) && key.toLowerCase() !== "python") deps.add(key.toLowerCase());
  }
  return deps;
}

/**
 * The OpenAI SDK pointed at another provider's OpenAI-compatible endpoint (Groq, Ollama and others) is not a use
 * of OpenAI: a file that sets its own base URL counts for OpenAI only when it also names OpenAI's host or key.
 */
export const usesOpenAiElsewhere = (text) =>
  /\bbase_?url\s*[:=]/i.test(text) && !/api\.openai\.com|\bOPENAI_API_KEY\b/.test(text);

const codeMatches = (provider, text) => provider.code.test(text) && !(provider.id === "openai" && usesOpenAiElsewhere(text));

/**
 * A file that names this many providers is a catalog of them (a detector, classifier or provider list such as
 * this script's PROVIDERS), not code that calls them. Real integration files seen so far match at most 5 (an app's
 * network allowlist or CSP); catalogs match 6 and more.
 */
export const CATALOG_MIN_PROVIDERS = 6;
export const isApiCatalog = (text) => PROVIDERS.filter((provider) => provider.code.test(text)).length >= CATALOG_MIN_PROVIDERS;

const packageMatches = (provider, deps) => [...deps].some((dep) => provider.packages.some((pattern) => pattern.test(dep)));

/**
 * Per provider: embedded (declared as a dependency), integrated (used in non-test source),
 * liveTested (used in a live, e2e or smoke test or script).
 */
export function apiUsage(root, files, deps, sink) {
  const source = files.filter((file) => /\.([cm]?[jt]sx?|py|go|rb|java|kt|swift)$/.test(file) && !GENERATED.test(file));
  // A live test may call many providers on purpose; only other files can be catalogs.
  const texts = source.map((file) => [file, read(root, file)]).filter(([file, text]) => isLiveTestFile(file) || !isApiCatalog(text));
  const usage = {};
  for (const provider of PROVIDERS) {
    const embedded = packageMatches(provider, deps);
    let integrated = false;
    let liveTested = false;
    const liveEnv = LIVE_ENV[provider.id];
    for (const [file, text] of texts) {
      const live = isLiveTestFile(file);
      const files = sink ? (sink[provider.id] ??= { source: [], live: [] }) : null;
      if (codeMatches(provider, text)) {
        if (live) {
          liveTested = true;
          files?.live.push(file);
        } else if (!isTestFile(file)) {
          integrated = true;
          files?.source.push(file);
        }
      } else if (live && liveEnv?.test(text)) {
        liveTested = true;
        files?.live.push(file);
      }
      // With a sink every file is recorded (for history); without one the first proof is enough.
      if (!sink && integrated && liveTested) break;
    }
    if (sink && !sink[provider.id]?.source.length && !sink[provider.id]?.live.length) delete sink[provider.id];
    if (embedded || integrated || liveTested) usage[provider.id] = { embedded, integrated: integrated || liveTested, liveTested };
  }
  return usage;
}

/** Feature lists detected from dependencies and files. Each entry: [label, dependency patterns, file pattern]. */
const STACK = [
  ["Next.js", [/^next$/], /(^|\/)next\.config\.[cm]?[jt]s$/],
  ["React", [/^react$/], null],
  ["Vite", [/^vite$/], /(^|\/)vite\.config\./],
  ["Tailwind CSS", [/^tailwindcss$/], null],
  ["Capacitor", [/^@capacitor\/core$/], /(^|\/)capacitor\.config\./],
  ["React Native / Expo", [/^react-native$/, /^expo$/], null],
  ["Node.js", [/^express$/, /^fastify$/, /^hono$/], null],
  ["FastAPI", [/^fastapi$/], null],
  ["Flask", [/^flask$/], null],
  ["Django", [/^django$/], null],
  ["Streamlit", [/^streamlit$/], null],
  ["Gradio", [/^gradio$/], null],
  ["Supabase", [/^@supabase\//, /^supabase$/], /(^|\/)supabase\/config\.toml$/],
  ["PostgreSQL", [/^pg$/, /^psycopg/, /^postgres$/, /^asyncpg$/], /\.sql$/],
  ["AWS CDK", [/^aws-cdk-lib$/, /^aws-cdk$/], /(^|\/)cdk\.json$/],
  ["AWS SAM", [], /(^|\/)(template\.ya?ml|samconfig\.toml)$/],
  ["AWS Lambda", [/^aws-lambda-powertools$/, /^@types\/aws-lambda$/], /lambda_handler\.py$/],
  ["Docker", [], /(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/],
  ["Terraform", [], /\.tf$/],
  ["Vercel", [/^@vercel\//], /(^|\/)vercel\.json$/],
  ["Google Cloud Run", [], /(^|\/)(cloudbuild\.ya?ml|service\.ya?ml)$/],
  ["Render", [], /(^|\/)render\.ya?ml$/],
  ["Firebase", [/^firebase(-admin)?$/], /(^|\/)firebase\.json$/],
  ["GitHub Actions", [], /^\.github\/workflows\/.+\.ya?ml$/],
  ["Playwright", [/^@playwright\/test$/, /^playwright$/], null],
  ["Vitest", [/^vitest$/], null],
  ["Jest", [/^jest$/], null],
  ["pytest", [/^pytest$/], /(^|\/)(pytest\.ini|conftest\.py)$/],
  ["Apache Airflow", [/^apache-airflow$/], null],
  ["Apache OpenNLP", [], /opennlp/i],
];
const AGENT_FRAMEWORKS = [
  ["LangChain", [/^langchain/, /^@langchain\//]],
  ["LangGraph", [/^langgraph/, /^@langchain\/langgraph/]],
  ["LlamaIndex", [/^llama-index/, /^llamaindex$/]],
  ["CrewAI", [/^crewai/]],
  ["AutoGen", [/^autogen/, /^pyautogen$/, /^ag2$/]],
  ["OpenAI Agents SDK", [/^openai-agents$/, /^@openai\/agents$/]],
  ["Claude Agent SDK", [/^claude-agent-sdk$/, /^@anthropic-ai\/claude-agent-sdk$/]],
  ["Strands Agents", [/^strands-agents/]],
  ["Vercel AI SDK", [/^ai$/, /^@ai-sdk\//]],
  ["Model Context Protocol", [/^@modelcontextprotocol\//, /^mcp$/, /^fastmcp$/]],
  ["DSPy", [/^dspy/]],
  ["Pydantic AI", [/^pydantic-ai/]],
];
const VECTOR_STORES = [
  ["pgvector", [/^pgvector$/], /\bvector\(\d+\)|create extension[^;]*vector/i],
  ["Pinecone", [/^@pinecone-database\//, /^pinecone/], null],
  ["Chroma", [/^chromadb$/], null],
  ["FAISS", [/^faiss/], null],
  ["Qdrant", [/^qdrant/, /^@qdrant\//], null],
  ["Weaviate", [/^weaviate/], null],
  ["OpenSearch", [/^opensearch-py$/, /^@opensearch-project\//], null],
  ["LanceDB", [/^lancedb$/, /^@lancedb\//], null],
];
const ML_TOOLING = [
  ["PyTorch", [/^torch$/]],
  ["TensorFlow", [/^tensorflow/]],
  ["JAX", [/^jax$/]],
  ["scikit-learn", [/^scikit-learn$/, /^sklearn$/]],
  ["Transformers", [/^transformers$/]],
  ["PEFT / LoRA", [/^peft$/]],
  ["Axolotl", [/^axolotl$/]],
  ["Unsloth", [/^unsloth/]],
  ["vLLM", [/^vllm$/]],
  ["MLflow", [/^mlflow$/]],
  ["Weights & Biases", [/^wandb$/]],
  ["Kaggle", [/^kaggle$/]],
  ["NumPy", [/^numpy$/]],
  ["pandas", [/^pandas$/]],
  ["OpenCV", [/^opencv/]],
  ["Rasterio / GDAL", [/^rasterio$/, /^gdal$/]],
  ["sentence-transformers", [/^sentence-transformers$/]],
];
const OBSERVABILITY = [
  ["LangSmith", [/^langsmith$/]],
  ["Langfuse", [/^langfuse/]],
  ["Sentry", [/^@sentry\//, /^sentry-sdk$/]],
  ["PostHog", [/^posthog/]],
  ["OpenTelemetry", [/^@opentelemetry\//, /^opentelemetry-/]],
  ["Bedrock Guardrails", [], /guardrailIdentifier|guardrail_identifier|ApplyGuardrail/],
  ["Arize Phoenix", [/^arize-phoenix/]],
];

const hasDep = (deps, patterns) => [...deps].some((dep) => patterns.some((pattern) => pattern.test(dep)));

function detectList(list, deps, files, root, { contentPattern = false } = {}) {
  const found = [];
  for (const [label, patterns, extra] of list) {
    if (hasDep(deps, patterns ?? [])) found.push(label);
    else if (extra instanceof RegExp) {
      if (contentPattern) {
        const hit = files.some((file) => /\.(sql|py|[cm]?[jt]sx?)$/.test(file) && !GENERATED.test(file) && extra.test(read(root, file)));
        if (hit) found.push(label);
      } else if (files.some((file) => extra.test(file))) found.push(label);
    }
  }
  return found;
}

export const MODEL_ID =
  /\b(claude-(?:opus|sonnet|haiku|fable|instant|[0-9])[a-z0-9.-]*|gpt-(?:oss-)?[0-9][a-z0-9.-]*|gpt-4o[a-z0-9.-]*|o[134](?:-mini|-pro)?(?=["'\s])|gemini-[0-9][a-z0-9.-]*|amazon\.(?:nova|titan)[a-z0-9.:-]*|meta\.llama[a-z0-9.:-]*|mistral\.[a-z0-9.:-]+|llama-?3[a-z0-9.-]*|qwen[0-9.]*-[a-z0-9.-]+|deepseek-[a-z0-9.-]+|text-embedding-[a-z0-9-]+|whisper-[a-z0-9-]+)\b/gi;

/** Model IDs named in source and config, lower-cased, trailing punctuation removed. */
export function modelIds(root, files) {
  const ids = new Set();
  for (const file of files) {
    if (!/\.(m?[jt]sx?|py|ya?ml|json|toml|env\.example)$/.test(file) || GENERATED.test(file) || /package(-lock)?\.json$/.test(file)) continue;
    for (const match of read(root, file).matchAll(MODEL_ID)) {
      // Bedrock version suffixes (openai.gpt-oss-20b-1:0) name the same model as gpt-oss-20b.
      const id = trimEndChars(match[1].toLowerCase(), ".:-").replace(/^(gpt-oss-\d+b)-\d+(?::\d+)?$/, "$1");
      if (id.length > 3 && !/\*|\$\{/.test(id)) ids.add(id);
    }
  }
  return ids;
}

/** Claude Code / Codex plugins, skills, MCP servers and OpenAI plugin manifests. */
export function plugins(root, files) {
  const result = { claudePlugins: [], claudeSkills: [], codexPlugins: [], openaiManifests: [], mcpServers: [], mcpTools: 0 };
  for (const file of files) {
    if (/(^|\/)\.claude-plugin\/plugin\.json$/.test(file)) result.claudePlugins.push(file);
    else if (/(^|\/)SKILL\.md$/.test(file)) result.claudeSkills.push(file);
    else if (/(^|\/)\.codex-plugin\/plugin\.json$/.test(file) || /(^|\/)\.codex\/plugins?\//.test(file)) result.codexPlugins.push(file);
    else if (/(^|\/)(\.well-known\/)?ai-plugin\.json$/.test(file)) result.openaiManifests.push(file);
    if (!/\.(m?[jt]s|py)$/.test(file) || isTestFile(file) || GENERATED.test(file)) continue;
    const text = read(root, file);
    if (/@modelcontextprotocol\/sdk\/server|from mcp\.server|FastMCP\(|McpServer\(|["']tools\/list["']/.test(text)) {
      result.mcpServers.push(file);
      result.mcpTools += (text.match(/\.(registerTool|tool)\(\s*["'`]|@(mcp|server)\.tool\(/g) ?? []).length;
    }
  }
  return result;
}

/** Signals that a repository ships an app, and where. */
export function appSignals(root, files) {
  const text = files
    .filter((file) => /\.(md|json|ts|tsx|js|mjs|html|ya?ml)$/.test(file) && !GENERATED.test(file))
    .slice(0, 4000)
    .map((file) => read(root, file))
    .join("\n");
  const playIds = new Set([...text.matchAll(/play\.google\.com\/store\/apps\/details\?id=([A-Za-z0-9_.]+)/g)].map((m) => m[1]));
  const appStoreIds = new Set([...text.matchAll(/apps\.apple\.com\/[a-z/-]*app\/[^\s)"']*?\/?id(\d{6,})/g)].map((m) => m[1]));
  // Store identifiers declared by the native projects; whether they are released is checked live by the collector.
  const androidIds = new Set();
  const iosBundleIds = new Set();
  for (const file of files) {
    if (/(^|\/)android\/app\/build\.gradle(\.kts)?$/.test(file))
      for (const m of read(root, file).matchAll(/applicationId[\s=]*["']([A-Za-z0-9_.]+)["']/g)) androidIds.add(m[1]);
    if (/(^|\/)capacitor\.config\.(ts|js|json)$/.test(file)) {
      const id = read(root, file).match(/["']?appId["']?\s*:\s*["']([A-Za-z0-9_.-]+)["']/)?.[1];
      if (id) {
        if (files.some((f) => /(^|\/)android\/app\//.test(f))) androidIds.add(id);
        if (files.some((f) => /(^|\/)ios\/App\//.test(f))) iosBundleIds.add(id);
      }
    }
    if (/\.pbxproj$/.test(file))
      for (const m of read(root, file).matchAll(/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([A-Za-z0-9_.-]+)"?;/g)) iosBundleIds.add(m[1]);
  }
  return {
    androidIds: [...androidIds],
    iosBundleIds: [...iosBundleIds],
    androidProject: files.some((file) => /(^|\/)android\/app\/build\.gradle(\.kts)?$/.test(file)),
    iosProject: files.some((file) => /(^|\/)ios\/.+\.xcodeproj\//.test(file) || /(^|\/)ios\/App\/App\//.test(file)),
    playStore: [...playIds],
    appStore: [...appStoreIds],
  };
}

export const walkthroughDocs = (files) => files.filter((file) => /walk-?through/i.test(basename(file)) && /\.(md|mdx|pdf|html)$/i.test(file));

/**
 * A repository is a copy (backup, mirror, older snapshot) when more than half of its code bytes are files already
 * counted elsewhere or files at paths an earlier repository already had.
 */
export const isCopyScan = (scan) => {
  const total = (scan?.bytes ?? 0) + (scan?.duplicateBytes ?? 0);
  return total > 0 && (scan.duplicateBytes ?? 0) + (scan.pathOverlapBytes ?? 0) > total / 2;
};

/**
 * Publishes a kept repository's file hashes and code paths, so later repositories skip or flag its copies.
 * `seenPaths` maps each path to every kept repository (`key`) that had it.
 */
export function rememberScan(scan, { seen, seenPaths, key = "earlier" }) {
  for (const hash of scan?.hashes ?? []) seen?.add(hash);
  if (!seenPaths) return;
  for (const file of scan?.codePaths ?? []) {
    if (!seenPaths.has(file)) seenPaths.set(file, new Set());
    seenPaths.get(file).add(key);
  }
}

/** Places code reads a named setting from the environment, or a workflow reads a repository secret. */
const SETTING_READS = [
  /\benv\.([A-Z][A-Z0-9_]{2,})\b/g, // process.env.X, import.meta.env.X, env.X
  /\benv\[\s*["'`]([A-Z][A-Z0-9_]{2,})["'`]\s*\]/g,
  /\bos\.environ(?:\.get)?\s*[[(]\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
  /\bos\.getenv\(\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
  /\bDeno\.env\.get\(\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
  /\bsecrets\.([A-Z][A-Z0-9_]{2,})\b/g,
];

/**
 * A setting whose name says it holds a credential: an API key, token, secret, password, DSN or service account.
 * Identifiers and locations beside a key (KEY_ID, KEY_ALIAS, *_URL, *_PATH) are not credentials, except an AWS
 * access key id and a webhook URL, which grant access on their own. GitHub's automatic GITHUB_TOKEN is not counted.
 */
export function isCredentialName(name) {
  if (name === "GITHUB_TOKEN" || /^(ACTIONS|RUNNER|GIT_CONFIG)_/.test(name)) return false;
  // "Key" as in a lookup or identifier key, not a credential.
  if (/(^|_)(TEAM|PROJECT|PARTITION|CACHE|IDEMPOTENCY|SORT|PRIMARY|ROUTING|LOOKUP|STORAGE|OBJECT)_KEY$/.test(name)) return false;
  if (/(^|_)(ACCESS_KEY_ID|WEBHOOK_URL)$/.test(name)) return true;
  if (/_(ID|ALIAS|NAME|PATH|FILE|URL|URI|HOST|REGION|EXISTS|COUNT|LENGTH|TTL)$/.test(name)) return false;
  return /(^|_)(KEY|SECRET|TOKEN|PASSWORD|PASS|DSN|CREDENTIALS?|SERVICE_ACCOUNT(_JSON)?|KEYSTORE(_BASE64)?)(_|$)/.test(name);
}

/**
 * Credential names a repository reads: in source, live tests, GitHub workflows and .env examples. Unit tests are
 * left out (their keys are fakes, and a scanner's own fixtures would count themselves). Returns name -> files.
 */
export function credentialKeys(root, files) {
  const keys = {};
  const add = (name, file) => {
    if (!isCredentialName(name)) return;
    const list = (keys[name] ??= []);
    if (!list.includes(file)) list.push(file);
  };
  for (const file of files) {
    const workflow = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(file);
    const example = /(^|\/)\.env(\.[\w-]+)?\.(example|sample|template)$|(^|\/)\.env\.example$/.test(file);
    const source = /\.([cm]?[jt]sx?|py|go|rb|java|kt|swift)$/.test(file) && !GENERATED.test(file) && (!isTestFile(file) || isLiveTestFile(file));
    if (!workflow && !example && !source) continue;
    const text = read(root, file);
    if (!text) continue;
    if (example) {
      for (const match of text.matchAll(/^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]{2,})[ \t]*=/gm)) add(match[1], file);
      continue;
    }
    for (const pattern of SETTING_READS) for (const match of text.matchAll(pattern)) add(match[1], file);
  }
  return keys;
}

/** The provider a credential belongs to: its live-test key pattern, else a name that starts with the provider. */
export function keyProvider(fullName) {
  for (const [id, pattern] of Object.entries(LIVE_ENV)) if (pattern.test(fullName)) return id;
  // Framework prefixes that expose a setting to the browser: NEXT_PUBLIC_SUPABASE_... is a Supabase key.
  const name = fullName.replace(/^(NEXT_PUBLIC|VITE|EXPO_PUBLIC|REACT_APP|PUBLIC)_/, "");
  const prefixes = { GOOGLE_PLAY: "google-cloud", GOOGLE_CLIENT: "google-cloud", GOOGLE_OAUTH: "google-cloud", GCP: "google-cloud", GEMINI: "google-ai", HF: "huggingface", HUGGINGFACE: "huggingface", WHATSAPP: "meta", META: "meta", AZURE: "microsoft-graph", MICROSOFT: "microsoft-graph", LANGCHAIN: "langsmith" };
  for (const [prefix, id] of Object.entries(prefixes)) if (name === prefix || name.startsWith(`${prefix}_`)) return id;
  for (const provider of PROVIDERS) {
    const prefix = provider.id.toUpperCase().replace(/-/g, "_");
    if (name === prefix || name.startsWith(`${prefix}_`)) return provider.id;
  }
  return null;
}

// Path overlap only shows a relationship when one earlier repository shares at least this many code files: a
// snapshot shares hundreds, unrelated projects share a few template paths such as src/index.ts.
export const MIN_SHARED_PATHS = 10;

/**
 * Full scan of one repository tree. Pass the same `seen` set to every repository of a run so a file whose exact
 * contents were already counted (a backup, mirror or copied folder) is not counted again; its size goes to
 * duplicateBytes instead. `seenPaths` (also shared) maps code file paths to the repository that had them, so pathOverlapBytes measures how much of
 * this repository's new code sits at paths an earlier repository already had: an older snapshot of a project.
 */
export function scanRepo(root, { seen, seenPaths } = {}) {
  const files = listFiles(root);
  let apiFiles;
  const deps = dependencies(root, files);
  const languages = {};
  let bytes = 0;
  let duplicateBytes = 0;
  let duplicateFiles = 0; // files byte-identical to one in an earlier repository
  const overlapBy = new Map(); // earlier repository key -> { files, bytes }
  const codePaths = [];
  const tests = { files: 0, cases: 0, liveFiles: 0 };
  let notebooks = 0;
  const docs = { files: 0, lines: 0, bytes: 0 };
  // Only files counted in an EARLIER, kept repository are skipped: identical files inside one repository (template
  // pages, generated stubs) count normally. The scan only reads the shared sets; rememberScan publishes this
  // repository's hashes and paths once the caller has kept it. Docs and code hash in separate namespaces.
  const ownHashes = new Set();
  // Fingerprints raw bytes: decoding can turn different byte sequences into the same replacement text.
  const firstSeen = (file, namespace) => {
    if (!seen) return true;
    let raw;
    try {
      raw = readFileSync(join(root, file));
    } catch {
      return true; // unreadable: never claimed as a duplicate
    }
    const hash = `${namespace}:${createHash("sha256").update(raw).digest("hex")}`;
    if (seen.has(hash)) return false;
    ownHashes.add(hash);
    return true;
  };
  for (const file of files) {
    const ext = extname(file).toLowerCase();
    if (DOCS.has(ext)) {
      let size = 0;
      try {
        size = statSync(join(root, file)).size;
      } catch {
        continue;
      }
      if (size > MAX_SCAN_BYTES) continue;
      const text = read(root, file);
      if (!firstSeen(file, "doc")) continue;
      docs.files += 1;
      docs.bytes += size;
      docs.lines += text.split("\n").filter((line) => line.trim()).length;
      continue;
    }
    if (!COUNTED.has(ext) || GENERATED.test(file)) continue;
    const [language, prefixes] = LANGUAGES[ext];
    let size = 0;
    try {
      size = statSync(join(root, file)).size;
    } catch {
      continue;
    }
    if (size > MAX_SCAN_BYTES) continue;
    const text = read(root, file);
    codePaths.push(file);
    const fresh = firstSeen(file, "code");
    // Every shared path counts toward the minimum, identical ones included; only changed files add overlap bytes,
    // since identical ones already count as duplicateBytes.
    for (const owner of seenPaths?.get(file) ?? []) {
      const entry = overlapBy.get(owner) ?? { files: 0, bytes: 0 };
      entry.files += 1;
      if (fresh) entry.bytes += size;
      overlapBy.set(owner, entry);
    }
    if (!fresh) {
      duplicateBytes += size;
      duplicateFiles += 1;
      continue;
    }
    const lines = ext === ".ipynb" ? notebookLines(text) : countLines(text, prefixes);
    if (ext === ".ipynb") notebooks += 1;
    bytes += size;
    const entry = (languages[language] ??= { files: 0, code: 0, comment: 0, blank: 0 });
    entry.files += 1;
    entry.code += lines.code;
    entry.comment += lines.comment;
    entry.blank += lines.blank;
    if (isTestFile(file) && !/\.(ya?ml|css|html)$/.test(file)) {
      tests.files += 1;
      tests.cases += countTestCases(text, file);
      if (isLiveTestFile(file)) tests.liveFiles += 1;
    }
  }
  return {
    hashes: ownHashes,
    codePaths,
    files: files.length,
    bytes,
    duplicateBytes,
    duplicateFiles,
    pathOverlapBytes: Math.max(0, ...[...overlapBy.values()].filter((o) => o.files >= MIN_SHARED_PATHS).map((o) => o.bytes)),
    languages,
    docs,
    tests,
    notebooks,
    apis: apiUsage(root, files, deps, (apiFiles = {})),
    apiFiles,
    keys: credentialKeys(root, files),
    stack: detectList(STACK, deps, files, root),
    agentFrameworks: detectList(AGENT_FRAMEWORKS, deps, files, root),
    vectorStores: detectList(VECTOR_STORES, deps, files, root, { contentPattern: true }),
    mlTooling: detectList(ML_TOOLING, deps, files, root),
    observability: detectList(OBSERVABILITY, deps, files, root, { contentPattern: true }),
    models: [...modelIds(root, files)].sort(byText),
    plugins: plugins(root, files),
    apps: appSignals(root, files),
    walkthroughs: walkthroughDocs(files),
    workflows: files.filter((file) => /^\.github\/workflows\/.+\.ya?ml$/.test(file)),
    codeql: files.some((file) => /^\.github\/workflows\/.*codeql.*\.ya?ml$/i.test(file)),
    dependabot: files.some((file) => /^\.github\/dependabot\.ya?ml$/.test(file)),
    agentsInstructions: files.filter((file) => /(^|\/)(CLAUDE|AGENTS|GEMINI)\.md$/.test(file)).length,
  };
}

// ---- Agent attribution, from commit messages and pull request bodies ----

const AGENT_MARKERS = [
  ["Claude", /co-authored-by:\s*claude|generated with \[claude code\]|noreply@anthropic\.com|(^|[\s<+])claude\[bot\]/im],
  ["Codex", /co-authored-by:\s*codex|chatgpt-codex-connector|codex@openai\.com|generated (with|by) codex/im],
  ["Copilot", /co-authored-by:\s*copilot|^copilot(-swe-agent)?(\[bot\])?$|copilot-swe-agent/im],
  ["Cursor", /co-authored-by:\s*cursor|cursoragent@cursor\.com/im],
  ["Gemini", /co-authored-by:\s*gemini|gemini-code-assist/im],
  ["Devin", /devin-ai-integration/im],
];

/** The agents that wrote or co-wrote a commit or pull request. */
export function agentsIn(text, author = "") {
  const found = [];
  for (const [name, pattern] of AGENT_MARKERS) if (pattern.test(text) || pattern.test(author)) found.push(name);
  return found;
}

/** ISO week key, e.g. 2026-W49. */
export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * Highest count per day, ISO week and month. Items: { at: ISO string, key?: string } where key, when given,
 * is counted once per period (distinct agents, distinct sessions).
 */
export function maxPerPeriod(items, timeZoneOffsetMinutes = 330) {
  const buckets = { day: new Map(), week: new Map(), month: new Map() };
  let counter = 0;
  for (const item of items) {
    counter += 1;
    const local = new Date(new Date(item.at).getTime() + timeZoneOffsetMinutes * 60_000);
    if (Number.isNaN(local.getTime())) continue;
    const keys = { day: local.toISOString().slice(0, 10), week: isoWeek(local), month: local.toISOString().slice(0, 7) };
    for (const period of Object.keys(buckets)) {
      const set = buckets[period].get(keys[period]) ?? new Set();
      set.add(item.key ?? `#${counter}`);
      buckets[period].set(keys[period], set);
    }
  }
  const best = (map) => {
    let max = { count: 0, period: null };
    for (const [period, set] of map) if (set.size > max.count) max = { count: set.size, period };
    return max;
  };
  return { day: best(buckets.day), week: best(buckets.week), month: best(buckets.month) };
}

/** Current and longest streak of days with at least one contribution. Days: [{ date, count }] in order. */
export function streaks(days, today) {
  let longest = 0;
  let run = 0;
  for (const day of days) {
    run = day.count > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  let current = 0;
  const ordered = days.filter((day) => day.date <= today);
  let i = ordered.length - 1;
  if (i >= 0 && ordered[i].count === 0 && ordered[i].date === today) i -= 1; // today may not have started yet
  for (; i >= 0 && ordered[i].count > 0; i -= 1) current += 1;
  return { current, longest };
}

/** Whole months between two dates. */
export function monthsBetween(fromIso, toIso) {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) months -= 1;
  return Math.max(0, months);
}

/** Hackathon names from portfolio.yml: uncommented "- name:" entries under "hackathons:". */
export function portfolioHackathons(text) {
  const names = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line) && !line.startsWith("#")) inSection = /^hackathons:\s*$/.test(line);
    const entry = line.trim();
    if (!inSection || !entry.startsWith("-")) continue;
    const rest = entry.slice(1).trimStart();
    if (!rest.startsWith("name:")) continue;
    const value = rest.slice(5).trim().replace(/^["']/, "").replace(/["']$/, "");
    if (value) names.push(value);
  }
  return names;
}

/** Conventional Commits feature title: feat: / feat(scope): / feat!:. */
export const isFeatureTitle = (title) => /^feat(\([^)]*\))?!?:/i.test(title.trim());
