// Code agent and review agent on the Gemini API (@google/genai).
//
// The Claude provider gets its tool loop from the Claude Agent SDK. Gemini has
// no such harness, so this file has a small loop with 6 tools. All paths
// stay inside the site folder.
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep, basename } from "node:path";
import { GoogleGenAI } from "@google/genai";
import { ROOT } from "./workspace.mjs";
import { REVIEW_SCHEMA } from "./review-schema.mjs";
import { tmpdir } from "node:os";
import { run, runChecks, formatChecks } from "./checks.mjs";
import { editTask, editReviewNote } from "./edit-task.mjs";

// Two ways to reach Gemini:
//   1. Gemini API with an API key:   GEMINI_API_KEY
//   2. Vertex AI with your Google sign-in (Application Default Credentials from
//      `gcloud auth application-default login`): GOOGLE_CLOUD_PROJECT, and
//      optionally GOOGLE_CLOUD_LOCATION (default "global").
// If both are set, GEMINI_BACKEND=vertex or GEMINI_BACKEND=apikey chooses.
export function backend(env = process.env) {
  const choice = (env.GEMINI_BACKEND || "").toLowerCase();
  if (choice === "vertex" || choice === "apikey") return choice;
  if (choice) throw new Error(`GEMINI_BACKEND must be "vertex" or "apikey", not "${choice}"`);
  if (env.GEMINI_API_KEY) return "apikey";
  if (env.GOOGLE_CLOUD_PROJECT) return "vertex";
  throw new Error("Set GEMINI_API_KEY, or set GOOGLE_CLOUD_PROJECT and run `gcloud auth application-default login`.");
}

/** Options for the GoogleGenAI client. Vertex AI uses Application Default Credentials. */
export function clientOptions(env = process.env) {
  if (backend(env) === "apikey") {
    if (!env.GEMINI_API_KEY) throw new Error("GEMINI_BACKEND=apikey needs GEMINI_API_KEY");
    return { apiKey: env.GEMINI_API_KEY };
  }
  if (!env.GOOGLE_CLOUD_PROJECT) throw new Error("Vertex AI needs GOOGLE_CLOUD_PROJECT");
  return { vertexai: true, project: env.GOOGLE_CLOUD_PROJECT, location: env.GOOGLE_CLOUD_LOCATION || "global" };
}

// Set GEMINI_MODEL to pin a model. If it is not set, the factory asks the API
// for its model list and uses the newest stable "gemini-<version>-pro" model.
let resolvedModel = process.env.GEMINI_MODEL || null;
export const model = () => resolvedModel || "auto";

export async function init() {
  if (resolvedModel) {
    warnIfNoPrice(resolvedModel);
    return resolvedModel;
  }
  const names = [];
  const pager = await ai().models.list({ config: { pageSize: 100, queryBase: true } });
  for await (const m of pager) names.push(String(m.name ?? "").split("/").pop());
  resolvedModel = pickNewestPro(names);
  if (resolvedModel) warnIfNoPrice(resolvedModel);
  if (!resolvedModel) {
    throw new Error(`No "gemini-<version>-pro" model is in the list for this ${backend()} account. Set GEMINI_MODEL. Models found: ${names.slice(0, 20).join(", ")}`);
  }
  return resolvedModel;
}

