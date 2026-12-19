import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(new URL("../..", import.meta.url).pathname);
export const TEMPLATE = join(ROOT, "template");

/**
 * Make a new run folder: runs/<slug>-<timestamp>/site is a copy of the template
 * with the spec in src/data/spec.json. node_modules is a link to the template's
 * install, so each run does not install packages again.
 */
export async function createWorkspace(spec, runsDir = join(ROOT, "runs")) {
  const id = `${spec.slug}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const runDir = join(runsDir, id);
  const siteDir = join(runDir, "site");
  await mkdir(runDir, { recursive: true });
  await cp(TEMPLATE, siteDir, {
    recursive: true,
    filter: (src) => !/[/\\](node_modules|dist|\.astro)([/\\]|$)/.test(src),
  });
  const modules = join(TEMPLATE, "node_modules");
  if (!existsSync(modules)) {
    throw new Error("template/node_modules is missing. Run `npm run setup` first.");
  }
  await symlink(modules, join(siteDir, "node_modules"), "dir");
  await writeFile(join(siteDir, "src/data/spec.json"), JSON.stringify(spec, null, 2) + "\n");
  return { id, runDir, siteDir };
}
