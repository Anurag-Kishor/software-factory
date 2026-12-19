# Software factory (prototype)

An AI software factory that makes simple portfolio web sites. A person writes a specification. AI agents build the site, automated checks test it, a review agent examines it, and a person approves it before it goes live.

## Pipeline

```
spec.json ─► 1 validate ─► 2 workspace ─► 3 code agent ─► 4 checks ─► 5 review agent
                                              ▲                            │
                                              └──── 6 fix loop (max 3) ◄───┘
                                                                           │ approved
                                                       7 human gate (pull request) ─► 8 deploy (GitHub Pages)
```

| Step | What it does | Where |
| --- | --- | --- |
| 1. Validate | Examines the spec against a JSON schema. A bad spec stops the run. | `spec/schema.json`, `factory/lib/validate.mjs` |
| 2. Workspace | Copies the Astro template into `runs/<id>/site` and writes the spec into it. | `factory/lib/workspace.mjs` |
| 3. Code agent | A Claude agent (Claude Agent SDK) builds the site and does the spec's `requests`. It can edit files and run `npx astro build` only. | `factory/lib/agents.mjs`, `prompts/code-agent.md` |
| 4. Checks | Build, 4 required pages, HTML validation, internal links, axe accessibility (serious and critical), no horizontal scroll, screenshots at 375 px and 1280 px. | `factory/lib/checks.mjs` |
| 5. Review agent | A read-only Claude agent compares the screenshots and source with the spec. It returns structured JSON: `approved`, `defects`. | `prompts/review-agent.md` |
| 6. Fix loop | Failed checks or blocker defects go back to the code agent. Maximum 3 loops. | `factory/run.mjs` |
| 7. Human gate | A passed run has status `awaiting-approval`. `npm run approve` copies the site to `sites/<slug>/`. In GitHub Actions, the factory opens a pull request instead. | `factory/approve.mjs`, `.github/workflows/factory.yml` |
| 8. Deploy | On each push to `main`, every site in `sites/` is built and published to GitHub Pages at `/<repo>/<slug>/`. | `.github/workflows/deploy.yml` |

Support parts:

- **Run log.** Each run writes `runs/<id>/run.json` (steps, tokens, cost, time, loops, check results) and `REPORT.md`.
- **Budget.** `--budget` (USD, default 5) limits the whole run. Each agent call gets `maxBudgetUsd` from what is left.
- **Guardrails.** Agents run with `permissionMode: "dontAsk"` and an allow-list of tools. They have no web access and do not load your own Claude settings.
- **Sandbox.** `Dockerfile` runs the factory in a new container for each run.

## Use it on your computer

Needs Node.js 22 or later.

```bash
npm run setup                 # installs packages and Playwright Chromium
export ANTHROPIC_API_KEY=...  # or: ant auth login

# Full run with agents
npm run factory -- specs/jane-doe.json

# Pipeline only, no agents and no API cost (the template renders the spec as it is)
npm run factory -- specs/jane-doe.json --no-agent

# Options
npm run factory -- specs/jane-doe.json --max-loops 3 --budget 5

# Approve a passed run
npm run approve -- runs/<run-id>
```

If Playwright cannot download Chromium, set `CHROME_PATH` to a local Chrome, for example `CHROME_PATH=/usr/bin/google-chrome`.

The model is `claude-opus-5-5`. Set `FACTORY_MODEL` to use a different model.

## Use it in GitHub Actions

1. Add the repository secret `ANTHROPIC_API_KEY`.
2. In **Settings > Actions > General**, turn on **Allow GitHub Actions to create and approve pull requests**.
3. In **Settings > Pages**, set **Source** to **GitHub Actions**.
4. Add a spec file to `specs/` and push it.
5. Run the **Factory run** workflow with the spec path.
6. Examine the pull request: it has the report, and the run's screenshots are in the workflow artifacts. Merge it to publish the site.

## Write a spec

See `spec/schema.json` and the example in `specs/jane-doe.json`. Required fields: `slug`, `name`, `role`, `bio`, `projects`, `skills`, `contact.email`, `theme` (`light`, `dark`, or `ocean`). The optional `requests` list (maximum 5) holds free-text changes for the code agent, for example "Show the project tags as small pills".

## Tests

```bash
npm test   # schema tests and pipeline tests with no agents
```
