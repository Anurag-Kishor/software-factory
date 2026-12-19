import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSpec } from "../lib/validate.mjs";
import { createWorkspace } from "../lib/workspace.mjs";
import { callTool, runCodeAgent, runReviewAgent, setClient } from "../lib/agents-gemini.mjs";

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
