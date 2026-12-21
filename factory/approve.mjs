#!/usr/bin/env node
// Human gate: approve a run that passed.
//
//   node factory/approve.mjs runs/<run-id> --pr   (recommended)
//   node factory/approve.mjs runs/<run-id>
//
// --pr pushes a branch with only sites/<slug>/ and opens a pull request. A
// person reviews it and merges it; then the deploy workflow publishes the site.
// Your local checkout does not change. The pull request opens with the GitHub
// CLI (`gh`) if it is signed in; if not, the command prints the link that opens it.
//
// Without --pr, the site is copied to sites/<slug>/ in your checkout, and you
// commit and push it yourself.
import { relative, resolve } from "node:path";
import { approveInto, openPullRequest } from "./lib/approve.mjs";
import { ROOT } from "./lib/workspace.mjs";

const args = process.argv.slice(2);
const pr = args.includes("--pr");
const runDir = args.find((a) => !a.startsWith("--"));
if (!runDir) {
  console.error("Usage: node factory/approve.mjs runs/<run-id> [--pr]");
  process.exit(2);
}

try {
  if (pr) {
    const r = await openPullRequest(resolve(runDir));
    console.log(`[approve] branch: ${r.branch} (pushed)`);
    if (r.opened) console.log(`[approve] pr: ${r.url}`);
    else if (r.url) console.log(`[approve] compare: ${r.url}\nOpen this link and click "Create pull request". (Install and sign in to the GitHub CLI, \`gh auth login\`, to open it automatically.)`);
    else console.log("[approve] The remote is not on GitHub. Open a pull request for the branch on your git host.");
  } else {
    const { run, target } = await approveInto(resolve(runDir));
    console.log(`Approved. Site source is in ${relative(ROOT, target)}/`);
    console.log(`Next: git add ${relative(ROOT, target)} && git commit -m "Add ${run.slug} portfolio" && git push`);
    console.log("Or approve with a pull request: npm run approve -- <run> --pr");
  }
} catch (err) {
  console.error(`[approve] ${err.message}`);
  process.exit(1);
}
