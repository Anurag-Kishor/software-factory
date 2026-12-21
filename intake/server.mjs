#!/usr/bin/env node
// Intake form for the factory.
//
//   npm run intake            (then open http://127.0.0.1:4321)
//   PORT=5000 npm run intake
//
// The form makes a spec, the server validates it with spec/schema.json and
// saves it as specs/<slug>.json. The person can then start a factory run from
// the page and see its output. When the run ends, the page shows a link to the
// built site at /preview/<run-id>/. The person can also load an existing
// portfolio (an approved site in sites/ or an earlier run) and edit it with new
// change requests. The server listens on 127.0.0.1 only.
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { join, extname, resolve, sep } from "node:path";
import { stat } from "node:fs/promises";
import { rm, rename } from "node:fs/promises";
import { validateSpec } from "../factory/lib/validate.mjs";
import { ROOT, createWorkspace, listPortfolios, resolveSource } from "../factory/lib/workspace.mjs";
import { run } from "../factory/lib/checks.mjs";
import { todayStatus } from "../factory/lib/usage.mjs";

const SPECS = join(ROOT, "specs");
const PAGE = new URL("./index.html", import.meta.url);
const MAX_BODY = 200_000;
let running = null; // One factory run at a time.
let drafting = null; // One draft build at a time.

/**
 * Build the template with the spec and no agents, as fast as possible (no checks),
 * so that a person can see the default design before writing change requests.
 * The result is served at /draft/.
 */
export async function buildDraft(spec, runsDir, from) {
  const draftsDir = join(runsDir, "_drafts");
  await rm(draftsDir, { recursive: true, force: true });
  const { siteDir } = await createWorkspace(spec, draftsDir, { from });
  const b = await run("npx", ["astro", "build"], { cwd: siteDir, env: { SITE_BASE: "/draft/" } });
  if (b.code !== 0) throw new Error(`the build failed:\n${b.output.slice(-2000)}`);
  await rename(join(siteDir, "dist"), join(draftsDir, "current"));
}

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain" };
const RUN_ID = /^[a-z0-9-]+-\d{4}-\d{2}-\d{2}T[\dA-Z-]+$/;

/**
 * Serve runs/<id>/preview/ at /preview/<id>/, and the draft build at /draft/.
 * Returns false if the path is not one of these.
 */
async function servePreview(runsDir, pathname, res) {
  let root, rest;
  const changes = /^\/changes\/([^/]+)\/(CHANGES\.md|changes\.diff)$/.exec(pathname);
  if (changes) {
    if (!RUN_ID.test(changes[1])) return notFound(res);
    try {
      const body = await readFile(join(runsDir, changes[1], changes[2]));
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" });
      res.end(body);
    } catch {
      notFound(res);
    }
    return true;
  }
  const draft = /^\/draft(\/.*)?$/.exec(pathname);
  const m = /^\/preview\/([^/]+)(\/.*)?$/.exec(pathname);
  if (draft) {
    rest = draft[1];
    root = join(runsDir, "_drafts", "current");
    if (rest === undefined) return redirect(res, "/draft/");
  } else if (m) {
    const id = m[1];
    rest = m[2];
    if (!RUN_ID.test(id)) return notFound(res);
    if (rest === undefined) return redirect(res, `/preview/${id}/`);
    root = join(runsDir, id, "preview");
  } else {
    return false;
  }
  let file = resolve(root, "." + decodeURIComponent(rest));
  if (file !== root && !file.startsWith(root + sep)) return notFound(res);
  try {
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    notFound(res);
  }
  return true;
}

function redirect(res, location) {
  res.writeHead(301, { location });
  res.end();
  return true;
}

function notFound(res) {
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
  return true;
}

