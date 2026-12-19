import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSpec } from "../lib/validate.mjs";
import { createWorkspace } from "../lib/workspace.mjs";
import { backend, callTool, clientOptions, init, model, pickNewestPro, runCodeAgent, runReviewAgent, setClient } from "../lib/agents-gemini.mjs";

const example = await loadSpec(new URL("../../spec/examples/jane-doe.json", import.meta.url).pathname);
const workspace = async () => (await createWorkspace(example, await mkdtemp(join(tmpdir(), "factory-")))).siteDir;

test("Gemini file tools stay inside the site and respect read-only files", async () => {
  const siteDir = await workspace();
  await assert.rejects(callTool(siteDir, "read_file", { path: "../../etc/passwd" }), /outside the site/);
  await assert.rejects(callTool(siteDir, "write_file", { path: "package.json", content: "{}" }), /read-only/);
  await assert.rejects(callTool(siteDir, "read_file", { path: "node_modules/astro/package.json" }), /node_modules/);
  await callTool(siteDir, "edit_file", { path: "src/pages/about.astro", old_text: "Skills</h2>", new_text: "My skills</h2>" });
  assert.match(await readFile(join(siteDir, "src/pages/about.astro"), "utf8"), /My skills<\/h2>/);
  const { files } = await callTool(siteDir, "list_files", { path: "src/pages" });
  assert.equal(files.length, 4);
});

test("Gemini code agent loop runs tool calls and stops on a text answer", async () => {
  const siteDir = await workspace();
  const replies = [
    { functionCalls: [{ id: "1", name: "write_file", args: { path: "src/components/Pill.astro", content: "<span>pill</span>" } }] },
    { functionCalls: [], text: "Added Pill.astro." },
  ];
  const seen = [];
  setClient({
    models: {
      generateContent: async (req) => {
        seen.push(req);
        const r = replies.shift();
        return { ...r, candidates: [{ content: { role: "model", parts: [{ text: "x" }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } };
      },
    },
  });
  const { result, usage } = await runCodeAgent(siteDir, example);
  assert.equal(result.subtype, "success");
  assert.equal(result.result, "Added Pill.astro.");
  assert.equal(usage.turns, 2);
  assert.equal(usage.inputTokens, 200);
  assert.equal(await readFile(join(siteDir, "src/components/Pill.astro"), "utf8"), "<span>pill</span>");
  assert.equal(seen[1].contents.find((c) => c.parts?.[0]?.functionResponse)?.parts[0].functionResponse.name, "write_file");
});

test("Gemini review agent returns parsed JSON and rejects bad JSON", async () => {
  const siteDir = await workspace();
  setClient({ models: { generateContent: async () => ({ text: '{"approved":true,"summary":"ok","defects":[]}', usageMetadata: {} }) } });
  const ok = await runReviewAgent(siteDir, example, { checkReport: "", screenshots: [] });
  assert.equal(ok.review.approved, true);
  setClient({ models: { generateContent: async () => ({ text: "not json", usageMetadata: {} }) } });
  const bad = await runReviewAgent(siteDir, example, { checkReport: "", screenshots: [] });
  assert.equal(bad.review.approved, false);
  assert.equal(bad.usage.ok, false);
});

test("Gemini backend: API key or Vertex AI with Application Default Credentials", () => {
  assert.deepEqual(clientOptions({ GEMINI_API_KEY: "k" }), { apiKey: "k" });
  assert.deepEqual(clientOptions({ GOOGLE_CLOUD_PROJECT: "p" }), { vertexai: true, project: "p", location: "global" });
  assert.deepEqual(clientOptions({ GOOGLE_CLOUD_PROJECT: "p", GOOGLE_CLOUD_LOCATION: "us-central1" }).location, "us-central1");
  assert.equal(backend({ GEMINI_API_KEY: "k", GOOGLE_CLOUD_PROJECT: "p" }), "apikey");
  assert.equal(backend({ GEMINI_API_KEY: "k", GOOGLE_CLOUD_PROJECT: "p", GEMINI_BACKEND: "vertex" }), "vertex");
  assert.throws(() => backend({}), /GOOGLE_CLOUD_PROJECT/);
  assert.throws(() => clientOptions({ GEMINI_BACKEND: "vertex" }), /GOOGLE_CLOUD_PROJECT/);
});

test("Gemini model: the newest stable Pro model is picked from the model list", async () => {
  assert.equal(pickNewestPro(["gemini-2.5-pro", "gemini-3-pro", "gemini-3.5-pro-preview", "gemini-3-flash", "gemini-10-pro"]), "gemini-10-pro");
  assert.equal(pickNewestPro(["gemini-3-flash"]), null);
  async function* pages() {
    yield { name: "publishers/google/models/gemini-2.5-pro" };
    yield { name: "publishers/google/models/gemini-3-pro" };
  }
  setClient({ models: { list: async () => pages() } });
  if (!process.env.GEMINI_MODEL) {
    assert.equal(await init(), "gemini-3-pro");
    assert.equal(model(), "gemini-3-pro");
  }
});

test("Gemini cost uses the price table, and env prices win", async () => {
  const { prices } = await import("../lib/agents-gemini.mjs");
  assert.deepEqual(prices({}, "gemini-2.5-pro"), { input: 1.25, output: 10, source: "table" });
  assert.equal(prices({ GEMINI_PRICE_INPUT_PER_MTOK: "2", GEMINI_PRICE_OUTPUT_PER_MTOK: "12" }, "gemini-2.5-pro").input, 2);
  assert.equal(prices({}, "gemini-9-pro").source, "unknown");
});

test("Gemini requests time out, retry on 429, and stop on a 400", async () => {
  const { generate } = await import("../lib/agents-gemini.mjs");
  const noSleep = async () => {};
  let calls = 0;
  setClient({ models: { generateContent: ({ config }) => new Promise((resolve, reject) => {
    calls++;
    if (calls === 1) config.abortSignal.addEventListener("abort", () => reject(new Error("aborted")));
    else if (calls === 2) reject(Object.assign(new Error("quota"), { name: "ApiError", status: 429 }));
    else resolve({ text: "ok" });
  }) } });
  assert.equal((await generate("t", { model: "m", contents: [] }, { timeoutMs: 20, sleep: noSleep })).text, "ok");
  assert.equal(calls, 3);

  setClient({ models: { generateContent: async () => { throw Object.assign(new Error("bad request"), { name: "ApiError", status: 400 }); } } });
  await assert.rejects(generate("t", { model: "m", contents: [] }, { sleep: noSleep }), /failed after 1 attempt\(s\) \(400: bad request\)/);
});
