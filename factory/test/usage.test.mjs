import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordUsage, readUsage, summarize, limits, limitProblems, remainingToday, localDay } from "../lib/usage.mjs";

test("usage records add up by day, week, and model", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "usage-")), "usage.jsonl");
  await recordUsage({ runId: "a", provider: "gemini", model: "gemini-2.5-pro", agent: "code-agent", inputTokens: 1000, outputTokens: 200, costUsd: 0.5 }, file);
  await recordUsage({ runId: "a", provider: "gemini", model: "gemini-2.5-pro", agent: "review-agent", inputTokens: 500, outputTokens: 100, costUsd: 0.25 }, file);
  await recordUsage({ runId: "b", provider: "gemini", model: "gemini-9-pro", agent: "code-agent", inputTokens: 10, outputTokens: 1, costUsd: 0, priced: false }, file);
  const records = await readUsage(file);
  assert.equal(records.length, 3);
  // An old record counts in the total only.
  records.push({ at: "2020-01-01T00:00:00Z", runId: "old", provider: "gemini", model: "gemini-2.5-pro", inputTokens: 5, outputTokens: 5, costUsd: 9 });
  const s = summarize(records);
  assert.equal(s.today.runs, 2);
  assert.equal(s.today.tokens, 1811);
  assert.equal(s.today.costUsd, 0.75);
  assert.equal(s.today.unpricedCalls, 1);
  assert.equal(s.last7.costUsd, 0.75);
  assert.equal(s.total.costUsd, 9.75);
  assert.equal(s.days.length, 1);
  assert.equal(s.days[0].day, localDay(new Date()));
  assert.equal(s.models.find((m) => m.model === "gemini gemini-2.5-pro").runs, 2);
});

test("a missing usage file means no usage", async () => {
  assert.deepEqual(await readUsage("/nonexistent/usage.jsonl"), []);
});

test("daily limits block new runs and give the run budget", () => {
  const lim = limits({ FACTORY_DAILY_BUDGET_USD: "2", FACTORY_DAILY_TOKEN_LIMIT: "1000", FACTORY_DAILY_RUN_LIMIT: "3" });
  assert.deepEqual(lim, { budgetUsd: 2, tokens: 1000, runs: 3 });
  assert.deepEqual(limitProblems({ costUsd: 1, tokens: 500, runs: 1 }, lim), []);
  const p = limitProblems({ costUsd: 2.5, tokens: 1000, runs: 3 }, lim);
  assert.equal(p.length, 3);
  assert.match(p[0], /FACTORY_DAILY_BUDGET_USD/);
  assert.deepEqual(remainingToday({ costUsd: 0.5, tokens: 400 }, lim), { costUsd: 1.5, tokens: 600 });
  const none = limits({ FACTORY_DAILY_BUDGET_USD: "0", FACTORY_DAILY_TOKEN_LIMIT: "0", FACTORY_DAILY_RUN_LIMIT: "0" });
  assert.deepEqual(limitProblems({ costUsd: 99, tokens: 1e9, runs: 99 }, none), []);
  assert.equal(remainingToday({ costUsd: 99, tokens: 1e9 }, none).costUsd, Infinity);
  assert.deepEqual(limits({}), { budgetUsd: 5, tokens: 2_000_000, runs: 20 });
});

test("the factory does not start a run when the daily limit is reached", async () => {
  const { spawnSync } = await import("node:child_process");
  const file = join(await mkdtemp(join(tmpdir(), "usage-")), "usage.jsonl");
  await recordUsage({ runId: "x", provider: "gemini", model: "m", agent: "code-agent", inputTokens: 10, outputTokens: 10, costUsd: 3 }, file);
  const r = spawnSync(process.execPath, ["factory/run.mjs", "specs/jane-doe.json"], {
    cwd: new URL("../..", import.meta.url).pathname,
    env: { ...process.env, FACTORY_USAGE_FILE: file, FACTORY_DAILY_BUDGET_USD: "2", GEMINI_API_KEY: "unused", FACTORY_PROVIDER: "gemini" },
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /daily limit reached/);
  assert.match(r.stdout, /status: blocked-limit/);
});
