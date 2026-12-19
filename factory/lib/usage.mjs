// Usage log and daily limits for model calls.
//
// Each agent call appends one line to .factory/usage.jsonl (it is not in git, and
// it is not in runs/, so it stays when you delete old runs). Days use this
// computer's time zone.
//
// Limits (environment variables; empty or 0 means no limit):
//   FACTORY_DAILY_BUDGET_USD    estimated cost for each day     (default 5)
//   FACTORY_DAILY_TOKEN_LIMIT   input + output tokens for each day (default 2000000)
//   FACTORY_DAILY_RUN_LIMIT     runs with agents for each day   (default 20)
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ROOT } from "./workspace.mjs";

export const USAGE_FILE = process.env.FACTORY_USAGE_FILE || join(ROOT, ".factory", "usage.jsonl");

const DEFAULTS = { budgetUsd: 5, tokens: 2_000_000, runs: 20 };

export function limits(env = process.env) {
  const num = (v, d) => (v === undefined || v === "" ? d : Number(v));
  return {
    budgetUsd: num(env.FACTORY_DAILY_BUDGET_USD, DEFAULTS.budgetUsd),
    tokens: num(env.FACTORY_DAILY_TOKEN_LIMIT, DEFAULTS.tokens),
    runs: num(env.FACTORY_DAILY_RUN_LIMIT, DEFAULTS.runs),
  };
}

/** Append one record: { runId, slug, provider, model, agent, inputTokens, outputTokens, costUsd, priced }. */
export async function recordUsage(record, file = USAGE_FILE) {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...record }) + "\n");
}

export async function readUsage(file = USAGE_FILE) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** Local calendar day, YYYY-MM-DD. */
export function localDay(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function empty() {
  return { runs: new Set(), calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedCalls: 0 };
}
function add(bucket, r) {
  bucket.runs.add(r.runId);
  bucket.calls++;
  bucket.inputTokens += r.inputTokens ?? 0;
  bucket.outputTokens += r.outputTokens ?? 0;
  bucket.costUsd += r.costUsd ?? 0;
  if (r.priced === false) bucket.unpricedCalls++;
}
function finish(bucket) {
  return { ...bucket, runs: bucket.runs.size, tokens: bucket.inputTokens + bucket.outputTokens };
}

/** Totals for today, the last 7 days, all time, each of the last 7 days, and each model. */
export function summarize(records, now = new Date()) {
  const today = localDay(now);
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - 6);
  const week = localDay(weekStart);
  const b = { today: empty(), last7: empty(), total: empty() };
  const days = new Map();
  const models = new Map();
  for (const r of records) {
    const day = localDay(r.at);
    add(b.total, r);
    if (day >= week) {
      add(b.last7, r);
      if (!days.has(day)) days.set(day, empty());
      add(days.get(day), r);
    }
    if (day === today) add(b.today, r);
    const key = `${r.provider ?? "?"} ${r.model ?? "?"}`;
    if (!models.has(key)) models.set(key, empty());
    add(models.get(key), r);
  }
  return {
    today: finish(b.today),
    last7: finish(b.last7),
    total: finish(b.total),
    days: [...days.entries()].sort().map(([day, v]) => ({ day, ...finish(v) })),
    models: [...models.entries()].map(([model, v]) => ({ model, ...finish(v) })),
  };
}

/** Problems that block a new run with agents. Empty if the run can start. */
export function limitProblems(today, lim = limits()) {
  const out = [];
  if (lim.budgetUsd > 0 && today.costUsd >= lim.budgetUsd) out.push(`today's estimated cost $${today.costUsd.toFixed(2)} reached the daily budget $${lim.budgetUsd.toFixed(2)} (FACTORY_DAILY_BUDGET_USD)`);
  if (lim.tokens > 0 && today.tokens >= lim.tokens) out.push(`today's tokens ${today.tokens.toLocaleString("en-US")} reached the daily limit ${lim.tokens.toLocaleString("en-US")} (FACTORY_DAILY_TOKEN_LIMIT)`);
  if (lim.runs > 0 && today.runs >= lim.runs) out.push(`today's runs ${today.runs} reached the daily limit ${lim.runs} (FACTORY_DAILY_RUN_LIMIT)`);
  return out;
}

/** What is left today, for the run's budget. Infinity where there is no limit. */
export function remainingToday(today, lim = limits()) {
  return {
    costUsd: lim.budgetUsd > 0 ? Math.max(0, lim.budgetUsd - today.costUsd) : Infinity,
    tokens: lim.tokens > 0 ? Math.max(0, lim.tokens - today.tokens) : Infinity,
  };
}

export async function todayStatus(file = USAGE_FILE) {
  const s = summarize(await readUsage(file));
  const lim = limits();
  return { today: s.today, limits: lim, remaining: remainingToday(s.today, lim), blocked: limitProblems(s.today, lim) };
}
