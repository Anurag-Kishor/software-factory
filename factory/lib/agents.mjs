// Chooses the model provider for the code agent and the review agent.
//
//   FACTORY_PROVIDER=gemini  uses Gemini (needs GEMINI_API_KEY)
//   FACTORY_PROVIDER=claude  uses Claude through the Claude Agent SDK (needs ANTHROPIC_API_KEY or `ant auth login`)
//
// If FACTORY_PROVIDER is not set: Gemini when GEMINI_API_KEY is set, else Claude.
const provider = (process.env.FACTORY_PROVIDER || (process.env.GEMINI_API_KEY ? "gemini" : "claude")).toLowerCase();
if (!["gemini", "claude"].includes(provider)) {
  throw new Error(`FACTORY_PROVIDER must be "gemini" or "claude", not "${provider}"`);
}

const impl = provider === "gemini" ? await import("./agents-gemini.mjs") : await import("./agents-claude.mjs");

export const PROVIDER = provider;
export const MODEL = impl.MODEL;
export const runCodeAgent = impl.runCodeAgent;
export const runReviewAgent = impl.runReviewAgent;
