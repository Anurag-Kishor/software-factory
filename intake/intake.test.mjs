import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createIntakeServer, defaultRun } from "./server.mjs";
import { spawnSync } from "node:child_process";
import { createWorkspace } from "../factory/lib/workspace.mjs";
import { launchBrowser } from "../factory/lib/checks.mjs";

const RUN_ID = "ada-lovelace-2026-12-19T15-00-00-000Z";

async function start() {
  const specsDir = await mkdtemp(join(tmpdir(), "intake-"));
  const runsDir = await mkdtemp(join(tmpdir(), "intake-runs-"));
  await mkdir(join(runsDir, RUN_ID, "preview", "about"), { recursive: true });
  await writeFile(join(runsDir, RUN_ID, "preview", "index.html"), "<!doctype html><title>Preview home</title><h1>Preview home</h1>");
  await writeFile(join(runsDir, RUN_ID, "preview", "about", "index.html"), "<h1>About</h1>");
  await writeFile(join(runsDir, RUN_ID, "CHANGES.md"), "# Changes in run test\n");
  await writeFile(join(runsDir, RUN_ID, "changes.diff"), "diff --git a/x b/x\n");
  const runs = [];
  const runFactory = (file, opts) => {
    runs.push({ file, opts });
    const output = new PassThrough();
    const done = new Promise((r) => setTimeout(() => { output.end(`[factory] run id: ${RUN_ID}\n[factory] status: awaiting-approval\n[factory] preview-ready: ${RUN_ID}\n`); r(0); }, 20));
    return { output, done };
  };
  const usage = { blocked: [] };
  const usageStatus = async () => ({ today: { costUsd: 0, tokens: 0, runs: 0 }, limits: { budgetUsd: 5, tokens: 2000000, runs: 20 }, remaining: {}, blocked: usage.blocked });
  const sitesDir = await mkdtemp(join(tmpdir(), "intake-sites-"));
  const approvals = [];
  const approveRun = async (runDir) => {
    approvals.push(runDir);
    return { code: 0, output: "[approve] branch: factory/ada-lovelace-20261221-100000 (pushed)\n[approve] pr: https://github.com/o/r/pull/7\n" };
  };
  const server = createIntakeServer({ specsDir, runsDir, sitesDir, runFactory, approveRun, usageStatus });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, specsDir, runsDir, sitesDir, runs, usage, approvals, close: () => new Promise((r) => server.close(r)) };
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const example = JSON.parse(await readFile(new URL("../specs/jane-doe.json", import.meta.url), "utf8"));

