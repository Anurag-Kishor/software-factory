import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readdir, readFile, stat, mkdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { HtmlValidate } from "html-validate";
import { LinkChecker } from "linkinator";
import { chromium } from "playwright";
import { AxeBuilder } from "@axe-core/playwright";

const TEMPLATE_DIR = join(new URL("../..", import.meta.url).pathname, "template");
const PROTECTED = ["package.json", "package-lock.json", "astro.config.mjs", "APPROVED_PACKAGES.md"];

/** The maximum number of pages in a site. The 404 page is not counted. */
export function maxPages() {
  const n = Number(process.env.FACTORY_MAX_PAGES);
  return Number.isInteger(n) && n > 0 ? n : 7;
}

/**
 * Files in src/pages/ that are not static pages. A site may contain only
 * .astro and .md pages, with no dynamic routes ([param]) and no endpoints.
 */
export async function findNonStaticPages(siteDir) {
  const root = join(siteDir, "src", "pages");
  const problems = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      const rel = relative(siteDir, p).replace(/\\/g, "/");
      if (e.name.includes("[")) problems.push(`${rel}: dynamic routes are not allowed. Make one static page for each URL.`);
      else if (e.isDirectory()) await walk(p);
      else if (!/\.(astro|md)$/.test(e.name)) problems.push(`${rel}: only .astro and .md files can be in src/pages/ (no endpoints). Move other files to src/.`);
    }
  }
  await walk(root);
  return problems;
}

/**
 * The page rules: the home page "/" exists, the site has maxPages() pages or
 * fewer (404 not counted), and every page has a link from the site (no orphans).
 * `linked` is the set of page paths that the link crawl from "/" found.
 */
export function pageProblems(pages, linked, max = maxPages()) {
  const real = pages.filter((p) => !is404(p));
  const problems = [];
  if (!real.includes("/")) problems.push('the home page "/" is missing (src/pages/index.astro)');
  if (real.length > max) problems.push(`the site has ${real.length} pages; the maximum is ${max}: ${real.join(", ")}. Remove or merge pages.`);
  const orphans = real.filter((p) => p !== "/" && !linked.has(p));
  if (orphans.length) problems.push(`no link goes to these pages (add them to the nav in src/layouts/Base.astro): ${orphans.join(", ")}`);
  return problems;
}

const is404 = (p) => p === "/404.html" || p === "/404/";

/** The package name of an import, or null for relative, absolute, and astro: imports. */
export function packageName(spec) {
  if (/^(\.|\/|astro:|node:|data:|https?:)/.test(spec)) return null;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Find imports in src/ of packages that are not in package.json. */
export async function findUnapprovedImports(siteDir) {
  const pkg = JSON.parse(await readFile(join(siteDir, "package.json"), "utf8"));
  const allowed = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  const patterns = [
    /\bimport\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g, // import x from "p"; import "p"
    /\bimport\(\s*["']([^"']+)["']\s*\)/g, // import("p")
    /\bexport\s+[^"';]*?\s+from\s+["']([^"']+)["']/g, // export { x } from "p"
    /\brequire\(\s*["']([^"']+)["']\s*\)/g, // require("p")
    /@(?:import|plugin)\s+["']([^"']+)["']/g, // CSS @import "p"; @plugin "p"
  ];
  const problems = [];
  async function walk(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (/\.(astro|ts|tsx|js|mjs|jsx|css)$/.test(e.name)) {
        const text = await readFile(p, "utf8");
        for (const re of patterns) {
          for (const m of text.matchAll(re)) {
            const name = packageName(m[1]);
            if (name && !allowed.has(name)) problems.push(`${relative(siteDir, p)} imports "${m[1]}": the package "${name}" is not approved (see APPROVED_PACKAGES.md)`);
          }
        }
      }
    }
  }
  await walk(join(siteDir, "src"));
  return [...new Set(problems)];
}

/** Files that the agents must not change, compared with the template. */
export async function findChangedProtectedFiles(siteDir, templateDir = TEMPLATE_DIR) {
  const changed = [];
  for (const f of PROTECTED) {
    const [a, b] = await Promise.all([readFile(join(siteDir, f), "utf8").catch(() => null), readFile(join(templateDir, f), "utf8").catch(() => null)]);
    if (a !== b) changed.push(`${f} is different from the template. Do not change it.`);
  }
  return changed;
}

export const VIEWPORTS = [
  { name: "mobile", width: 375, height: 812 },
  { name: "desktop", width: 1280, height: 800 },
];

