/** JSON schema for the review agent's answer. Both providers use it. */
export const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["approved", "defects", "summary"],
  properties: {
    approved: { type: "boolean" },
    summary: { type: "string" },
    defects: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "page", "description", "fix"],
        properties: {
          severity: { type: "string", enum: ["blocker", "minor"] },
          page: { type: "string" },
          description: { type: "string" },
          fix: { type: "string" },
        },
      },
    },
  },
};
