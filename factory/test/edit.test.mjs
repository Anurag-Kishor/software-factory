import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspace, listPortfolios, resolveSource, ROOT, TEMPLATE } from "../lib/workspace.mjs";
import { diffSites, snapshot } from "../lib/changes.mjs";
import { editTask } from "../lib/edit-task.mjs";
import { loadSpec } from "../lib/validate.mjs";

const example = await loadSpec(join(ROOT, "spec/examples/jane-doe.json"));

/** An approved site in a temporary sites/ folder, made from the template. */
async function approvedSite() {
  const tmp = await mkdtemp(join(tmpdir(), "factory-edit-"));
  const { siteDir } = await createWorkspace({ ...example, requests: ["Use the ocean theme"] }, join(tmp, "runs"));
  const site = join(tmp, "sites", "jane-doe");
  await mkdir(join(tmp, "sites"), { recursive: true });
  spawnSync("cp", ["-R", siteDir, site]);
  await rm(join(site, "node_modules"), { force: true });
  await writeFile(join(site, "src/pages/talks.astro"), "---\nimport Base from \"../layouts/Base.astro\";\n---\n<Base title=\"Talks\"><h1>Talks</h1></Base>\n");
  await writeFile(join(site, "package.json"), "{}\n"); // An old package.json: an edit takes the template's.
  await writeFile(join(site, "FACTORY_RUN.json"), JSON.stringify({ approvedAt: "2026-12-18T10:00:00.000Z", requestsHistory: ["Use the ocean theme", "Add a Talks page"] }));
  await writeFile(join(site, "CHANGELOG.md"), "# Change log of jane-doe\n");
  return { tmp, site };
}

test("an edit starts from the existing site, with the template's package files", async () => {
  const { tmp, site } = await approvedSite();
  const source = await resolveSource(site);
  assert.equal(source.siteDir, site);
  assert.deepEqual(source.history, ["Use the ocean theme", "Add a Talks page"]);

  const spec = { ...example, requests: ["Make the headings larger"] };
  const { siteDir } = await createWorkspace(spec, join(tmp, "runs"), { from: source.siteDir });
  assert.ok(existsSync(join(siteDir, "src/pages/talks.astro")), "the existing page is kept");
  assert.equal(await readFile(join(siteDir, "package.json"), "utf8"), await readFile(join(TEMPLATE, "package.json"), "utf8"));
  assert.ok(!existsSync(join(siteDir, "FACTORY_RUN.json")));
  assert.ok(!existsSync(join(siteDir, "CHANGELOG.md")));
  assert.deepEqual(JSON.parse(await readFile(join(siteDir, "src/data/spec.json"), "utf8")).requests, ["Make the headings larger"]);

  const task = editTask(spec, { from: "sites/jane-doe", earlierRequests: source.history });
  assert.match(task, /already exists/);
  assert.match(task, /1\. Use the ocean theme\n2\. Add a Talks page/);
  assert.match(task, /Make the headings larger/);

  await assert.rejects(resolveSource(tmp), /not a portfolio site/);
});

test("the portfolio list has approved sites and every run with a preview", async () => {
  const { tmp } = await approvedSite();
  const runs = join(tmp, "runs");
  for (const [id, at, preview] of [["ada-2026-12-19T10-00-00-000Z", "2026-12-19T10:00:00Z", true], ["ada-2026-12-20T10-00-00-000Z", "2026-12-20T10:00:00Z", true], ["ada-2026-12-21T10-00-00-000Z", "2026-12-21T10:00:00Z", false]]) {
    await mkdir(join(runs, id, "site/src/data"), { recursive: true });
    await mkdir(join(runs, id, "site/src/pages"), { recursive: true });
    await writeFile(join(runs, id, "site/src/data/spec.json"), JSON.stringify({ name: "Ada" }));
    await writeFile(join(runs, id, "run.json"), JSON.stringify({ id, slug: "ada", status: "failed", finishedAt: at }));
    if (preview) await mkdir(join(runs, id, "preview"));
  }
  const list = await listPortfolios({ sitesDir: join(tmp, "sites"), runsDir: runs });
  // Every run with a preview, newest first; a run with no preview is not listed.
  assert.deepEqual(
    list.map((p) => [p.slug, p.kind, p.source.split("/").pop()]),
    [["ada", "run", "ada-2026-12-20T10-00-00-000Z"], ["ada", "run", "ada-2026-12-19T10-00-00-000Z"], ["jane-doe", "approved", "jane-doe"]],
  );
});

test("the changes of a run list added, changed, and removed files with a diff", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "factory-diff-"));
  const site = join(tmp, "site");
  await mkdir(join(site, "src/pages"), { recursive: true });
  await mkdir(join(site, "dist"), { recursive: true });
  await writeFile(join(site, "src/pages/index.astro"), "<h1>Old</h1>\n");
  await writeFile(join(site, "src/pages/about.astro"), "<h1>About</h1>\n");
  await writeFile(join(site, "dist/index.html"), "x");
  await snapshot(site, join(tmp, "start"));
  assert.ok(!existsSync(join(tmp, "start/dist")), "dist is not in the start point");
  await writeFile(join(site, "src/pages/index.astro"), "<h1>New</h1>\n");
  await rm(join(site, "src/pages/about.astro"));
  await writeFile(join(site, "src/pages/talks.astro"), "<h1>Talks</h1>\n");
  const d = await diffSites(join(tmp, "start"), site);
  assert.deepEqual(d.changed, ["src/pages/index.astro"]);
  assert.deepEqual(d.added, ["src/pages/talks.astro"]);
  assert.deepEqual(d.removed, ["src/pages/about.astro"]);
  assert.match(d.diff, /--- a\/src\/pages\/index\.astro\n\+\+\+ b\/src\/pages\/index\.astro/);
  assert.match(d.diff, /-<h1>Old<\/h1>\n\+<h1>New<\/h1>/);
  assert.match(d.diff, /\+\+\+ b\/src\/pages\/talks\.astro/);
  assert.match(d.diff, /--- a\/src\/pages\/about\.astro/);
  assert.doesNotMatch(d.diff, /start\/|site\//);
});

test("a run without agents writes CHANGES.md, and a run with --from edits the earlier run", { timeout: 240_000 }, async () => {
  const first = spawnSync(process.execPath, ["factory/run.mjs", "specs/jane-doe.json", "--no-agent"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const id1 = /\[factory\] run id: (\S+)/.exec(first.stdout)[1];
  assert.match(await readFile(join(ROOT, "runs", id1, "CHANGES.md"), "utf8"), /Start point: the template/);

  const second = spawnSync(process.execPath, ["factory/run.mjs", "specs/jane-doe.json", "--no-agent", "--from", `runs/${id1}`], { cwd: ROOT, encoding: "utf8" });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, new RegExp(`edit of runs/${id1}/site`));
  const id2 = /\[factory\] run id: (\S+)/.exec(second.stdout)[1];
  const changes = await readFile(join(ROOT, "runs", id2, "CHANGES.md"), "utf8");
  assert.match(changes, /Start point: the existing site `runs\/.*\/site` \(an edit\)/);
  assert.match(changes, /No files changed\./);
  const run = JSON.parse(await readFile(join(ROOT, "runs", id2, "run.json"), "utf8"));
  assert.equal(run.editOf, `runs/${id1}/site`);

  const bad = spawnSync(process.execPath, ["factory/run.mjs", "specs/jane-doe.json", "--no-agent", "--from", "spec"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a portfolio site/);
  await rm(join(ROOT, "runs", id1), { recursive: true, force: true });
  await rm(join(ROOT, "runs", id2), { recursive: true, force: true });
});
