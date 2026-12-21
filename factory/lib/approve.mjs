// The human gate: an approved run becomes sites/<slug>/, and (with a pull
// request) a branch that a person reviews and merges. The deploy workflow
// publishes sites/ after the merge.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run as exec } from "./checks.mjs";
import { ROOT } from "./workspace.mjs";

/**
 * Copy the site of an approved run to <root>/sites/<slug>/, with FACTORY_RUN.json
 * and CHANGELOG.md (each approved run, newest first). Marks the run as approved.
 * Throws if the run is not "awaiting-approval". Returns { run, target }.
 */
export async function approveInto(runDir, root = ROOT) {
  const logFile = join(runDir, "run.json");
  const run = JSON.parse(await readFile(logFile, "utf8"));
  if (run.status !== "awaiting-approval") {
    throw new Error(`Run status is "${run.status}". Only a run with status "awaiting-approval" can be approved.`);
  }
  const target = join(root, "sites", run.slug);
  const oldLog = await readFile(join(target, "CHANGELOG.md"), "utf8").catch(() => "");
  const changes = await readFile(join(runDir, "CHANGES.md"), "utf8").catch(() => `# Changes in run ${run.id}\n\n(no CHANGES.md)\n`);
  await rm(target, { recursive: true, force: true });
  await cp(join(runDir, "site"), target, {
    recursive: true,
    filter: (src) => !/[/\\](node_modules|dist|\.astro)([/\\]|$)/.test(src),
  });

  run.status = "approved";
  run.approvedAt = new Date().toISOString();
  await writeFile(logFile, JSON.stringify(run, null, 2) + "\n");
  const spec = JSON.parse(await readFile(join(runDir, "site/src/data/spec.json"), "utf8"));
  await writeFile(join(target, "FACTORY_RUN.json"), JSON.stringify({ id: run.id, approvedAt: run.approvedAt, totals: run.totals, loops: run.loops, editOf: run.editOf ?? null, requestsHistory: run.requestsHistory ?? spec.requests ?? [] }, null, 2) + "\n");

  // One level down for each heading, so that each run is a "##" section of the log.
  const entry = changes
    .replace(/^### /gm, "#### ")
    .replace(/^## /gm, "### ")
    .replace("- Status: **awaiting-approval**", "- Status: **approved**")
    .replace(/^# Changes in run (.*)$/m, `## ${run.approvedAt.slice(0, 10)}: run $1`);
  const header = `# Change log of ${run.slug}\n\nEach approved run, newest first. The line changes of a run are in runs/<run id>/changes.diff and in the git history of this folder.\n\n`;
  const older = oldLog.includes("\n## ") ? oldLog.slice(oldLog.indexOf("\n## ") + 1) : "";
  await writeFile(join(target, "CHANGELOG.md"), header + entry + (older ? "\n" + older : ""));
  return { run, target };
}

/** "owner/repo" from a GitHub remote URL (https or ssh), or null. */
export function githubRepo(remoteUrl) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(\.git)?\/?$/.exec(remoteUrl.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

async function git(args, cwd) {
  const r = await exec("git", args, { cwd });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.output.trim()}`);
  return r.output.trim();
}

/**
 * Approve a run as a pull request. The local checkout is not changed: the work
 * is done in a temporary git worktree made from the remote's default branch.
 *  1. Copy the site to sites/<slug>/ in the worktree (see approveInto).
 *     The spec of the run is saved as specs/<slug>.json too.
 *  2. Commit only sites/<slug>/ and specs/<slug>.json on a new branch factory/<slug>-<time>, and push it.
 *  3. Open the pull request with the GitHub CLI (`gh`) if it is installed and
 *     signed in. If not, return the GitHub page that makes the pull request.
 * Returns { branch, base, url, opened, title }.
 */
export async function openPullRequest(runDir, { repoDir = ROOT, remote = "origin", useGh = true } = {}) {
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  if (run.status !== "awaiting-approval") {
    throw new Error(`Run status is "${run.status}". Only a run with status "awaiting-approval" can be approved.`);
  }
  const remoteUrl = await git(["remote", "get-url", remote], repoDir);
  // The default branch of the remote, or "main" if the clone does not know it.
  const head = await exec("git", ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], { cwd: repoDir });
  const base = (head.code === 0 && head.output.trim().replace(`${remote}/`, "")) || "main";
  await git(["fetch", remote, base], repoDir);

  const worktree = await mkdtemp(join(tmpdir(), "factory-pr-"));
  const branch = `factory/${run.slug}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}`;
  const edit = run.editOf ? "Update" : "Add";
  const title = `Factory: ${edit.toLowerCase()} ${run.slug} portfolio`;
  const runJson = await readFile(join(runDir, "run.json"), "utf8");
  let pushed = false;
  try {
    await git(["worktree", "add", "-b", branch, worktree, `${remote}/${base}`], repoDir);
    await approveInto(runDir, worktree);
    await mkdir(join(worktree, "specs"), { recursive: true });
    await cp(join(runDir, "site/src/data/spec.json"), join(worktree, "specs", `${run.slug}.json`));
    await git(["add", "--all", "--", `sites/${run.slug}`, `specs/${run.slug}.json`], worktree);
    await git(["commit", "-m", `${title}\n\nRun ${run.id}. See sites/${run.slug}/CHANGELOG.md.`], worktree);
    await git(["push", "-u", remote, branch], worktree);
    pushed = true;
  } finally {
    await exec("git", ["worktree", "remove", "--force", worktree], { cwd: repoDir });
    await rm(worktree, { recursive: true, force: true });
    if (!pushed) {
      // Nothing reached the remote: the run can be approved again later.
      await writeFile(join(runDir, "run.json"), runJson);
      await exec("git", ["branch", "-D", branch], { cwd: repoDir });
    }
  }

  const repo = githubRepo(remoteUrl);
  const result = { branch, base, title, opened: false, url: repo ? `https://github.com/${repo}/compare/${base}...${encodeURIComponent(branch)}?expand=1` : null };
  if (useGh && repo) {
    const changes = join(runDir, "CHANGES.md");
    const pr = await exec("gh", ["pr", "create", "--repo", repo, "--base", base, "--head", branch, "--title", title, "--body-file", changes], { cwd: repoDir });
    const url = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(pr.output)?.[0];
    if (pr.code === 0 && url) Object.assign(result, { url, opened: true });
  }
  const log = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  log.pullRequest = { branch, base, url: result.url, opened: result.opened };
  await writeFile(join(runDir, "run.json"), JSON.stringify(log, null, 2) + "\n");
  return result;
}
