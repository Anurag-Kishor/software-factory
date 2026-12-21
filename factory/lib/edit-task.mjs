/** The first task for an edit of an existing site. */
export function editTask(spec, edit) {
  const earlier = edit.earlierRequests.length ? edit.earlierRequests.map((r, i) => `${i + 1}. ${r}`).join("\n") : "(none)";
  return `This site already exists. It is an approved or earlier version of this portfolio. Edit it; do not rebuild it from the start.
- Keep the current design, layout, pages, and content, except where this task asks for a change.
- Do each item in the spec's "requests" list. These are the new change requests.
- The spec in src/data/spec.json can have new or changed content (for example a new project or skill). Show all of the spec content on the site.
- The earlier requests below are already done. Keep their results, unless a new request changes them.

Earlier requests (already done):
${earlier}

Specification:
${JSON.stringify(spec, null, 2)}`;
}

/** Text for the review agent when the run is an edit. */
export function editReviewNote(edit) {
  return edit ? `This run is an edit of an existing site. Examine the new requests in "requests". Also make sure that the site still has the results of these earlier requests, unless a new request changes them:\n${edit.earlierRequests.map((r, i) => `${i + 1}. ${r}`).join("\n") || "(none)"}\n\n` : "";
}
