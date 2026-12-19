import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSpec } from "../lib/validate.mjs";
import { createWorkspace } from "../lib/workspace.mjs";
import { runChecks, packageName, findUnapprovedImports, findChangedProtectedFiles } from "../lib/checks.mjs";

const example = await loadSpec(new URL("../../specs/jane-doe.json", import.meta.url).pathname);
const workspace = async () => createWorkspace(example, await mkdtemp(join(tmpdir(), "factory-")));
const edit = async (file, fn) => writeFile(file, fn(await readFile(file, "utf8")));

test("packageName", () => {
  assert.equal(packageName("motion"), "motion");
  assert.equal(packageName("astro-icon/components"), "astro-icon");
  assert.equal(packageName("@fontsource-variable/inter"), "@fontsource-variable/inter");
  assert.equal(packageName("../lib"), null);
  assert.equal(packageName("astro:assets"), null);
});

test("a site that uses every approved package passes all checks", { timeout: 120_000 }, async () => {
  const { runDir, siteDir } = await workspace();
  await edit(join(siteDir, "src/layouts/Base.astro"), (s) =>
    s
      .replace('import "@fontsource-variable/inter";', 'import "@fontsource-variable/inter";\nimport "@fontsource-variable/space-grotesk";\nimport "@fontsource-variable/playfair-display";\nimport "@fontsource-variable/jetbrains-mono";\nimport { ClientRouter } from "astro:transitions";')
      .replace("</head>", "  <ClientRouter />\n  </head>"));
  await edit(join(siteDir, "src/pages/about.astro"), (s) =>
    s
      .replace('import Base from "../layouts/Base.astro";', 'import Base from "../layouts/Base.astro";\nimport { Icon } from "astro-icon/components";')
      .replace('<p class="max-w-2xl text-lg leading-relaxed">{spec.bio}</p>', '<div class="prose"><p>{spec.bio}</p></div>\n  <p class="mt-4 inline-flex items-center gap-2"><Icon name="lucide:sparkles" aria-hidden="true" class="h-5 w-5" /><span style="font-family: \'Space Grotesk Variable\'">Skills</span></p>\n  <canvas id="chart" role="img" aria-label="Number of skills" width="300" height="120"></canvas>')
      .replace("</Base>", `</Base>\n<script>\n  import { animate } from "motion";\n  import { Chart, registerables } from "chart.js";\n  Chart.register(...registerables);\n  new Chart(document.getElementById("chart") as HTMLCanvasElement, { type: "bar", data: { labels: ["Skills"], datasets: [{ data: [6] }] }, options: { animation: false } });\n  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) animate("h1", { opacity: [0.6, 1] }, { duration: 0.3 });\n</script>`));
  const result = await runChecks(siteDir, { screenshotsDir: join(runDir, "shots") });
  assert.equal(result.ok, true, JSON.stringify(result.checks.filter((c) => !c.ok), null, 2));
  const html = await readFile(join(siteDir, "dist/about/index.html"), "utf8");
  assert.match(html, /data-icon="lucide:sparkles"/);
  assert.match(html, /astro-view-transitions-enabled/);
});

test("an import of a package that is not approved fails the check", async () => {
  const { siteDir } = await workspace();
  await edit(join(siteDir, "src/pages/index.astro"), (s) => s.replace("---\n", '---\nimport _ from "lodash";\nimport x from "@scope/thing/sub";\n'));
  const problems = await findUnapprovedImports(siteDir);
  assert.equal(problems.length, 2);
  assert.match(problems.join("\n"), /"lodash" is not approved/);
  assert.match(problems.join("\n"), /"@scope\/thing" is not approved/);
});

test("a changed package.json fails the check", async () => {
  const { siteDir } = await workspace();
  assert.deepEqual(await findChangedProtectedFiles(siteDir), []);
  await edit(join(siteDir, "package.json"), (s) => s.replace('"dependencies": {', '"dependencies": {\n    "lodash": "^4.0.0",'));
  assert.match((await findChangedProtectedFiles(siteDir)).join(), /package\.json is different/);
});
