import { readFile } from "node:fs/promises";
import Ajv from "ajv";
import addFormats from "ajv-formats";

const schemaUrl = new URL("../../spec/schema.json", import.meta.url);

/** Validate a spec object. Returns { ok, errors } with readable error strings. */
export async function validateSpec(spec) {
  const schema = JSON.parse(await readFile(schemaUrl, "utf8"));
  const ajv = new Ajv({ allErrors: true });
  addFormats(ajv);
  const check = ajv.compile(schema);
  const ok = check(spec);
  const errors = ok
    ? []
    : check.errors.map((e) => `${e.instancePath || "(root)"} ${e.message}${e.params?.allowedValues ? `: ${e.params.allowedValues.join(", ")}` : ""}`);
  return { ok, errors };
}

export async function loadSpec(path) {
  const text = await readFile(path, "utf8");
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err.message}`);
  }
}
