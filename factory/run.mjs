#!/usr/bin/env node
// The factory orchestrator.
//
//   node factory/run.mjs <spec.json> [--no-agent] [--max-loops 3] [--budget 5] [--from sites/<slug> | runs/<id>]
//
// Pipeline: validate -> workspace -> code agent -> checks -> review agent
//           -> fix loop (max N) -> awaiting human approval.
// --no-agent skips both agents: the template renders the spec as it is. Use it
// to test the pipeline without an API key.
// --from edits an existing portfolio: the run starts from that site, not from the
// template, and the code agent makes only the changes in the spec.
import { parseArgs } from "node:util";
import { join, relative } from "node:path";
import { writeFile } from "node:fs/promises";
import { loadSpec, validateSpec } from "./lib/validate.mjs";
import { createWorkspace, resolveSource, ROOT, TEMPLATE } from "./lib/workspace.mjs";
import { snapshot, writeChanges } from "./lib/changes.mjs";
import { cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { runChecks, formatChecks, run } from "./lib/checks.mjs";
import { rename, rm } from "node:fs/promises";
import { RunLog } from "./lib/log.mjs";
import { recordUsage, todayStatus } from "./lib/usage.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "no-agent": { type: "boolean", default: false },
    "max-loops": { type: "string", default: "3" },
    budget: { type: "string", default: "5" },
    from: { type: "string" },
  },
});

const specPath = positionals[0];
if (!specPath) {
  console.error("Usage: node factory/run.mjs <spec.json> [--no-agent] [--max-loops 3] [--budget 5] [--from sites/<slug> | runs/<id>]");
  process.exit(2);
}
const maxLoops = Number(values["max-loops"]);
const budgetUsd = Number(values.budget);
const useAgents = !values["no-agent"];

// 1. Intake and validation.
const spec = await loadSpec(specPath);
const { ok: specOk, errors } = await validateSpec(spec);
if (!specOk) {
  console.error(`[factory] spec rejected:\n  - ${errors.join("\n  - ")}`);
  process.exit(1);
}

// 2. Workspace: a copy of the template, or of the existing site for an edit.
let source = null;
if (values.from) {
  try {
    source = await resolveSource(values.from);
  } catch (err) {
    console.error(`[factory] --from: ${err.message}`);
    process.exit(1);
  }
}
const edit = source ? { from: relative(ROOT, source.siteDir), earlierRequests: source.history } : null;
// A request that is already in the history (the same text) is not added again.
const requestsHistory = [...(source?.history ?? []), ...(spec.requests ?? []).filter((r) => !(source?.history ?? []).includes(r))];
const { id, runDir, siteDir } = await createWorkspace(spec, undefined, { from: source?.siteDir });
const log = new RunLog(runDir, { id, spec: relative(ROOT, specPath), slug: spec.slug, agents: useAgents, maxLoops, budgetUsd, editOf: edit?.from ?? null, requestsHistory });
await log.step("validate", { ok: true, summary: "spec is valid" });
await log.step("workspace", { ok: true, summary: edit ? `${relative(ROOT, siteDir)} (edit of ${edit.from})` : relative(ROOT, siteDir) });
console.log(`[factory] run id: ${id}`);

// The start point, to show what the run changed: the site before the agents, with the
// spec of the start point (the existing site's spec, or the template's example data).
const startDir = join(runDir, "start");
await snapshot(siteDir, startDir);
if (source) await writeFile(join(startDir, "src/data/spec.json"), JSON.stringify(source.spec, null, 2) + "\n");
else if (existsSync(join(TEMPLATE, "src/data/spec.json"))) await cp(join(TEMPLATE, "src/data/spec.json"), join(startDir, "src/data/spec.json"));
if (edit) console.log(`[factory] edit of ${edit.from} (${edit.earlierRequests.length} earlier requests)`);

