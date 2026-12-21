import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { ROOT } from "./workspace.mjs";
import { REVIEW_SCHEMA } from "./review-schema.mjs";
import { editTask, editReviewNote } from "./edit-task.mjs";

const CHECK_SCRIPT = join(ROOT, "factory", "check-site.mjs");

export const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
export const model = () => MODEL;
export async function init() {
  return MODEL;
}


const prompt = (name) => readFile(join(ROOT, "prompts", `${name}.md`), "utf8");

/** Run one Agent SDK query to the end. Returns the result message plus a usage summary. */
async function runAgent(label, userPrompt, options) {
  let result;
  console.log(`[${label}] started with ${MODEL}...`);
  for await (const message of query({ prompt: userPrompt, options })) {
    if (message.type === "assistant") {
      for (const block of message.message.content ?? []) {
        if (block.type === "tool_use") console.log(`[${label}] tool: ${block.name} ${summarizeInput(block.input)}`);
      }
    }
    if (message.type === "result") result = message;
  }
  if (!result) throw new Error(`${label}: the agent returned no result`);
  const usage = {
    ok: result.subtype === "success" && !result.is_error,
    subtype: result.subtype,
    costUsd: result.total_cost_usd ?? 0,
    inputTokens: (result.usage?.input_tokens ?? 0) + (result.usage?.cache_read_input_tokens ?? 0) + (result.usage?.cache_creation_input_tokens ?? 0),
    outputTokens: result.usage?.output_tokens ?? 0,
    turns: result.num_turns ?? 0,
    durationMs: result.duration_ms ?? 0,
  };
  return { result, usage };
}

function summarizeInput(input = {}) {
  const v = input.file_path ?? input.command ?? input.pattern ?? "";
  return String(v).slice(0, 120);
}

/** Shared options. settingSources: [] keeps the user's own Claude settings out of factory runs. */
function baseOptions(siteDir, budgetUsd) {
  return {
    cwd: siteDir,
    model: MODEL,
    settingSources: [],
    permissionMode: "dontAsk",
    maxBudgetUsd: budgetUsd,
  };
}

/**
 * Code agent: edits the site in siteDir. `defects` is the list from the last
 * review and the failed checks; it is empty on the first loop.
 */
export async function runCodeAgent(siteDir, spec, { edit = null, defects = [], checkReport = "", budgetUsd = 2, maxTurns = 40 } = {}) {
  const system = await prompt("code-agent");
  const task = defects.length || checkReport
    ? `Fix these problems in the site. Keep all other work.\n\nFailed checks:\n${checkReport || "(none)"}\n\nReview defects:\n${defects.map((d, i) => `${i + 1}. [${d.severity}] ${d.page}: ${d.description} Fix: ${d.fix}`).join("\n") || "(none)"}`
    : edit
      ? editTask(spec, edit)
      : `Build the portfolio site for this specification:\n\n${JSON.stringify(spec, null, 2)}`;
  const finish = `\n\nBefore you finish, run \`node ${CHECK_SCRIPT}\` to run all the factory's checks, and fix every FAIL.`;
  return runAgent("code-agent", task + finish, {
    ...baseOptions(siteDir, budgetUsd),
    maxTurns,
    systemPrompt: { type: "preset", preset: "claude_code", append: system },
    allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(npx astro build)", "Bash(npx astro build:*)", "Bash(npm run build)", `Bash(node ${CHECK_SCRIPT})`],
    disallowedTools: [
      "WebFetch",
      "WebSearch",
      "Task",
      ...["package.json", "package-lock.json", "astro.config.mjs", "APPROVED_PACKAGES.md", "src/data/spec.json"].flatMap((f) => [`Edit(${f})`, `Write(${f})`]),
    ],
  });
}

/** Review agent: read-only. Returns { approved, defects, summary } plus usage. */
export async function runReviewAgent(siteDir, spec, { edit = null, checkReport, screenshots, budgetUsd = 1, maxTurns = 30 }) {
  const system = await prompt("review-agent");
  const task = `Today is ${new Date().toISOString().slice(0, 10)}. Do not report a date or year as wrong only because it is later than you expect.\n\n${editReviewNote(edit)}Specification:\n${JSON.stringify(spec, null, 2)}\n\nAutomated check report:\n${checkReport}\n\nScreenshots (open each one with the Read tool):\n${screenshots.join("\n")}`;
  const { result, usage } = await runAgent("review-agent", task, {
    ...baseOptions(siteDir, budgetUsd),
    maxTurns,
    systemPrompt: { type: "preset", preset: "claude_code", append: system },
    allowedTools: ["Read", "Glob", "Grep"],
    disallowedTools: ["Write", "Edit", "Bash", "WebFetch", "WebSearch", "Task"],
    additionalDirectories: [...new Set(screenshots.map((s) => s.slice(0, s.lastIndexOf("/"))))],
    outputFormat: { type: "json_schema", schema: REVIEW_SCHEMA },
  });
  const review = result.structured_output ?? safeParse(result.result);
  if (!review) {
    return { review: { approved: false, summary: `review agent returned no valid JSON (${result.subtype})`, defects: [] }, usage: { ...usage, ok: false } };
  }
  return { review, usage };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
