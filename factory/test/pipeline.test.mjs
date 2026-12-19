import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSpec, validateSpec } from "../lib/validate.mjs";
import { createWorkspace } from "../lib/workspace.mjs";
import { runChecks } from "../lib/checks.mjs";

const example = await loadSpec(new URL("../../spec/examples/jane-doe.json", import.meta.url).pathname);

test("the example spec is valid", async () => {
  const { ok, errors } = await validateSpec(example);
  assert.equal(ok, true, errors.join("\n"));
});

test("a spec with a missing field and a bad theme is rejected", async () => {
  const bad = { ...example, theme: "neon" };
  delete bad.contact;
  const { ok, errors } = await validateSpec(bad);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes("contact")));
  assert.ok(errors.some((e) => e.includes("theme")));
});

test("the template passes all checks for the example spec", { timeout: 120_000 }, async () => {
  const runs = await mkdtemp(join(tmpdir(), "factory-"));
  const { runDir, siteDir } = await createWorkspace(example, runs);
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  assert.equal(result.ok, true, JSON.stringify(result.checks.filter((c) => !c.ok), null, 2));
  assert.equal(result.screenshots.length, 8);
});

test("the checks find a broken internal link", { timeout: 120_000 }, async () => {
  const runs = await mkdtemp(join(tmpdir(), "factory-"));
  const { runDir, siteDir } = await createWorkspace(example, runs);
  const page = join(siteDir, "src/pages/about.astro");
  await writeFile(page, (await readFile(page, "utf8")).replace("</Base>", '<a href={url("missing/")}>Missing</a>\n</Base>').replace('import { spec } from "../lib";', 'import { spec, url } from "../lib";'));
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  const links = result.checks.find((c) => c.name === "internal-links");
  assert.equal(links.ok, false);
  assert.match(links.details, /missing/);
});

test("an accessibility failure names the element, its colors, and the needed ratio", { timeout: 120_000 }, async () => {
  const runs = await mkdtemp(join(tmpdir(), "factory-"));
  const { runDir, siteDir } = await createWorkspace(example, runs);
  const card = join(siteDir, "src/components/ProjectCard.astro");
  await writeFile(card, (await readFile(card, "utf8")).replace("</article>", '<p class="bg-accent/10 text-xs text-accent">low contrast</p>\n</article>'));
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  const a11y = result.checks.find((c) => c.name === "accessibility-and-layout");
  assert.equal(a11y.ok, false);
  assert.match(a11y.details, /color-contrast/);
  assert.match(a11y.details, /element: /);
  assert.match(a11y.details, /low contrast/);
  assert.match(a11y.details, /Expected contrast ratio of 4\.5:1/);
});
