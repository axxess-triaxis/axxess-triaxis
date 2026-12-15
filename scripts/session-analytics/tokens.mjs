// Token usage and API-equivalent cost straight from Claude Code transcripts. No dependencies; Node 20+.
//
// Claude Code writes one API response across several transcript lines and repeats its `usage` on each, so
// summing every line overcounts (by ~2.6x on this machine). Each response is counted once, keyed by message id
// and request id. Its first lines can hold a partial output count (seen in subagents), so the highest is kept.
// Cost uses Anthropic first-party list prices; models not in PRICES are reported but not priced.
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** $ per million tokens: input, output, cache read, cache write (5-minute TTL), cache write (1-hour TTL). */
export const PRICES = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, write5m: 5, write1h: 8 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, write5m: 2.5, write1h: 4 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, write5m: 6.25, write1h: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, write5m: 0.125, write1h: 0.2 },
  "claude-haiku-4-5-20251001": { input: 1, output: 5, cacheRead: 0.1, write5m: 1.25, write1h: 2 },
};
export const PRICE_SOURCE =
  "Anthropic list prices (Claude API skill model table, cached 2026-11-03): cache writes 1.25x input (5 min) / 2x (1 h)";

const DAY = 86_400_000;
const empty = () => ({ responses: 0, input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0 });

export function costOf(model, t) {
  const p = PRICES[model];
  if (!p) return null;
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.write5m * p.write5m + t.write1h * p.write1h) / 1e6;
}

/** Accumulates one transcript line into `state`, if it is an assistant response; a repeat only raises its output count. */
export function addLine(state, line, now) {
  if (!line.includes('"usage"')) return;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const message = entry?.message;
  const usage = message?.usage;
  if (entry.type !== "assistant" || !usage || typeof usage !== "object" || message.model === "<synthetic>") return;
  const key = `${message.id}|${entry.requestId}`;
  const output = usage.output_tokens ?? 0;
  const seen = state.seen.get(key);
  if (seen) {
    if (output > seen.output) {
      for (const bucket of seen.buckets) bucket.output += output - seen.output;
      seen.output = output;
    }
    return;
  }
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const tokens = {
    responses: 1,
    input: usage.input_tokens ?? 0,
    output,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    write5m: (usage.cache_creation_input_tokens ?? 0) - write1h,
    write1h,
  };
  const age = now - Date.parse(entry.timestamp);
  const buckets = [state.models[message.model] ??= empty()];
  if (age <= 30 * DAY) buckets.push((state.last30[message.model] ??= empty()));
  if (age <= 7 * DAY) buckets.push((state.last7[message.model] ??= empty()));
  for (const bucket of buckets) for (const [k, v] of Object.entries(tokens)) bucket[k] += v;
  state.seen.set(key, { output, buckets });
}

export const newState = () => ({ seen: new Map(), models: {}, last30: {}, last7: {} });

/** Totals across models: tokens, priced cost and the models that could not be priced. */
export function totals(byModel) {
  const sum = empty();
  let cost = 0;
  const unpriced = [];
  for (const [model, t] of Object.entries(byModel)) {
    for (const k of Object.keys(sum)) sum[k] += t[k];
    const c = costOf(model, t);
    if (c === null) unpriced.push(model);
    else cost += c;
  }
  return { ...sum, cost, unpriced };
}

function* jsonlFiles(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* jsonlFiles(full);
    else if (entry.name.endsWith(".jsonl")) yield full;
  }
}

/** Reads every transcript under `projects` (main sessions and subagents). */
export async function countTokens(projects, now = Date.now()) {
  const state = newState();
  for (const file of jsonlFiles(projects)) {
    const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) addLine(state, line, now);
  }
  return state;
}
