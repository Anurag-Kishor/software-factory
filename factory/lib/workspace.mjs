import { cp, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export const ROOT = resolve(new URL("../..", import.meta.url).pathname);
export const TEMPLATE = join(ROOT, "template");

/** Files that always come from the template, also in an edit (the approved packages and the build setup). */
export const TEMPLATE_OWNED = ["package.json", "package-lock.json", "astro.config.mjs", "APPROVED_PACKAGES.md"];

const SKIP = /[/\\](node_modules|dist|\.astro)([/\\]|$)/;

/**
 * Make a new run folder: runs/<slug>-<timestamp>/site with the spec in
 * src/data/spec.json. node_modules is a link to the template's install, so
 * each run does not install packages again.
 *
 * Without `from`, the site is a copy of the template (a new portfolio).
 * With `from` (a site folder, see resolveSource), the site is a copy of that
 * existing site (an edit). The files in TEMPLATE_OWNED still come from the template.
 */
export async function createWorkspace(spec, runsDir = join(ROOT, "runs"), { from } = {}) {
  const id = `${spec.slug}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const runDir = join(runsDir, id);
  const siteDir = join(runDir, "site");
  await mkdir(runDir, { recursive: true });
  await cp(from ?? TEMPLATE, siteDir, {
    recursive: true,
    filter: (src) => !SKIP.test(src) && !src.endsWith(`${sep}FACTORY_RUN.json`) && !src.endsWith(`${sep}CHANGELOG.md`),
  });
  if (from) {
    for (const f of TEMPLATE_OWNED) await cp(join(TEMPLATE, f), join(siteDir, f));
  }
  const modules = join(TEMPLATE, "node_modules");
  if (!existsSync(modules)) {
    throw new Error("template/node_modules is missing. Run `npm run setup` first.");
  }
  await symlink(modules, join(siteDir, "node_modules"), "dir");
  await writeFile(join(siteDir, "src/data/spec.json"), JSON.stringify(spec, null, 2) + "\n");
  return { id, runDir, siteDir };
}

const readJson = (file) => readFile(file, "utf8").then(JSON.parse, () => null);

/**
 * The site folder of an existing portfolio. `path` is an approved site
 * (sites/<slug>) or a run (runs/<id>, whose site is in runs/<id>/site).
 * Returns { siteDir, spec, history } or throws if it is not a site.
 * `history` is the list of change requests that made the site, oldest first.
 */
export async function resolveSource(path) {
  const dir = resolve(ROOT, path);
  const siteDir = existsSync(join(dir, "site", "src", "pages")) ? join(dir, "site") : dir;
  if (!existsSync(join(siteDir, "src", "pages")) || !existsSync(join(siteDir, "src", "data", "spec.json"))) {
    throw new Error(`${path} is not a portfolio site (no src/pages/ or src/data/spec.json)`);
  }
  const spec = await readJson(join(siteDir, "src", "data", "spec.json"));
  const meta = (await readJson(join(siteDir, "FACTORY_RUN.json"))) ?? (await readJson(join(siteDir, "..", "run.json")));
  const history = meta?.requestsHistory ?? spec?.requests ?? [];
  return { siteDir, spec, history };
}

/**
 * Existing portfolios that a person can edit: each approved site in sites/,
 * and for each slug the newest run whose build passed (it has a preview).
 * Newest first. Each item: { slug, name, source, kind, status, at }.
 */
export async function listPortfolios({ sitesDir = join(ROOT, "sites"), runsDir = join(ROOT, "runs") } = {}) {
  const items = [];
  for (const e of await readdir(sitesDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const dir = join(sitesDir, e.name);
    const spec = await readJson(join(dir, "src", "data", "spec.json"));
    if (!spec) continue;
    const meta = await readJson(join(dir, "FACTORY_RUN.json"));
    items.push({ slug: e.name, name: spec.name, source: relative(ROOT, dir), kind: "approved", status: "approved", at: meta?.approvedAt ?? (await stat(dir)).mtime.toISOString() });
  }
  const newest = new Map();
  for (const e of await readdir(runsDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name.startsWith("_")) continue;
    const dir = join(runsDir, e.name);
    const run = await readJson(join(dir, "run.json"));
    if (!run || !existsSync(join(dir, "preview")) || !existsSync(join(dir, "site", "src", "data", "spec.json"))) continue;
    const at = run.finishedAt ?? run.startedAt ?? "";
    if ((newest.get(run.slug)?.at ?? "") < at) {
      const spec = await readJson(join(dir, "site", "src", "data", "spec.json"));
      newest.set(run.slug, { slug: run.slug, name: spec?.name ?? run.slug, source: relative(ROOT, dir), kind: "run", status: run.status, at, runId: run.id });
    }
  }
  items.push(...newest.values());
  return items.sort((a, b) => (a.at < b.at ? 1 : -1));
}
