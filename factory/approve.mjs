#!/usr/bin/env node
// Human gate: approve a run that passed.
//
//   node factory/approve.mjs runs/<run-id>
//
// Copies the site source into sites/<slug>/. Commit and push sites/<slug>/ to
// main; the deploy workflow then builds and publishes it at /<repo>/<slug>/.
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { ROOT } from "./lib/workspace.mjs";

const runDir = process.argv[2] && resolve(process.argv[2]);
if (!runDir) {
  console.error("Usage: node factory/approve.mjs runs/<run-id>");
  process.exit(2);
}
const logFile = join(runDir, "run.json");
const run = JSON.parse(await readFile(logFile, "utf8"));
if (run.status !== "awaiting-approval") {
  console.error(`Run status is "${run.status}". Only a run with status "awaiting-approval" can be approved.`);
  process.exit(1);
}

const target = join(ROOT, "sites", run.slug);
// CHANGELOG.md keeps the changes of every approved run, newest first.
const oldLog = await readFile(join(target, "CHANGELOG.md"), "utf8").catch(() => "");
const changes = await readFile(join(runDir, "CHANGES.md"), "utf8").catch(() => `# Changes in run ${run.id}\n\n(no CHANGES.md)\n`);
await rm(target, { recursive: true, force: true });
await cp(join(runDir, "site"), target, {
  recursive: true,
  filter: (src) => !/[/\\](node_modules|dist|\.astro)([/\\]|$)/.test(src),
});

run.status = "approved";
run.approvedAt = new Date().toISOString();
await writeFile(logFile, JSON.stringify(run, null, 2) + "\n");
await writeFile(join(target, "FACTORY_RUN.json"), JSON.stringify({ id: run.id, approvedAt: run.approvedAt, totals: run.totals, loops: run.loops, editOf: run.editOf ?? null, requestsHistory: run.requestsHistory ?? JSON.parse(await readFile(join(runDir, "site/src/data/spec.json"), "utf8")).requests ?? [] }, null, 2) + "\n");

// One level down for each heading, so that each run is a "##" section of the log.
const entry = changes
  .replace(/^### /gm, "#### ")
  .replace(/^## /gm, "### ")
  .replace("- Status: **awaiting-approval**", "- Status: **approved**")
  .replace(/^# Changes in run (.*)$/m, `## ${run.approvedAt.slice(0, 10)}: run $1`);
const header = `# Change log of ${run.slug}\n\nEach approved run, newest first. The line changes of a run are in runs/<run id>/changes.diff and in the git history of this folder.\n\n`;
await writeFile(join(target, "CHANGELOG.md"), header + entry + (oldLog ? "\n" + oldLog.slice(oldLog.indexOf("\n## ") + 1) : ""));
console.log(`Approved. Site source is in ${relative(ROOT, target)}/`);
console.log(`Next: git add ${relative(ROOT, target)} && git commit -m "Add ${run.slug} portfolio" && git push`);