export function createIntakeServer({ specsDir = SPECS, runsDir = join(ROOT, "runs"), sitesDir = join(ROOT, "sites"), runFactory = defaultRun, approveRun = defaultApprove, usageStatus = todayStatus } = {}) {
  const portfolios = () => listPortfolios({ sitesDir, runsDir });
  /** The site folder for a "source" from the list, or null. Only listed sources are accepted. */
  async function sourceDir(source) {
    if (source == null || source === "") return null;
    const item = (await portfolios()).find((p) => p.source === source);
    if (!item) throw new Error(`${source} is not an existing portfolio`);
    return (await resolveSource(join(ROOT, item.source))).siteDir;
  }
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && (await servePreview(runsDir, url.pathname, res))) return;
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(await readFile(PAGE));
      }
      if (req.method === "GET" && url.pathname === "/schema.json") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(await readFile(join(ROOT, "spec/schema.json")));
      }
      if (req.method === "POST" && url.pathname === "/api/spec") {
        const { spec, overwrite } = await readJson(req);
        const { ok, errors } = await validateSpec(spec);
        if (!ok) return json(res, 422, { ok: false, errors });
        const file = join(specsDir, `${spec.slug}.json`);
        if (existsSync(file) && !overwrite) {
          return json(res, 409, { ok: false, errors: [`specs/${spec.slug}.json already exists. Select "Replace the existing spec" to replace it.`] });
        }
        await mkdir(specsDir, { recursive: true });
        await writeFile(file, JSON.stringify(spec, null, 2) + "\n");
        return json(res, 200, { ok: true, path: `specs/${spec.slug}.json`, slug: spec.slug });
      }
      if (req.method === "GET" && url.pathname === "/api/portfolios") {
        return json(res, 200, { ok: true, portfolios: await portfolios() });
      }
      if (req.method === "GET" && url.pathname === "/api/portfolio") {
        const dir = await sourceDir(url.searchParams.get("source"));
        if (!dir) return json(res, 400, { ok: false, errors: ["source is missing"] });
        const { spec, history } = await resolveSource(dir);
        return json(res, 200, { ok: true, source: url.searchParams.get("source"), spec, history });
      }
      if (req.method === "POST" && url.pathname === "/api/approve") {
        // Approve a run as a pull request (factory/approve.mjs --pr).
        const { runId } = await readJson(req);
        if (typeof runId !== "string" || !RUN_ID.test(runId) || !existsSync(join(runsDir, runId, "run.json"))) return json(res, 404, { ok: false, errors: ["no such run"] });
        const run = JSON.parse(await readFile(join(runsDir, runId, "run.json"), "utf8"));
        if (run.status !== "awaiting-approval") return json(res, 409, { ok: false, errors: [`The run has status "${run.status}". Only a run that passed can be approved.`] });
        if (running) return json(res, 409, { ok: false, errors: ["A factory run is in progress. Wait for it to finish."] });
        const { code, output } = await approveRun(join(runsDir, runId));
        const pr = /\[approve\] pr: (\S+)/.exec(output)?.[1];
        const compare = /\[approve\] compare: (\S+)/.exec(output)?.[1];
        if (code !== 0) return json(res, 500, { ok: false, errors: [output.trim().slice(-2000)] });
        return json(res, 200, { ok: true, url: pr ?? compare ?? null, opened: Boolean(pr), branch: /\[approve\] branch: (\S+)/.exec(output)?.[1] });
      }
      if (req.method === "GET" && url.pathname === "/api/usage") {
        return json(res, 200, { ok: true, ...(await usageStatus()) });
      }
      if (req.method === "POST" && url.pathname === "/api/draft") {
        const { spec, from } = await readJson(req);
        const { ok, errors } = await validateSpec(spec);
        if (!ok) return json(res, 422, { ok: false, errors });
        const fromDir = await sourceDir(from);
        if (drafting) return json(res, 409, { ok: false, errors: ["A preview build is already in progress. Wait a few seconds."] });
        try {
          drafting = buildDraft(spec, runsDir, fromDir ?? undefined);
          await drafting;
        } finally {
          drafting = null;
        }
        return json(res, 200, { ok: true, url: `/draft/?v=${Date.now()}` });
      }
      if (req.method === "POST" && url.pathname === "/api/run") {
        const { slug, noAgent, from } = await readJson(req);
        if (typeof slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return json(res, 400, { ok: false, errors: ["bad slug"] });
        const file = join(specsDir, `${slug}.json`);
        if (!existsSync(file)) return json(res, 404, { ok: false, errors: [`specs/${slug}.json does not exist. Save the spec first.`] });
        const fromDir = await sourceDir(from);
        if (running) return json(res, 409, { ok: false, errors: ["A factory run is already in progress. Wait for it to finish."] });
        if (!noAgent) {
          const { blocked } = await usageStatus();
          if (blocked.length) return json(res, 429, { ok: false, errors: ["The daily usage limit is reached, so the run does not start.", ...blocked] });
        }
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
        running = runFactory(file, { noAgent: Boolean(noAgent), port: req.socket.localPort, from: fromDir });
        let output = "";
        running.output.on("data", (d) => {
          output += d;
          res.write(d);
        });
        const code = await running.done;
        running = null;
        const ready = /\[factory\] preview-ready: (\S+)/.exec(output);
        const runId = /\[factory\] run id: (\S+)/.exec(output)?.[1];
        const status = /\[factory\] status: (\S+)/.exec(output)?.[1] ?? "unknown";
        let tail = `\n[intake] factory exit code: ${code}\n[intake] status: ${status}\n`;
        if (ready && existsSync(join(runsDir, ready[1], "preview"))) {
          tail += `[intake] preview: http://${req.headers.host}/preview/${ready[1]}/\n`;
        }
        if (runId && RUN_ID.test(runId) && existsSync(join(runsDir, runId, "CHANGES.md"))) {
          tail += `[intake] changes: http://${req.headers.host}/changes/${runId}/CHANGES.md\n`;
        }
        return res.end(tail);
      }
      json(res, 404, { ok: false, errors: ["not found"] });
    } catch (err) {
      if (!res.headersSent) json(res, 400, { ok: false, errors: [err.message] });
      else res.end(`\n[intake] error: ${err.message}\n`);
    }
  });
}

export function defaultRun(file, { noAgent, port, from }) {
  const args = [join(ROOT, "factory/run.mjs"), file, ...(noAgent ? ["--no-agent"] : []), ...(from ? ["--from", from] : [])];
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, INTAKE_PORT: String(port) } });
  // stdout and stderr in one stream, so that the page also shows error messages.
  const output = new PassThrough();
  let open = 2;
  for (const s of [child.stdout, child.stderr]) {
    s.pipe(output, { end: false });
    s.on("end", () => --open === 0 && output.end());
  }
  return { output, done: new Promise((r) => child.on("close", r)) };
}

function defaultApprove(runDir) {
  return run(process.execPath, [join(ROOT, "factory/approve.mjs"), runDir, "--pr"], { cwd: ROOT, timeoutMs: 120_000 });
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new Error("request is too large");
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new Error("request is not valid JSON");
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4321);
  createIntakeServer().listen(port, "127.0.0.1", () => {
    console.log(`Intake form: http://127.0.0.1:${port}`);
  });
}
