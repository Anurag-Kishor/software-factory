#!/usr/bin/env node
// Usage: node factory/validate.mjs <spec.json> [...more]
import { loadSpec, validateSpec } from "./lib/validate.mjs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: node factory/validate.mjs <spec.json> [...]");
  process.exit(2);
}
let failed = 0;
for (const file of files) {
  const { ok, errors } = await validateSpec(await loadSpec(file));
  if (ok) console.log(`PASS ${file}`);
  else {
    failed++;
    console.log(`FAIL ${file}\n  - ${errors.join("\n  - ")}`);
  }
}
process.exit(failed ? 1 : 0);