/** From model IDs, pick the highest version of "gemini-<version>-pro" (no preview, experimental, or dated IDs). */
export function pickNewestPro(names) {
  const pros = names
    .map((n) => ({ n, m: /^gemini-(\d+(?:\.\d+)?)-pro$/.exec(n) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(b.m[1]) - Number(a.m[1]));
  return pros[0]?.n ?? null;
}

// Prices in USD for 1M tokens, for the run log and the --budget limit.
// These are list prices for prompts up to 200K tokens; check them on Google's
// pricing page. GEMINI_PRICE_INPUT_PER_MTOK and GEMINI_PRICE_OUTPUT_PER_MTOK
// override them. Thinking tokens count as output.
export const PRICES = {
  "gemini-2.5-pro": { input: 1.25, output: 10 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
};
export function prices(env = process.env, modelId = model()) {
  if (env.GEMINI_PRICE_INPUT_PER_MTOK || env.GEMINI_PRICE_OUTPUT_PER_MTOK) {
    return { input: Number(env.GEMINI_PRICE_INPUT_PER_MTOK || 0), output: Number(env.GEMINI_PRICE_OUTPUT_PER_MTOK || 0), source: "env" };
  }
  const p = PRICES[modelId];
  return p ? { ...p, source: "table" } : { input: 0, output: 0, source: "unknown" };
}

function warnIfNoPrice(modelId) {
  if (prices(process.env, modelId).source === "unknown") {
    console.warn(`[factory] no price for ${modelId}: the run log shows cost 0 and --budget does not apply. Set GEMINI_PRICE_INPUT_PER_MTOK and GEMINI_PRICE_OUTPUT_PER_MTOK.`);
  }
}

let client;
/** For tests: replace the Gemini client with a stub. */
export function setClient(c) {
  client = c;
}
function ai() {
  if (client) return client;
  // The factory retries by itself (see generate()), so that each retry shows in the log.
  client = new GoogleGenAI({ ...clientOptions(), httpOptions: { retryOptions: { attempts: 1 } } });
  return client;
}

const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 180_000);
const ATTEMPTS = 3;

/**
 * generateContent with a time limit and up to 3 attempts. Retries on a time-out,
 * a network error, HTTP 429 (rate limit or quota) and 5xx. Each failure is logged.
 */
export async function generate(label, request, { timeoutMs = TIMEOUT_MS, attempts = ATTEMPTS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await ai().models.generateContent({ ...request, config: { ...request.config, abortSignal: controller.signal } });
    } catch (err) {
      const timedOut = controller.signal.aborted;
      const status = err?.status;
      const retry = timedOut || status === 429 || (status >= 500 && status < 600) || (!status && err?.name !== "ApiError");
      const why = timedOut ? `no answer in ${Math.round(timeoutMs / 1000)} s` : `${status ?? "network error"}: ${String(err?.message ?? err).split("\n")[0].slice(0, 200)}`;
      if (!retry || attempt >= attempts) {
        throw new Error(`${label}: Gemini request failed after ${attempt} attempt(s) (${why})`);
      }
      const wait = Math.min(60_000, 5_000 * 2 ** (attempt - 1));
      console.log(`[${label}] attempt ${attempt} failed (${why}); retry in ${wait / 1000} s`);
      await sleep(wait);
    } finally {
      clearTimeout(timer);
    }
  }
}

const prompt = (name) => readFile(join(ROOT, "prompts", `${name}.md`), "utf8");

// Files the code agent must not change (see prompts/code-agent.md).
const READ_ONLY = new Set(["package.json", "package-lock.json", "astro.config.mjs", "APPROVED_PACKAGES.md", "src/data/spec.json"]);

/** Resolve a path from the model and make sure it stays inside siteDir. */
function safePath(siteDir, p) {
  const full = resolve(siteDir, String(p ?? "."));
  if (full !== siteDir && !full.startsWith(siteDir + sep)) throw new Error(`path is outside the site folder: ${p}`);
  const rel = relative(siteDir, full);
  if (rel.split(sep).includes("node_modules")) throw new Error("node_modules is not available");
  return { full, rel };
}

const TOOLS = [
  {
    name: "list_files",
    description: "List the files in a folder of the site, recursively. Skips node_modules, dist, and .astro.",
    parametersJsonSchema: { type: "object", properties: { path: { type: "string", description: "Folder, relative to the site root. Default: ." } } },
  },
  {
    name: "read_file",
    description: "Read a text file of the site.",
    parametersJsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "write_file",
    description: "Create or replace a text file of the site with the full content given.",
    parametersJsonSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  },
  {
    name: "edit_file",
    description: "Replace one exact, unique piece of text in a file.",
    parametersJsonSchema: {
      type: "object",
      properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" } },
      required: ["path", "old_text", "new_text"],
    },
  },
  {
    name: "run_checks",
    description: "Run all the factory's automated checks on the site (build, pages, HTML, links, accessibility with axe, layout). Returns PASS or FAIL for each check and the details of each failure. Run it before you finish.",
    parametersJsonSchema: { type: "object", properties: {} },
  },
  {
    name: "run_build",
    description: "Run `npx astro build` in the site and return the result and the last part of the output.",
    parametersJsonSchema: { type: "object", properties: {} },
  },
];

async function listFiles(dir, base) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".astro"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p, base)));
    else out.push(relative(base, p));
  }
  return out;
}

