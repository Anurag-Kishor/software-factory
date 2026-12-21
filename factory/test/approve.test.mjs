import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approveInto, githubRepo, openPullRequest } from "../lib/approve.mjs";

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A run that passed, with a site, a spec, and CHANGES.md. */
async function passedRun(dir, { slug = "ada", editOf = null } = {}) {
  const runDir = join(dir, "runs", `${slug}-2026-12-21T10-00-00-000Z`);
  await mkdir(join(runDir, "site/src/data"), { recursive: true });
  await mkdir(join(runDir, "site/node_modules"), { recursive: true });
  await writeFile(join(runDir, "site/src/data/spec.json"), JSON.stringify({ slug, name: "Ada", requests: ["Add a Talks page"] }));
  await writeFile(join(runDir, "site/package.json"), "{}\n");
  await writeFile(join(runDir, "CHANGES.md"), `# Changes in run ${slug}-run\n\n- Status: **awaiting-approval**\n\n## Files\n\n### Added (1)\n`);
  await writeFile(join(runDir, "run.json"), JSON.stringify({ id: `${slug}-run`, slug, status: "awaiting-approval", editOf, totals: {} }));
  return runDir;
}

test("githubRepo reads https and ssh remotes", () => {
  assert.equal(githubRepo("https://github.com/Anurag-Kishor/software-factory.git"), "Anurag-Kishor/software-factory");
  assert.equal(githubRepo("git@github.com:Anurag-Kishor/software-factory.git\n"), "Anurag-Kishor/software-factory");
  assert.equal(githubRepo("https://gitlab.com/a/b.git"), null);
});

test("approveInto keeps the change log of earlier approvals, newest first", async () => {
  const dir = await mkdtemp(join(tmpdir(), "approve-"));
  const first = await passedRun(dir);
  await approveInto(first, dir);
  const second = await passedRun(join(dir, "b"));
  await approveInto(second, dir);
  const log = await readFile(join(dir, "sites/ada/CHANGELOG.md"), "utf8");
  assert.equal(log.match(/^## \d{4}-\d{2}-\d{2}: run ada-run$/gm).length, 2);
  assert.match(log, /Status: \*\*approved\*\*/);
  assert.match(log, /^### Files$/m);
  assert.ok(!existsSync(join(dir, "sites/ada/node_modules")));
  assert.deepEqual(JSON.parse(await readFile(join(dir, "sites/ada/FACTORY_RUN.json"), "utf8")).requestsHistory, ["Add a Talks page"]);
  await assert.rejects(approveInto(first, dir), /Only a run with status "awaiting-approval"/);
});

test("approval as a pull request pushes a branch with only the site and the spec", async () => {
  const dir = await mkdtemp(join(tmpdir(), "approve-pr-"));
  const remote = join(dir, "remote.git");
  git(dir, "init", "--bare", "-b", "main", remote);
  const repo = join(dir, "repo");
  git(dir, "clone", remote, repo);
  await mkdir(join(repo, "sites"));
  await writeFile(join(repo, "sites/.gitkeep"), "");
  await writeFile(join(repo, "README.md"), "local\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "start");
  git(repo, "push", "-u", "origin", "main");
  await writeFile(join(repo, "README.md"), "a local change that must stay out of the pull request\n");

  const runDir = await passedRun(dir);
  const r = await spawnPr(runDir, repo);
  assert.match(r.branch, /^factory\/ada-\d{8}-\d{6}$/);
  assert.equal(r.base, "main");
  assert.equal(r.opened, false);
  assert.equal(r.url, null, "the remote is not on GitHub");

  const files = git(repo, "ls-tree", "-r", "--name-only", `origin/${r.branch}`).split("\n").sort();
  assert.deepEqual(files, ["README.md", "sites/.gitkeep", "sites/ada/CHANGELOG.md", "sites/ada/FACTORY_RUN.json", "sites/ada/package.json", "sites/ada/src/data/spec.json", "specs/ada.json"]);
  assert.equal(git(repo, "show", `origin/${r.branch}:README.md`), "local");
  assert.match(git(repo, "log", "-1", "--format=%s", `origin/${r.branch}`), /^Factory: add ada portfolio$/);
  // The local checkout is not changed, and the run is marked as approved.
  assert.equal(await readFile(join(repo, "README.md"), "utf8"), "a local change that must stay out of the pull request\n");
  assert.ok(!existsSync(join(repo, "sites/ada")));
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  assert.equal(run.status, "approved");
  assert.equal(run.pullRequest.branch, r.branch);
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1, "the temporary worktree is removed");
});

async function spawnPr(runDir, repo) {
  // git needs a user for the commit in the worktree.
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "Test";
  process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.com";
  return openPullRequest(runDir, { repoDir: repo, useGh: false });
}

test("a failed push leaves the run ready to approve again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "approve-fail-"));
  const remote = join(dir, "remote.git");
  git(dir, "init", "--bare", "-b", "main", remote);
  const repo = join(dir, "repo");
  git(dir, "clone", remote, repo);
  await writeFile(join(repo, "README.md"), "x\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "start");
  git(repo, "push", "-u", "origin", "main");
  // The remote refuses every push, as GitHub does without write access.
  await writeFile(join(remote, "hooks/pre-receive"), "#!/bin/sh\necho 'Permission denied' >&2\nexit 1\n", { mode: 0o755 });
  const runDir = await passedRun(dir);
  await assert.rejects(spawnPr(runDir, repo), /git push .* failed/);
  assert.equal(JSON.parse(await readFile(join(runDir, "run.json"), "utf8")).status, "awaiting-approval");
  assert.equal(git(repo, "branch", "--list", "factory/*"), "");
});
