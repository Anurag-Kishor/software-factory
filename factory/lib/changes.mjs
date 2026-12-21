// What a run changed: the site at the start of the run (the template or the
// existing site) compared with the site at the end.
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { run } from "./checks.mjs";

const SKIP = /(^|[/\\])(node_modules|dist|\.astro)([/\\]|$)/;

/** Copy the site as it is now to `startDir`, to compare with it at the end of the run. */
export async function snapshot(siteDir, startDir) {
  await cp(siteDir, startDir, { recursive: true, filter: (src) => !SKIP.test(relative(siteDir, src)) });
}

async function files(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    const rel = relative(base, p).replace(/\\/g, "/");
    if (SKIP.test(rel) || e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.push(...(await files(p, base)));
    else out.push(rel);
  }
  return out;
}

/**
 * Compare 2 site folders. Returns { added, changed, removed, diff }, where diff
 * is a unified diff (made with `git diff --no-index`; empty if git is missing).
 */
export async function diffSites(startDir, siteDir) {
  const [before, after] = await Promise.all([files(startDir), files(siteDir)]);
  const a = new Set(before);
  const b = new Set(after);
  const added = after.filter((f) => !a.has(f)).sort();
  const removed = before.filter((f) => !b.has(f)).sort();
  const changed = [];
  for (const f of after.filter((x) => a.has(x)).sort()) {
    const [x, y] = await Promise.all([readFile(join(startDir, f)), readFile(join(siteDir, f))]);
    if (!x.equals(y)) changed.push(f);
  }
  // git runs in the parent folder with relative paths, then the folder names are removed from the paths.
  const parent = dirname(startDir);
  const [l, r] = [relative(parent, startDir), relative(parent, siteDir)].map((x) => x.replace(/\\/g, "/"));
  const parts = [];
  for (const f of [...changed, ...added, ...removed].sort()) {
    const left = added.includes(f) ? "/dev/null" : `${l}/${f}`;
    const right = removed.includes(f) ? "/dev/null" : `${r}/${f}`;
    const d = await run("git", ["diff", "--no-index", "--no-color", "--", left, right], { cwd: parent });
    if (!d.output.startsWith("diff --git")) continue; // git is missing or failed: keep the file list only.
    parts.push(d.output.split(`a/${l}/`).join("a/").split(`b/${r}/`).join("b/").split(`a/${r}/`).join("a/").split(`b/${l}/`).join("b/"));
  }
  return { added, changed, removed, diff: parts.join("") };
}

/** Write CHANGES.md and changes.diff in the run folder. Returns the CHANGES.md text. */
export async function writeChanges(runDir, { startDir, siteDir, spec, edit, steps, status }) {
  const { added, changed, removed, diff } = await diffSites(startDir, siteDir);
  const list = (title, items) => (items.length ? [`### ${title} (${items.length})`, "", ...items.map((f) => `- \`${f}\``), ""] : []);
  const summaries = steps.filter((s) => s.name.startsWith("code-agent#")).map((s) => [`### ${s.name}`, "", s.summary || "(no summary)", ""]).flat();
  const lines = [
    `# Changes in run ${relative(join(runDir, ".."), runDir)}`,
    "",
    `- Status: **${status}**`,
    `- Start point: ${edit ? `the existing site \`${edit.from}\` (an edit)` : "the template (a new portfolio)"}`,
    `- Files: ${added.length} added, ${changed.length} changed, ${removed.length} removed`,
    "",
    "## Change requests in this run",
    "",
    ...((spec.requests ?? []).length ? spec.requests.map((r, i) => `${i + 1}. ${r}`) : ["(none)"]),
    "",
    ...(edit?.earlierRequests.length ? ["## Earlier requests (already in the start point)", "", ...edit.earlierRequests.map((r, i) => `${i + 1}. ${r}`), ""] : []),
    "## What the code agent says that it did",
    "",
    ...(summaries.length ? summaries : ["(the code agent did not run)", ""]),
    "## Files",
    "",
    ...list("Added", added),
    ...list("Changed", changed),
    ...list("Removed", removed),
    ...(added.length + changed.length + removed.length ? [] : ["No files changed.", ""]),
    "The line changes are in `changes.diff`.",
    "",
  ];
  const text = lines.join("\n");
  await writeFile(join(runDir, "CHANGES.md"), text);
  await writeFile(join(runDir, "changes.diff"), diff);
  return text;
}
