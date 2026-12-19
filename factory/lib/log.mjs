import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Run log: one JSON file for each run, rewritten after each step. */
export class RunLog {
  constructor(runDir, meta) {
    this.file = join(runDir, "run.json");
    this.data = { ...meta, startedAt: new Date().toISOString(), status: "running", steps: [], totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, agentTurns: 0 } };
  }

  async step(name, fields = {}) {
    const entry = { name, at: new Date().toISOString(), ...fields };
    this.data.steps.push(entry);
    if (fields.agent) {
      const a = fields.agent;
      this.data.totals.costUsd += a.costUsd ?? 0;
      this.data.totals.inputTokens += a.inputTokens ?? 0;
      this.data.totals.outputTokens += a.outputTokens ?? 0;
      this.data.totals.agentTurns += a.turns ?? 0;
    }
    console.log(`[factory] ${name}${fields.ok === false ? " FAILED" : ""}${fields.summary ? `: ${fields.summary}` : ""}`);
    await this.save();
    return entry;
  }

  async finish(status, fields = {}) {
    Object.assign(this.data, fields, { status, finishedAt: new Date().toISOString() });
    this.data.durationMs = Date.parse(this.data.finishedAt) - Date.parse(this.data.startedAt);
    await this.save();
  }

  save() {
    return writeFile(this.file, JSON.stringify(this.data, null, 2) + "\n");
  }
}
