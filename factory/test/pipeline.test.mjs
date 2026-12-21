import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSpec, validateSpec } from "../lib/validate.mjs";
import { createWorkspace } from "../lib/workspace.mjs";
import { findNonStaticPages, pageProblems, runChecks } from "../lib/checks.mjs";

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

test("page rules: home is required, 7 pages maximum, no orphans, 404 not counted", () => {
  const all = (paths) => new Set(paths);
  // The About page is removed: no problem.
  assert.deepEqual(pageProblems(["/", "/projects/", "/contact/"], all(["/projects/", "/contact/"])), []);
  // 7 pages and a 404 page: no problem.
  const seven = ["/", "/a/", "/b/", "/c/", "/d/", "/e/", "/f/"];
  assert.deepEqual(pageProblems([...seven, "/404.html"], all(seven)), []);
  // 8 pages: too many.
  assert.match(pageProblems([...seven, "/g/"], all([...seven, "/g/"])).join(), /8 pages; the maximum is 7/);
  // A page with no link to it.
  assert.match(pageProblems(["/", "/talks/"], all([])).join(), /no link goes to these pages.*\/talks\//);
  // No home page.
  assert.match(pageProblems(["/about/"], all(["/about/"])).join(), /home page/);
});

test("only static .astro and .md pages are allowed", async () => {
  const site = await mkdtemp(join(tmpdir(), "factory-pages-"));
  await mkdir(join(site, "src/pages/blog"), { recursive: true });
  await writeFile(join(site, "src/pages/index.astro"), "");
  await writeFile(join(site, "src/pages/now.md"), "");
  await writeFile(join(site, "src/pages/blog/[slug].astro"), "");
  await writeFile(join(site, "src/pages/api.ts"), "");
  const problems = await findNonStaticPages(site);
  assert.equal(problems.length, 2);
  assert.match(problems.join(), /\[slug\]\.astro: dynamic routes/);
  assert.match(problems.join(), /api\.ts: only \.astro and \.md/);
});

test("a site with the About page removed and a new linked page passes", { timeout: 120_000 }, async () => {
  const runs = await mkdtemp(join(tmpdir(), "factory-"));
  const { runDir, siteDir } = await createWorkspace(example, runs);
  await unlink(join(siteDir, "src/pages/about.astro"));
  const layout = join(siteDir, "src/layouts/Base.astro");
  await writeFile(layout, (await readFile(layout, "utf8")).replace('{ href: url("about/"), label: "About" }', '{ href: url("talks/"), label: "Talks" }'));
  await writeFile(
    join(siteDir, "src/pages/talks.astro"),
    '---\nimport Base from "../layouts/Base.astro";\n---\n<Base title="Talks">\n<h1 class="text-3xl font-bold">Talks</h1>\n<p>Talks.</p>\n</Base>\n',
  );
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  assert.equal(result.ok, true, JSON.stringify(result.checks.filter((c) => !c.ok), null, 2));
  assert.ok(result.pages.includes("/talks/"));
  assert.ok(!result.pages.includes("/about/"));
  assert.ok(result.screenshots.some((f) => f.endsWith("desktop-talks.png")));
});

test("a page with no link to it fails the pages check", { timeout: 120_000 }, async () => {
  const runs = await mkdtemp(join(tmpdir(), "factory-"));
  const { runDir, siteDir } = await createWorkspace(example, runs);
  await writeFile(
    join(siteDir, "src/pages/hidden.astro"),
    '---\nimport Base from "../layouts/Base.astro";\n---\n<Base title="Hidden">\n<h1 class="text-3xl font-bold">Hidden</h1>\n</Base>\n',
  );
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  const pages = result.checks.find((c) => c.name === "pages");
  assert.equal(pages.ok, false);
  assert.match(pages.details, /\/hidden\//);
});

test("a redirect page and a link without url() fail the checks", { timeout: 120_000 }, async () => {
  const runs = await mkdtemp(join(tmpdir(), "factory-"));
  const { runDir, siteDir } = await createWorkspace(example, runs);
  await writeFile(join(siteDir, "src/pages/about.astro"), "---\nreturn Astro.redirect('/', 301);\n---\n");
  const layout = join(siteDir, "src/layouts/Base.astro");
  await writeFile(layout, (await readFile(layout, "utf8")).replace('{ href: url("projects/"), label: "Projects" }', '{ href: "/#work", label: "Projects" }'));
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  const pages = result.checks.find((c) => c.name === "pages");
  assert.equal(pages.ok, false);
  assert.match(pages.details, /\/about\/ is a redirect page/);
  const links = result.checks.find((c) => c.name === "internal-links");
  assert.equal(links.ok, false);
  assert.match(links.details, /does not use url\(\)/);
});
