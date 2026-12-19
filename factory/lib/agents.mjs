// Chooses the model provider for the code agent and the review agent.
//
//   FACTORY_PROVIDER=gemini  uses Gemini (needs GEMINI_API_KEY, or GOOGLE_CLOUD_PROJECT
//                            and `gcloud auth application-default login` for Vertex AI)
//   FACTORY_PROVIDER=claude  uses Claude through the Claude Agent SDK (needs ANTHROPIC_API_KEY or `ant auth login`)
//
// If FACTORY_PROVIDER is not set: Gemini when GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT is set, else Claude.
const useGemini = process.env.GEMINI_API_KEY || process.env.GOOGLE_CLOUD_PROJECT;
const provider = (process.env.FACTORY_PROVIDER || (useGemini ? "gemini" : "claude")).toLowerCase();
if (!["gemini", "claude"].includes(provider)) {
  throw new Error(`FACTORY_PROVIDER must be "gemini" or "claude", not "${provider}"`);
}

const impl = provider === "gemini" ? await import("./agents-gemini.mjs") : await import("./agents-claude.mjs");

export const PROVIDER = provider;
/** Resolves the model (Gemini can pick it from the API's model list). Call it before the agents. */
export const init = impl.init;
export const model = impl.model;
export const runCodeAgent = impl.runCodeAgent;
export const runReviewAgent = impl.runReviewAgent;