// The run's budget is the smaller of --budget and what is left of today's limits.
let daily = { remaining: { costUsd: Infinity, tokens: Infinity } };
const runTokens = () => log.data.totals.inputTokens + log.data.totals.outputTokens;
const remaining = () => Math.max(0, Math.min(budgetUsd, daily.remaining.costUsd) - log.data.totals.costUsd);
const remainingTokens = () => Math.max(0, daily.remaining.tokens - runTokens());
const overBudget = () => useAgents && (remaining() <= 0.01 || remainingTokens() <= 0);

// The agents are loaded only when used, so --no-agent works without the SDK set up.
const agents = useAgents ? await import("./lib/agents.mjs") : null;
if (agents) {
  daily = await todayStatus();
  if (daily.blocked.length) {
    console.log(`[factory] daily limit reached, the run does not start:\n  - ${daily.blocked.join("\n  - ")}`);
    console.log("[factory] Run `npm run usage` to see the usage. Raise the limit or wait until tomorrow.");
    await log.finish("blocked-limit", { blocked: daily.blocked });
    console.log("\n[factory] status: blocked-limit");
    process.exit(1);
  }
  const t = daily.today;
  console.log(`[factory] today so far: $${t.costUsd.toFixed(2)} of $${daily.limits.budgetUsd || "no limit"}, ${t.tokens.toLocaleString("en-US")} of ${daily.limits.tokens ? daily.limits.tokens.toLocaleString("en-US") : "no limit"} tokens, ${t.runs} of ${daily.limits.runs || "no limit"} runs`);
  try {
    await agents.init();
  } catch (err) {
    // For example: no credentials, expired Google sign-in, or no access to the model.
    console.error(`[factory] the AI provider did not start: ${err.message}`);
    console.error("[factory] For Vertex AI, run `gcloud auth application-default login` again. Then start the run again.");
    await log.finish("failed-api", { error: err.message });
    console.log("\n[factory] status: failed-api");
    process.exit(1);
  }
  console.log(`[factory] provider: ${agents.PROVIDER}, model: ${agents.model()}`);
  Object.assign(log.data, { provider: agents.PROVIDER, model: agents.model() });
}