export async function callTool(siteDir, name, args = {}) {
  switch (name) {
    case "list_files": {
      const { full } = safePath(siteDir, args.path);
      return { files: await listFiles(full, siteDir) };
    }
    case "read_file": {
      const { full } = safePath(siteDir, args.path);
      return { content: await readFile(full, "utf8") };
    }
    case "write_file": {
      const { full, rel } = safePath(siteDir, args.path);
      if (READ_ONLY.has(rel)) throw new Error(`${rel} is read-only`);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, String(args.content ?? ""));
      return { ok: true };
    }
    case "edit_file": {
      const { full, rel } = safePath(siteDir, args.path);
      if (READ_ONLY.has(rel)) throw new Error(`${rel} is read-only`);
      const text = await readFile(full, "utf8");
      const count = text.split(args.old_text).length - 1;
      if (count !== 1) throw new Error(`old_text must occur exactly once; it occurs ${count} times`);
      await writeFile(full, text.replace(args.old_text, () => args.new_text));
      return { ok: true };
    }
    case "run_checks": {
      const result = await runChecks(siteDir, { screenshotsDir: join(tmpdir(), `factory-agent-checks-${process.pid}`) });
      return { ok: result.ok, report: formatChecks(result).slice(0, 8000) };
    }
    case "run_build": {
      const r = await run("npx", ["astro", "build"], { cwd: siteDir, env: { SITE_BASE: "/" } });
      return { ok: r.code === 0, output: r.output.slice(-4000) };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

function addUsage(usage, meta = {}) {
  const input = meta.promptTokenCount ?? 0;
  const output = (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0);
  const p = prices();
  usage.inputTokens += input;
  usage.outputTokens += output;
  usage.costUsd += (input * p.input + output * p.output) / 1e6;
}

const newUsage = () => ({ ok: false, subtype: "", costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0, durationMs: 0, priced: prices().source !== "unknown" });

/**
 * Code agent: a tool loop. Stops when the model answers with no tool call,
 * at maxTurns, or when the cost passes budgetUsd (only if prices are set).
 */
export async function runCodeAgent(siteDir, spec, { edit = null, defects = [], checkReport = "", budgetUsd = 2, tokenBudget = Infinity, maxTurns = 40 } = {}) {
  const started = Date.now();
  const usage = newUsage();
  const system = await prompt("code-agent");
  const today = `Today is ${new Date().toISOString().slice(0, 10)}.`;
  const task = defects.length || checkReport
    ? `Fix these problems in the site. Keep all other work.\n\nFailed checks:\n${checkReport || "(none)"}\n\nReview defects:\n${defects.map((d, i) => `${i + 1}. [${d.severity}] ${d.page}: ${d.description} Fix: ${d.fix}`).join("\n") || "(none)"}`
    : edit
      ? editTask(spec, edit)
      : `Build the portfolio site for this specification:\n\n${JSON.stringify(spec, null, 2)}`;
  const contents = [{ role: "user", parts: [{ text: `${today} ${task}\n\nUse the tools to read and change files. Use run_build to build. Before you finish, run run_checks and fix every FAIL.` }] }];
  let finalText = "";
  usage.subtype = "error_max_turns";

  while (usage.turns < maxTurns) {
    usage.turns++;
    const t0 = Date.now();
    console.log(`[code-agent] turn ${usage.turns}: waiting for ${model()}...`);
    let response;
    try {
      response = await generate("code-agent", {
        model: model(),
        contents,
        config: { systemInstruction: system, tools: [{ functionDeclarations: TOOLS }] },
      });
    } catch (err) {
      console.log(`[code-agent] ${err.message}`);
      usage.subtype = `error_api: ${err.message}`;
      break;
    }
    addUsage(usage, response.usageMetadata);
    console.log(`[code-agent] turn ${usage.turns}: answer in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const content = response.candidates?.[0]?.content;
    if (!content) {
      usage.subtype = `error_no_content (${response.candidates?.[0]?.finishReason ?? response.promptFeedback?.blockReason ?? "unknown"})`;
      break;
    }
    // Keep the model's turn unchanged: it can hold thought signatures that Gemini needs back.
    contents.push(content);
    const calls = response.functionCalls ?? [];
    if (calls.length === 0) {
      finalText = response.text ?? "";
      usage.subtype = "success";
      usage.ok = true;
      break;
    }
    const parts = [];
    for (const call of calls) {
      console.log(`[code-agent] tool: ${call.name} ${String(call.args?.path ?? "").slice(0, 120)}`);
      let result;
      try {
        result = await callTool(siteDir, call.name, call.args);
      } catch (err) {
        result = { error: err.message };
      }
      parts.push({ functionResponse: { id: call.id, name: call.name, response: result } });
    }
    contents.push({ role: "user", parts });
    if (prices().source !== "unknown" && usage.costUsd >= budgetUsd) {
      usage.subtype = "error_max_budget_usd";
      break;
    }
    if (usage.inputTokens + usage.outputTokens >= tokenBudget) {
      usage.subtype = "error_max_tokens";
      console.log(`[code-agent] stopped: the run reached its token budget (${Math.round(tokenBudget).toLocaleString("en-US")} tokens)`);
      break;
    }
  }
  usage.durationMs = Date.now() - started;
  return { result: { subtype: usage.subtype, result: finalText }, usage };
}

/**
 * Review agent: one request with the spec, the check report, the screenshots
 * (as images) and the site source. Gemini answers with JSON in REVIEW_SCHEMA.
 */
export async function runReviewAgent(siteDir, spec, { edit = null, checkReport, screenshots }) {
  const started = Date.now();
  const usage = newUsage();
  usage.turns = 1;
  const system = await prompt("review-agent");

  const sourceFiles = (await listFiles(join(siteDir, "src"), siteDir)).filter((f) => /\.(astro|ts|css|js|mjs)$/.test(f));
  const source = [];
  for (const f of sourceFiles) source.push(`--- ${f} ---\n${await readFile(join(siteDir, f), "utf8")}`);

  const parts = [
    { text: `Today is ${new Date().toISOString().slice(0, 10)}. Do not report a date or year as wrong only because it is later than you expect.\n\n${editReviewNote(edit)}Specification:\n${JSON.stringify(spec, null, 2)}\n\nAutomated check report:\n${checkReport}\n\nSite source:\n${source.join("\n\n")}\n\nThe screenshots follow. Each one comes after its name.` },
  ];
  for (const shot of screenshots) {
    parts.push({ text: `Screenshot: ${basename(shot)}` });
    parts.push({ inlineData: { mimeType: "image/png", data: (await readFile(shot)).toString("base64") } });
  }

  let review = null;
  console.log(`[review-agent] waiting for ${model()} (${screenshots.length} screenshots)...`);
  try {
    const response = await generate("review-agent", {
      model: model(),
      contents: [{ role: "user", parts }],
      config: {
        systemInstruction: system.replace("Open each screenshot with the Read tool.", "The screenshots are in the message.").replace(" You can read it.", " It is in the message."),
        responseMimeType: "application/json",
        // additionalProperties is removed: Gemini's JSON schema support does not accept it everywhere.
        responseJsonSchema: stripAdditional(REVIEW_SCHEMA),
      },
    });
    addUsage(usage, response.usageMetadata);
    review = JSON.parse(response.text ?? "null");
    usage.ok = Boolean(review);
    usage.subtype = "success";
  } catch (err) {
    usage.subtype = `error: ${err.message}`;
  }
  usage.durationMs = Date.now() - started;
  if (!review || typeof review.approved !== "boolean" || !Array.isArray(review.defects)) {
    return { review: { approved: false, summary: `review agent returned no valid JSON (${usage.subtype})`, defects: [] }, usage: { ...usage, ok: false } };
  }
  return { review, usage };
}

function stripAdditional(schema) {
  if (Array.isArray(schema)) return schema.map(stripAdditional);
  if (schema && typeof schema === "object") {
    const out = {};
    for (const [k, v] of Object.entries(schema)) if (k !== "additionalProperties") out[k] = stripAdditional(v);
    return out;
  }
  return schema;
}