/** Run a command and collect its output. Never throws; returns { code, output }. */
export function run(cmd, args, { cwd, env = {}, timeoutMs = 180_000 } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, output });
    });
  });
}

async function listHtml(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listHtml(p)));
    else if (entry.name.endsWith(".html")) out.push(p);
  }
  return out;
}

const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".json": "application/json" };

/**
 * The base path of the site in the checks. The preview and GitHub Pages also
 * serve the site under a sub-path, so a link that does not use url() fails here too.
 */
export const CHECK_BASE = "/site-check/";

/**
 * A small static file server for dist/. With a base, only URLs under the base
 * are served. Returns { url, close }; url includes the base without its last "/".
 */
export async function serve(dir, base = "/") {
  const server = createServer(async (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let p = pathname.startsWith(base) ? join(dir, pathname.slice(base.length - 1)) : null;
    try {
      if (!p) throw new Error("outside the base");
      if ((await stat(p)).isDirectory()) p = join(p, "index.html");
      const body = await readFile(p);
      res.writeHead(200, { "content-type": MIME[extname(p)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { origin: `http://127.0.0.1:${server.address().port}`, url: `http://127.0.0.1:${server.address().port}${base.replace(/\/$/, "")}`, close: () => new Promise((r) => server.close(r)) };
}

/**
 * Start Chromium for the checks. Order: CHROME_PATH, Playwright's default
 * (chromium-headless-shell), Playwright's full Chromium, the installed Google Chrome.
 * A missing browser is an error of the factory, not a failed check.
 */
export async function launchBrowser() {
  const attempts = process.env.CHROME_PATH
    ? [{ executablePath: process.env.CHROME_PATH }]
    : [{}, { channel: "chromium" }, { channel: "chrome" }];
  const errors = [];
  for (const options of attempts) {
    try {
      return await chromium.launch(options);
    } catch (err) {
      errors.push(`${JSON.stringify(options)}: ${err.message.split("\n")[0]}`);
    }
  }
  throw new Error(`No browser for the checks. Run \`npx playwright install chromium\` or set CHROME_PATH.\n${errors.join("\n")}`);
}

/**
 * Run all automated checks on a site folder.
 * Returns { ok, checks: [{ name, ok, details }], pages, screenshots }.
 */
export async function runChecks(siteDir, { screenshotsDir }) {
  const checks = [];
  const add = (name, ok, details) => checks.push({ name, ok, details });

  // 0. Approved packages and protected files. These do not stop the other checks.
  const packageProblems = [...(await findUnapprovedImports(siteDir)), ...(await findChangedProtectedFiles(siteDir))];
  add("approved-packages", packageProblems.length === 0, packageProblems.length ? packageProblems.join("\n") : "only approved packages are imported; protected files are unchanged");

  // 1. Build under a sub-path (CHECK_BASE), as the preview and GitHub Pages do.
  const build = await run("npx", ["astro", "build"], { cwd: siteDir, env: { SITE_BASE: CHECK_BASE } });
  add("build", build.code === 0, build.code === 0 ? "astro build passed" : build.output.slice(-4000));
  if (build.code !== 0) return { ok: false, checks, pages: [], screenshots: [] };

  const dist = join(siteDir, "dist");
  const htmlFiles = await listHtml(dist);
  const pages = htmlFiles.map((f) => "/" + relative(dist, f).replace(/index\.html$/, "").replace(/\\/g, "/"));

  // 2. Static pages only (the page count and the orphan check come after the link crawl).
  const nonStatic = await findNonStaticPages(siteDir);

  // 3. HTML validation.
  const validator = new HtmlValidate({ extends: ["html-validate:standard"] });
  const htmlErrors = [];
  for (const file of htmlFiles) {
    const report = await validator.validateFile(file);
    for (const r of report.results) {
      for (const m of r.messages) htmlErrors.push(`${relative(dist, file)}:${m.line}:${m.column} ${m.ruleId}: ${m.message}`);
    }
  }
  add("html-validate", htmlErrors.length === 0, htmlErrors.length ? htmlErrors.slice(0, 30).join("\n") : `${htmlFiles.length} files valid`);

  // 5. Accessibility (axe) and screenshots at 2 widths.
  const screenshots = [];
  const a11yIssues = [];
  await mkdir(screenshotsDir, { recursive: true });
  const server = await serve(dist, CHECK_BASE);

  let browser;
  try {
    // 4. Internal links. Only links on the local server are checked, so the check works offline.
    const linkResult = await new LinkChecker().check({
      path: server.url + "/",
      recurse: true,
      linksToSkip: async (link) => !link.startsWith(server.origin),
    });
    const broken = linkResult.links.filter((l) => l.state === "BROKEN");
    const strip = (u) => u.replace(server.url, "");
    const outsideBase = broken.some((l) => !l.url.startsWith(server.url + "/"));
    const checked = linkResult.links.filter((l) => l.state === "OK").length;
    add("internal-links", broken.length === 0, broken.length ? broken.map((l) => `${l.status} ${l.url.startsWith(server.url + "/") ? strip(l.url) : l.url.replace(server.origin, "")} (from ${strip(l.parent ?? "")})`).join("\n") + (outsideBase ? `\nThe site is served under a sub-path (here ${CHECK_BASE}). A link that starts with "/" and does not use url() goes outside the site. Use url() for every internal link, for example url("#work") or url("projects/").` : "") : `${checked} internal links checked`);

    const linked = new Set(
      linkResult.links
        .filter((l) => l.state === "OK" && l.url.startsWith(server.url + "/"))
        .map((l) => {
          const path = new URL(l.url).pathname.slice(CHECK_BASE.length - 1);
          return path.endsWith("/") || path.endsWith(".html") ? path : path + "/";
        }),
    );
    const redirects = [];
    for (const file of htmlFiles) {
      if (/<meta[^>]+http-equiv=["']?refresh/i.test(await readFile(file, "utf8"))) {
        const path = "/" + relative(dist, file).replace(/index\.html$/, "").replace(/\\/g, "/");
        redirects.push(`${path} is a redirect page. To remove a page, delete its file in src/pages/ and remove the links to it. Do not make redirect pages.`);
      }
    }
    const pageIssues = [...nonStatic, ...redirects, ...pageProblems(pages.filter((p) => !redirects.some((r) => r.startsWith(p + " "))), linked)];
    add("pages", pageIssues.length === 0, pageIssues.length ? pageIssues.join("\n") : `${pages.filter((p) => !is404(p)).length} pages (maximum ${maxPages()}): ${pages.filter((p) => !is404(p)).join(", ")}`);

    // Home first, then the other pages in order. At most maxPages() + 1 pages get screenshots.
    const shotPages = ["/", ...pages.filter((p) => p !== "/" && !is404(p)).sort()].filter((p) => pages.includes(p)).slice(0, maxPages() + 1);
    browser = await launchBrowser();
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      for (const path of shotPages) {
        await page.goto(server.url + path, { waitUntil: "networkidle" });
        const name = `${vp.name}${path === "/" ? "-home" : path.replace(/\.html$/, "").replace(/\//g, "-").replace(/-$/, "")}.png`;
        const file = join(screenshotsDir, name);
        await page.screenshot({ path: file, fullPage: true });
        screenshots.push(file);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        if (overflow) a11yIssues.push(`${vp.name} ${path}: page is wider than the viewport (horizontal scroll)`);
        if (vp.name === "desktop") {
          const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
          for (const v of axe.violations) {
            if (v.impact === "serious" || v.impact === "critical") {
              a11yIssues.push(formatViolation(path, v));
            }
          }
        }
      }
      await context.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
  add("accessibility-and-layout", a11yIssues.length === 0, a11yIssues.length ? a11yIssues.join("\n") : "no serious axe violations, no horizontal scroll");

  return { ok: checks.every((c) => c.ok), checks, pages, screenshots };
}

/**
 * One axe violation as text the code agent can act on: the rule, and for each
 * element its CSS selector, its HTML, and axe's reason (for color-contrast:
 * the measured ratio, the colors, and the ratio that is needed).
 */
export function formatViolation(path, v, maxNodes = 3) {
  const lines = [`${path}: ${v.id} (${v.impact}) ${v.help} [${v.nodes.length} elements] ${v.helpUrl ?? ""}`.trim()];
  for (const node of v.nodes.slice(0, maxNodes)) {
    const reason = (node.failureSummary ?? "").replace(/\s*\n\s*/g, " ").replace(/^Fix (any|all) of the following: /, "");
    lines.push(`  - element: ${node.target.join(" ")}`);
    lines.push(`    html: ${node.html.replace(/\s+/g, " ").slice(0, 200)}`);
    if (reason) lines.push(`    reason: ${reason.slice(0, 300)}`);
  }
  if (v.nodes.length > maxNodes) lines.push(`  - and ${v.nodes.length - maxNodes} more elements`);
  return lines.join("\n");
}

export function formatChecks(result) {
  return result.checks.map((c) => `${c.ok ? "PASS" : "FAIL"} ${c.name}\n${c.ok ? "" : c.details + "\n"}`).join("");
}