test("the server validates, saves, refuses to replace without permission, and starts a run", async () => {
  const s = await start();
  try {
    let res = await post(`${s.url}/api/spec`, { spec: { ...example, theme: "neon" } });
    assert.equal(res.status, 422);
    assert.ok((await res.json()).errors.some((e) => e.includes("theme")));

    res = await post(`${s.url}/api/spec`, { spec: example });
    assert.deepEqual(await res.json(), { ok: true, path: "specs/jane-doe.json", slug: "jane-doe" });
    assert.deepEqual(JSON.parse(await readFile(join(s.specsDir, "jane-doe.json"), "utf8")), example);

    res = await post(`${s.url}/api/spec`, { spec: example });
    assert.equal(res.status, 409);
    res = await post(`${s.url}/api/spec`, { spec: example, overwrite: true });
    assert.equal(res.status, 200);

    res = await post(`${s.url}/api/run`, { slug: "../etc" });
    assert.equal(res.status, 400);
    res = await post(`${s.url}/api/run`, { slug: "nobody" });
    assert.equal(res.status, 404);
    // A run with agents is refused at the daily limit; a test run without agents is not.
    s.usage.blocked = ["today's estimated cost reached the daily budget"];
    res = await post(`${s.url}/api/run`, { slug: "jane-doe" });
    assert.equal(res.status, 429);
    assert.match((await res.json()).errors.join(), /daily usage limit/);
    assert.match(JSON.stringify(await (await fetch(`${s.url}/api/usage`)).json()), /daily budget/);
    res = await post(`${s.url}/api/run`, { slug: "jane-doe", noAgent: true });
    const text = await res.text();
    assert.match(text, /exit code: 0/);
    assert.match(text, new RegExp(`\\[intake\\] preview: ${s.url}/preview/${RUN_ID}/`));
    assert.equal(s.runs[0].opts.noAgent, true);

    // Preview pages are served, and paths cannot leave the preview folder.
    assert.match(await (await fetch(`${s.url}/preview/${RUN_ID}/`)).text(), /Preview home/);
    assert.match(await (await fetch(`${s.url}/preview/${RUN_ID}/about/`)).text(), /About/);
    assert.equal((await fetch(`${s.url}/preview/${RUN_ID}`, { redirect: "manual" })).status, 301);
    assert.equal((await fetch(`${s.url}/preview/${RUN_ID}/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await fetch(`${s.url}/preview/not-a-run/`)).status, 404);
  } finally {
    await s.close();
  }
});

test("a person can fill the form in a browser, save the spec, and start a run", { timeout: 60_000 }, async () => {
  const s = await start();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(s.url);
    await page.getByLabel("Name", { exact: true }).fill("Ada Lovelace");
    assert.equal(await page.getByLabel(/Site address/).inputValue(), "ada-lovelace");
    await page.getByLabel("Role").fill("Engineer");
    await page.getByLabel(/^Bio/).fill("I write programs for the Analytical Engine.");
    await page.getByLabel("Title").fill("Notes on the Engine");
    await page.getByLabel(/^Description/).fill("The first published program.");
    await page.getByLabel(/^Tags/).fill("Math, History");
    await page.getByLabel(/^Skills/).fill("Math, Programming");
    await page.getByLabel("Email").fill("ada@example.com");
    await page.getByLabel("Color theme").selectOption("dark");
    await page.getByRole("button", { name: "Save the spec" }).click();
    await page.getByText("Saved as specs/ada-lovelace.json").waitFor();

    const spec = JSON.parse(await readFile(join(s.specsDir, "ada-lovelace.json"), "utf8"));
    assert.equal(spec.theme, "dark");
    assert.deepEqual(spec.projects[0].tags, ["Math", "History"]);
    assert.deepEqual(spec.skills, ["Math", "Programming"]);
    assert.equal(spec.tagline, undefined);

    await page.getByRole("button", { name: "Start the factory" }).click();
    await page.getByText("The site passed all checks and the review.").waitFor();
    const link = page.getByRole("link", { name: "Open the site" });
    assert.equal(await link.getAttribute("href"), `${s.url}/preview/${RUN_ID}/`);
    const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
    await tab.getByRole("heading", { name: "Preview home" }).waitFor();
    await tab.close();

    // Approval opens a pull request. Only a run that passed can be approved.
    await writeFile(join(s.runsDir, RUN_ID, "run.json"), JSON.stringify({ id: RUN_ID, status: "awaiting-approval" }));
    await page.getByRole("button", { name: "Create pull request" }).click();
    await page.getByText("The pull request is open.").waitFor();
    assert.equal(await page.getByRole("link", { name: "Open the pull request" }).getAttribute("href"), "https://github.com/o/r/pull/7");
    assert.deepEqual(s.approvals, [join(s.runsDir, RUN_ID)]);
    await writeFile(join(s.runsDir, RUN_ID, "run.json"), JSON.stringify({ id: RUN_ID, status: "approved" }));
    assert.equal((await post(`${s.url}/api/approve`, { runId: RUN_ID })).status, 409);
    assert.equal((await post(`${s.url}/api/approve`, { runId: "../x" })).status, 404);

    // A bad email is reported, not saved.
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByLabel("Replace the existing spec").check();
    await page.getByRole("button", { name: "Save the spec" }).click();
    await page.getByText("Correct these items").waitFor();
  } finally {
    await browser.close();
    await s.close();
  }
});

test("the default preview builds the template from the form data", { timeout: 120_000 }, async () => {
  const s = await start();
  const browser = await launchBrowser();
  try {
    let res = await post(`${s.url}/api/draft`, { spec: { ...example, bio: "short" } });
    assert.equal(res.status, 422);

    const page = await browser.newPage();
    await page.goto(s.url);
    await page.getByLabel("Name", { exact: true }).fill("Grace Hopper");
    await page.getByLabel("Role").fill("Computer Scientist");
    await page.getByLabel(/^Bio/).fill("I worked on the first compilers and on COBOL.");
    await page.getByLabel("Title").fill("A-0 System");
    await page.getByLabel(/^Description/).fill("An early compiler.");
    await page.getByLabel(/^Skills/).fill("Compilers, COBOL");
    await page.getByLabel("Email").fill("grace@example.com");
    await page.getByLabel("Color theme").selectOption("ocean");
    await page.getByRole("button", { name: "Preview the default site" }).click();
    await page.getByText(/Default design, Ocean theme/).waitFor({ timeout: 60_000 });
    const frame = page.frameLocator("#draft-frame");
    await frame.getByRole("heading", { name: "Grace Hopper" }).waitFor();
    assert.equal(await frame.locator("html").getAttribute("data-theme"), "ocean");
    // Links inside the preview stay under /draft/.
    await frame.getByRole("link", { name: "Projects", exact: true }).click();
    await frame.getByRole("heading", { name: "A-0 System" }).waitFor();
  } finally {
    await browser.close();
    await s.close();
  }
});

/** An approved site "jane-doe" in the server's sites folder, with 1 earlier request. */
async function addApprovedSite(s) {
  const { siteDir } = await createWorkspace({ ...example, name: "Jane Approved", requests: ["Show the tags as pills"] }, join(s.runsDir, "_tmp"));
  const site = join(s.sitesDir, "jane-doe");
  spawnSync("cp", ["-R", siteDir, site]);
  spawnSync("rm", [join(site, "node_modules")]);
  await writeFile(join(site, "FACTORY_RUN.json"), JSON.stringify({ approvedAt: "2026-12-20T10:00:00.000Z", requestsHistory: ["Show the tags as pills"] }));
  return site;
}

test("a person can load an existing portfolio, edit it, and see the changes", { timeout: 120_000 }, async () => {
  const s = await start();
  const site = await addApprovedSite(s);
  const browser = await launchBrowser();
  try {
    // The API accepts only listed portfolios as a start point.
    const list = await (await fetch(`${s.url}/api/portfolios`)).json();
    assert.deepEqual(list.portfolios.map((p) => [p.slug, p.kind]), [["jane-doe", "approved"]]);
    const source = list.portfolios[0].source;
    let res = await fetch(`${s.url}/api/portfolio?source=${encodeURIComponent("../../etc")}`);
    assert.equal(res.status, 400);
    res = await post(`${s.url}/api/spec`, { spec: example, overwrite: true });
    res = await post(`${s.url}/api/run`, { slug: "jane-doe", noAgent: true, from: "/etc" });
    assert.equal(res.status, 400);
    assert.equal(s.runs.length, 0);

    const page = await browser.newPage();
    await page.goto(s.url);
    await page.getByLabel("Portfolio").selectOption(source);
    await page.getByText(/Editing .*jane-doe/).waitFor();
    assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Jane Approved");
    assert.equal(await page.getByLabel("Site address").inputValue(), "jane-doe");
    assert.equal(await page.getByLabel(/^Change requests/).inputValue(), "");
    await page.getByText("Show the tags as pills").waitFor();
    // The preview shows the existing site, not the template.
    await page.getByText(/Current site, /).waitFor({ timeout: 60_000 });
    await page.frameLocator("#draft-frame").getByRole("heading", { name: "Jane Approved" }).waitFor();

    await page.getByLabel(/^Change requests/).fill("Make the headings larger.");
    await page.getByRole("button", { name: "Save the spec" }).click();
    await page.getByText("Saved as specs/jane-doe.json").waitFor();
    await page.getByLabel("Test run without the AI agents").check();
    await page.getByRole("button", { name: "Start the factory" }).click();
    await page.getByText("The site passed all checks and the review.").waitFor();
    assert.equal(s.runs[0].opts.from, site);
    const changes = page.getByRole("link", { name: "View changes" });
    assert.equal(await changes.getAttribute("href"), `${s.url}/changes/${RUN_ID}/CHANGES.md`);
    assert.match(await (await fetch(`${s.url}/changes/${RUN_ID}/CHANGES.md`)).text(), /Changes in run/);
    assert.match(await (await fetch(`${s.url}/changes/${RUN_ID}/changes.diff`)).text(), /diff --git/);
    assert.equal((await fetch(`${s.url}/changes/${RUN_ID}/run.json`)).status, 404);
  } finally {
    await browser.close();
    await s.close();
  }
});

test("the run output on the page also has the factory's error messages", async () => {
  const r = defaultRun("specs/no-such-spec.json", { noAgent: true, port: 4321 });
  let output = "";
  r.output.on("data", (d) => (output += d));
  const code = await r.done;
  await new Promise((done) => (r.output.readableEnded ? done() : r.output.on("end", done)));
  assert.notEqual(code, 0);
  assert.match(output, /no-such-spec\.json/);
});