/** Add an agent step to the run log and to the usage log. */
async function agentStep(name, agent, fields) {
  await log.step(name, { ...fields, agent });
  await recordUsage({
    runId: id,
    slug: spec.slug,
    provider: agents.PROVIDER,
    model: agents.model(),
    agent: name.replace(/#\d+$/, ""),
    inputTokens: agent.inputTokens ?? 0,
    outputTokens: agent.outputTokens ?? 0,
    costUsd: agent.costUsd ?? 0,
    priced: agent.priced !== false,
  });
}

let defects = [];
let checkReport = "";
let checks;
let review = null;
let loop = 0;
let apiError = null;

for (loop = 1; loop <= maxLoops; loop++) {
  // 3. Code agent (first loop: build; later loops: fix).
  if (agents) {
    const { result, usage } = await agents.runCodeAgent(siteDir, spec, { edit, defects, checkReport, budgetUsd: remaining() * 0.7, tokenBudget: remainingTokens() * 0.8 });
    await agentStep(`code-agent#${loop}`, usage, { ok: usage.ok, summary: result.result?.slice(0, 500) || result.subtype });
    if (overBudget()) break;
    if (String(usage.subtype).startsWith("error_api")) {
      apiError = usage.subtype;
      break;
    }
  }

  // 4. Automated checks.
  console.log(`[factory] checks#${loop}: running (build, HTML, links, accessibility, screenshots)...`);
  checks = await runChecks(siteDir, { screenshotsDir: join(runDir, `screenshots-${loop}`) });
  checkReport = checks.ok ? "" : formatChecks(checks);
  await log.step(`checks#${loop}`, { ok: checks.ok, checks: checks.checks, summary: checks.checks.map((c) => `${c.name}=${c.ok ? "pass" : "fail"}`).join(" ") });

  if (!agents) break; // Nothing can fix a failure without the agents.

  // 5. Review agent (only when the checks pass; the code agent fixes check failures first).
  if (checks.ok) {
    const r = await agents.runReviewAgent(siteDir, spec, { edit, checkReport: formatChecks(checks), screenshots: checks.screenshots, budgetUsd: Math.min(1.5, remaining()) });
    review = r.review;
    await agentStep(`review-agent#${loop}`, r.usage, { ok: review.approved, review, summary: review.summary });
    if (review.approved) break;
    defects = review.defects;
  } else {
    defects = [];
  }
  if (overBudget()) break;
}

// 6. Result and human gate.
const passed = checks?.ok && (!agents || review?.approved);
const status = passed ? "awaiting-approval" : apiError ? "failed-api" : overBudget() ? (remainingTokens() <= 0 ? "failed-token-limit" : "failed-budget") : "failed";
// 7. Preview build: the same site with base /preview/<id>/, so that the intake
// server can serve it at http://127.0.0.1:<port>/preview/<id>/. Made for every run
// whose build passed, so a person can also look at a failed run.
let preview = null;
if (checks?.checks.find((c) => c.name === "build")?.ok) {
  const base = `/preview/${id}/`;
  const b = await run("npx", ["astro", "build"], { cwd: siteDir, env: { SITE_BASE: base } });
  if (b.code === 0) {
    await rm(join(runDir, "preview"), { recursive: true, force: true });
    await rename(join(siteDir, "dist"), join(runDir, "preview"));
    preview = { dir: relative(ROOT, join(runDir, "preview")), base };
  }
  await log.step("preview", { ok: Boolean(preview), summary: preview ? preview.dir : b.output.slice(-1000) });
}
await log.finish(status, { loops: Math.min(loop, maxLoops), review, preview });
await writeFile(join(runDir, "REPORT.md"), report());
await writeChanges(runDir, { startDir, siteDir, spec, edit, steps: log.data.steps, status });

if (checks && !checks.ok) console.log(`\n[factory] failed checks:\n${formatChecks(checks)}`);
console.log(`\n[factory] status: ${status}`);
console.log(`[factory] run log: ${relative(ROOT, join(runDir, "run.json"))}`);
console.log(`[factory] changes: ${relative(ROOT, join(runDir, "CHANGES.md"))} (line changes: ${relative(ROOT, join(runDir, "changes.diff"))})`);
console.log(`[factory] cost: $${log.data.totals.costUsd.toFixed(4)}, agent turns: ${log.data.totals.agentTurns}, time: ${(log.data.durationMs / 1000).toFixed(1)} s`);
if (preview) {
  console.log(`[factory] preview-ready: ${id}`);
  console.log(`\nPreview the site: start \`npm run intake\` and open http://127.0.0.1:${process.env.INTAKE_PORT || 4321}${preview.base}`);
}
if (passed) console.log(`Approve it:\n  npm run approve -- ${relative(ROOT, runDir)}`);
process.exit(passed ? 0 : 1);

function report() {
  const d = log.data;
  const lines = [
    `# Factory run ${d.id}`,
    "",
    `- Status: **${status}**`,
    `- Spec: \`${d.spec}\``,
    ...(edit ? [`- Edit of: \`${edit.from}\``] : []),
    `- Agents: ${useAgents ? `${d.provider} (${d.model})` : "off (--no-agent)"}`,
    `- Loops: ${Math.min(loop, maxLoops)} of ${maxLoops}`,
    `- Cost: $${d.totals.costUsd.toFixed(4)} (input ${d.totals.inputTokens} tokens, output ${d.totals.outputTokens} tokens)`,
    `- Time: ${(d.durationMs / 1000).toFixed(1)} s`,
    "",
    "## Checks",
    "",
    ...(checks?.checks ?? []).map((c) => (c.ok ? `- PASS ${c.name}: ${c.details}` : `- FAIL ${c.name}:\n\n\`\`\`\n${c.details}\n\`\`\``)),
  ];
  if (review) {
    lines.push("", "## Review", "", review.summary, "", ...review.defects.map((x) => `- [${x.severity}] ${x.page}: ${x.description}`));
  }
  return lines.join("\n") + "\n";
}
