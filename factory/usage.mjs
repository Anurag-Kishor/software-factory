#!/usr/bin/env node
// Show model usage from the usage log, and today's limits.
//   npm run usage            (table)
//   npm run usage -- --json  (machine-readable)
import { readUsage, summarize, limits, limitProblems, USAGE_FILE } from "./lib/usage.mjs";

const s = summarize(await readUsage());
const lim = limits();
if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ ...s, limits: lim, blocked: limitProblems(s.today, lim) }, null, 2));
  process.exit(0);
}

const usd = (n) => `$${n.toFixed(4)}`;
const tok = (n) => n.toLocaleString("en-US");
const pct = (v, max) => (max > 0 ? ` (${Math.round((v / max) * 100)}% of ${tok(max)})` : "");
const widths = [12, 6, 7, 14, 14, 12];
const row = (cols) => cols.map((c, i) => String(c).padEnd(widths[i] ?? 12)).join(" ");

console.log(`Usage log: ${USAGE_FILE}\n`);
console.log("Today");
console.log(`  cost:   ${usd(s.today.costUsd)}${lim.budgetUsd > 0 ? ` of $${lim.budgetUsd.toFixed(2)} (${Math.round((s.today.costUsd / lim.budgetUsd) * 100)}%)` : ""}`);
console.log(`  tokens: ${tok(s.today.tokens)}${pct(s.today.tokens, lim.tokens)}`);
console.log(`  runs:   ${s.today.runs}${pct(s.today.runs, lim.runs)}`);
const blocked = limitProblems(s.today, lim);
console.log(blocked.length ? `  NEW RUNS ARE BLOCKED: ${blocked.join("; ")}` : "  New runs are allowed.");

console.log("\nLast 7 days");
console.log("  " + row(["day", "runs", "calls", "input tokens", "output tokens", "cost"]));
for (const d of s.days) console.log("  " + row([d.day, d.runs, d.calls, tok(d.inputTokens), tok(d.outputTokens), usd(d.costUsd)]));
console.log("  " + row(["total", s.last7.runs, s.last7.calls, tok(s.last7.inputTokens), tok(s.last7.outputTokens), usd(s.last7.costUsd)]));

console.log("\nBy model (all time)");
for (const m of s.models) console.log(`  ${m.model}: ${m.runs} runs, ${tok(m.tokens)} tokens, ${usd(m.costUsd)}`);
if (s.total.unpricedCalls) {
  console.log(`\nNote: ${s.total.unpricedCalls} calls used a model with no known price, so their cost shows as $0. Set GEMINI_PRICE_INPUT_PER_MTOK and GEMINI_PRICE_OUTPUT_PER_MTOK.`);
}
console.log("\nThese costs are estimates from token counts. Your Google Cloud bill is the final number.");
