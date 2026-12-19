#!/usr/bin/env node
// Intake form for the factory.
//
//   npm run intake            (then open http://127.0.0.1:4321)
//   PORT=5000 npm run intake
//
// The form makes a spec, the server validates it with spec/schema.json and
// saves it as specs/<slug>.json. The person can then start a factory run from
// the page and see its output. When the run ends, the page shows a link to the
// built site at /preview/<run-id>/. The server listens on 127.0.0.1 only.
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, extname, resolve, sep } from "node:path";
import { stat } from "node:fs/promises";
import { rm, rename } from "node:fs/promises";
import { validateSpec } from "../factory/lib/validate.mjs";
import { ROOT, createWorkspace } from "../factory/lib/workspace.mjs";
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
export async function buildDraft(spec, runsDir) {
  const draftsDir = join(runsDir, "_drafts");
  await rm(draftsDir, { recursive: true, force: true });
  const { siteDir } = await createWorkspace(spec, draftsDir);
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

export function createIntakeServer({ specsDir = SPECS, runsDir = join(ROOT, "runs"), runFactory = defaultRun, usageStatus = todayStatus } = {}) {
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
      if (req.method === "GET" && url.pathname === "/api/usage") {
        return json(res, 200, { ok: true, ...(await usageStatus()) });
      }
      if (req.method === "POST" && url.pathname === "/api/draft") {
        const { spec } = await readJson(req);
        const { ok, errors } = await validateSpec(spec);
        if (!ok) return json(res, 422, { ok: false, errors });
        if (drafting) return json(res, 409, { ok: false, errors: ["A preview build is already in progress. Wait a few seconds."] });
        try {
          drafting = buildDraft(spec, runsDir);
          await drafting;
        } finally {
          drafting = null;
        }
        return json(res, 200, { ok: true, url: `/draft/?v=${Date.now()}` });
      }
      if (req.method === "POST" && url.pathname === "/api/run") {
        const { slug, noAgent } = await readJson(req);
        if (typeof slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return json(res, 400, { ok: false, errors: ["bad slug"] });
        const file = join(specsDir, `${slug}.json`);
        if (!existsSync(file)) return json(res, 404, { ok: false, errors: [`specs/${slug}.json does not exist. Save the spec first.`] });
        if (running) return json(res, 409, { ok: false, errors: ["A factory run is already in progress. Wait for it to finish."] });
        if (!noAgent) {
          const { blocked } = await usageStatus();
          if (blocked.length) return json(res, 429, { ok: false, errors: ["The daily usage limit is reached, so the run does not start.", ...blocked] });
        }
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
        running = runFactory(file, { noAgent: Boolean(noAgent), port: req.socket.localPort });
        let output = "";
        running.output.on("data", (d) => {
          output += d;
          res.write(d);
        });
        const code = await running.done;
        running = null;
        const ready = /\[factory\] preview-ready: (\S+)/.exec(output);
        const status = /\[factory\] status: (\S+)/.exec(output)?.[1] ?? "unknown";
        let tail = `\n[intake] factory exit code: ${code}\n[intake] status: ${status}\n`;
        if (ready && existsSync(join(runsDir, ready[1], "preview"))) {
          tail += `[intake] preview: http://${req.headers.host}/preview/${ready[1]}/\n`;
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

function defaultRun(file, { noAgent, port }) {
  const args = [join(ROOT, "factory/run.mjs"), file, ...(noAgent ? ["--no-agent"] : [])];
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, INTAKE_PORT: String(port) } });
  child.stderr.pipe(child.stdout, { end: false });
  return { output: child.stdout, done: new Promise((r) => child.on("close", r)) };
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
