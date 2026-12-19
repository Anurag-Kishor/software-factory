#!/usr/bin/env node
// Run the factory's automated checks on one site folder and print the report.
//   node factory/check-site.mjs [site-folder]   (default: the current folder)
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { runChecks, formatChecks } from "./lib/checks.mjs";

const siteDir = resolve(process.argv[2] ?? ".");
const result = await runChecks(siteDir, { screenshotsDir: join(tmpdir(), `factory-checks-${process.pid}`) });
console.log(formatChecks(result) || "no checks ran");
console.log(result.ok ? "ALL CHECKS PASS" : "SOME CHECKS FAIL");
process.exit(result.ok ? 0 : 1);
