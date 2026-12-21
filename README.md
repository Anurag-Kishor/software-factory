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
| 1. Validate | Examines the spec against a JSON schema. A bad spec stops the run. You can make the spec with the intake form (`npm run intake`). | `spec/schema.json`, `factory/lib/validate.mjs` |
| 2. Workspace | Copies the Astro template into `runs/<id>/site` and writes the spec into it. | `factory/lib/workspace.mjs` |
| 3. Code agent | An AI agent (Gemini or Claude) builds the site and does the spec's `requests`. It can read and edit files in the site and run `npx astro build` only. | `factory/lib/agents.mjs`, `prompts/code-agent.md` |
| 4. Checks | Approved packages only, build, page rules (home page required, 7 pages maximum with `FACTORY_MAX_PAGES`, static `.astro`/`.md` pages only, a link to each page), HTML validation, internal links, axe accessibility (serious and critical), no horizontal scroll, screenshots at 375 px and 1280 px. A failure gives the element, its HTML, and the reason (for contrast: the colors and the ratio). The code agent can run the same checks itself (`node factory/check-site.mjs <site>`). | `factory/lib/checks.mjs` |
| 5. Review agent | A read-only agent compares the screenshots and source with the spec. It returns structured JSON: `approved`, `defects`. | `prompts/review-agent.md` |
| 6. Fix loop | Failed checks or blocker defects go back to the code agent. Maximum 3 loops. | `factory/run.mjs` |
| 7. Human gate | A passed run has status `awaiting-approval`. The factory also builds a preview copy in `runs/<id>/preview/`, which the intake server shows at `/preview/<id>/`. `npm run approve -- <run> --pr` (or **Create pull request** in the intake form) pushes a branch with only `sites/<slug>/` and `specs/<slug>.json`, and opens a pull request. CI checks the changed site again; a person reviews and merges; the deploy workflow publishes it. In GitHub Actions, the factory run opens the pull request itself. | `factory/approve.mjs`, `.github/workflows/factory.yml` |
| 8. Deploy | On each push to `main`, every site in `sites/` is built and published to GitHub Pages at `/<repo>/<slug>/`. | `.github/workflows/deploy.yml` |

Support parts:

- **Run log.** Each run writes `runs/<id>/run.json` (steps, tokens, cost, time, loops, check results) and `REPORT.md`.
- **Budget.** `--budget` (USD, default 5) limits the whole run. For Gemini, the limit applies only when you set the prices (see below).
- **Guardrails.** Agents get only file tools for the site folder, a build command, and the checks. They have no web access and cannot change `package.json`, `astro.config.mjs`, `APPROVED_PACKAGES.md`, or the spec.
- **Approved packages.** Agents can use only the packages installed in the template. See below.
- **Sandbox.** `Dockerfile` runs the factory in a new container for each run.

## Model providers

The factory can use Gemini or Claude for the 2 agents.

| | Gemini | Claude |
| --- | --- | --- |
| Sign-in | `GEMINI_API_KEY` (Google AI Studio), or your Google account through Vertex AI (see below) | `ANTHROPIC_API_KEY`, or `ant auth login` |
| Default model | The newest stable `gemini-<version>-pro` in your account's model list | `claude-opus-5-5` |
| Change the model | `GEMINI_MODEL` | `CLAUDE_MODEL` |
| Agent loop | A small tool loop in `factory/lib/agents-gemini.mjs` with 6 tools: `list_files`, `read_file`, `write_file`, `edit_file`, `run_build`, `run_checks` | The Claude Agent SDK, with an allow-list of its built-in tools |
| Review | 1 request with the screenshots as images and JSON output | An agent that opens the screenshots, with JSON output |
| Time limit | Each request: `GEMINI_TIMEOUT_MS` (default 180000). A time-out, HTTP 429, or 5xx is retried 2 times, and each retry shows in the output. | Handled by the SDK |
| Cost in the run log | Built-in list prices for `gemini-2.5-pro` and `gemini-2.5-flash`. For other models, or to correct the prices, set `GEMINI_PRICE_INPUT_PER_MTOK` and `GEMINI_PRICE_OUTPUT_PER_MTOK` (USD for 1M tokens) | From the SDK |

If `FACTORY_PROVIDER` is not set, the factory uses Gemini when `GEMINI_API_KEY` or `GOOGLE_CLOUD_PROJECT` is set, and Claude in all other cases. Set `FACTORY_PROVIDER=gemini` or `FACTORY_PROVIDER=claude` to choose.

### Gemini through Vertex AI with your Google sign-in

This way needs no API key. The factory uses Application Default Credentials.

1. Install the Google Cloud CLI (`gcloud`).
2. Select a Google Cloud project with billing turned on, and turn on the Vertex AI API:
   ```bash
   gcloud config set project YOUR_PROJECT_ID
   gcloud services enable aiplatform.googleapis.com
   ```
3. Sign in:
   ```bash
   gcloud auth application-default login
   ```
4. Set the project. The location is optional; the default is `global`.
   ```bash
   export GOOGLE_CLOUD_PROJECT=YOUR_PROJECT_ID
   export GOOGLE_CLOUD_LOCATION=global
   ```
5. Run the factory: `npm run factory -- specs/jane-doe.json`.

Your Google account needs the **Vertex AI User** role (`roles/aiplatform.user`) on the project. If `GEMINI_API_KEY` and `GOOGLE_CLOUD_PROJECT` are both set, the factory uses the API key. Set `GEMINI_BACKEND=vertex` to use Vertex AI.

If the factory cannot find a Pro model in the model list, set `GEMINI_MODEL` to a model ID that your project can use.

## Use it on your computer

Needs Node.js 22 or later.

```bash
npm run setup                 # installs packages and Playwright Chromium
export GEMINI_API_KEY=...     # Gemini with an API key
# or: export GOOGLE_CLOUD_PROJECT=...  after gcloud auth application-default login (Vertex AI)
# or: export ANTHROPIC_API_KEY=...  (or ant auth login) for Claude

# Full run with agents
npm run factory -- specs/jane-doe.json

# Pipeline only, no agents and no API cost (the template renders the spec as it is)
npm run factory -- specs/jane-doe.json --no-agent

# Options
npm run factory -- specs/jane-doe.json --max-loops 3 --budget 5

# Approve a passed run: push a branch and open a pull request (recommended)
npm run approve -- runs/<run-id> --pr

# Or copy the site to sites/<slug>/ in your checkout, and commit it yourself
npm run approve -- runs/<run-id>
```

With `--pr`, your local checkout does not change: the factory makes the branch in a temporary git worktree from `origin`'s default branch. It needs `git push` access to `origin`. If the GitHub CLI is installed and signed in (`gh auth login`), the pull request opens automatically. If not, the command prints a link; open it and click **Create pull request**. The pull request description is the run's `CHANGES.md`.

The checks start Chromium in this order: `CHROME_PATH`, Playwright's headless shell, Playwright's full Chromium, the installed Google Chrome. If none starts, the run stops with an error, not a failed check. If Playwright cannot download a browser, set `CHROME_PATH` to a local Chrome, for example `CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`.

## Use it in GitHub Actions

1. Add the repository secret `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY` for Claude). Vertex AI in GitHub Actions needs Workload Identity Federation, which this prototype does not set up. To pin a model, add the repository variable `GEMINI_MODEL` or `CLAUDE_MODEL`.
2. In **Settings > Actions > General**, turn on **Allow GitHub Actions to create and approve pull requests**.
3. In **Settings > Pages**, set **Source** to **GitHub Actions**.
4. Add a spec file to `specs/` and push it.
5. Run the **Factory run** workflow with the spec path.
6. Examine the pull request: it has the report, and the run's screenshots are in the workflow artifacts. Merge it to publish the site.

## Usage and limits

Each agent call adds 1 line to `.factory/usage.jsonl` (model, agent, input and output tokens, estimated cost). This file is not in git, and it stays when you delete `runs/`.

```bash
npm run usage            # today against the limits, the last 7 days, and each model
npm run usage -- --json
```

The intake form also shows today's usage at the top of the page.

Daily limits stop a new run with agents before it starts. A run that is in progress also gets only what is left of today's limits.

| Variable | Default | Limit |
| --- | --- | --- |
| `FACTORY_DAILY_BUDGET_USD` | `5` | Estimated cost for each day |
| `FACTORY_DAILY_TOKEN_LIMIT` | `2000000` | Input and output tokens for each day (this works also when the price of a model is unknown) |
| `FACTORY_DAILY_RUN_LIMIT` | `20` | Runs with agents for each day |

Set a variable to `0` for no limit. Days use the time zone of your computer. Test runs with `--no-agent` and the default preview use no model and are not counted.

The costs are estimates. Your Google Cloud bill is the final number. On the Google Cloud side, also do these steps:

1. **Budget alert.** In the Google Cloud console, go to **Billing > Budgets & alerts** and create a budget for the project, with email alerts at 50%, 90%, and 100%. A budget only sends alerts. It does not stop usage.
2. **Hard limit.** Go to **IAM & Admin > Quotas & System Limits**, filter for the Vertex AI API (`aiplatform.googleapis.com`), and lower the request quota for the Gemini model that you use. A quota stops requests above the limit; the factory then shows HTTP 429 errors.
3. **Usage graphs.** Go to **Vertex AI > Dashboard**, or **APIs & Services > Vertex AI API > Metrics**, to see requests, errors, and latency.

## Approved packages

The template has these packages, and the agents can use them to make the sites look good. `template/APPROVED_PACKAGES.md` tells the agents what each one is for and how to use it.

| Package | Use |
| --- | --- |
| `tailwindcss` 4, `@tailwindcss/typography` | Styles, and `prose` for long text |
| `@fontsource-variable/inter` (default), `space-grotesk`, `playfair-display`, `jetbrains-mono` | Self-hosted fonts |
| `astro-icon`, `@iconify-json/lucide`, `@iconify-json/simple-icons` | UI icons and brand logos as inline SVG |
| `motion` | Animations |
| `chart.js` | Charts |
| Built into Astro: `astro:transitions`, `astro:assets` | View transitions between pages, optimized images |

The `approved-packages` check fails a run if `src/` imports any other package, or if `package.json`, `package-lock.json`, `astro.config.mjs`, or `APPROVED_PACKAGES.md` is different from the template.

To approve a new package: run `npm install <name>` in `template/`, add a row to `template/APPROVED_PACKAGES.md`, and commit the 3 files.

## Order a site with the intake form

```bash
npm run intake      # then open http://127.0.0.1:4321
```

1. Fill in the form. The site address comes from your name; you can change it.
2. Optional: click **Preview the default site** (in "Look and changes"). The page builds the template with your data, with no agents and no cost, and shows it in a frame. Use it to decide what to write in **Change requests**. A new theme updates the preview.
3. Click **Save the spec**. The server validates the spec with `spec/schema.json` and saves it as `specs/<address>.json`. If an item is not valid, the page lists the items to correct.
4. Click **Start the factory**. The page shows the run output. Select **Test run without the AI agents** for a run with no cost.
5. When the run ends, click **Open the site**. The built site opens in a new tab at `http://127.0.0.1:4321/preview/<run-id>/`. The link also shows for a failed run if its build passed, so you can see what went wrong.
6. If the status is `awaiting-approval`, click **Create pull request**. The page pushes a branch and shows the link to the pull request (see `--pr` above).
7. A person reviews the pull request. The `sites` job in CI runs the factory's checks on the changed site again. Merge the pull request, and the deploy workflow publishes the site at `https://<owner>.github.io/<repo>/<slug>/`.
8. Run `git pull`, so that `sites/` on your computer has the new site, and **Start from** lists it for the next edit.

The server listens on `127.0.0.1` only and runs one factory run at a time. It does not replace an existing spec unless you select **Replace the existing spec**.

## Edit an existing portfolio

The factory can change a site that it made before, not only make new sites. An edit starts from the existing site, not from the template, so the design and the earlier changes stay.

In the intake form:

1. In **Start from**, select the portfolio. The list has each approved site in `sites/`, and the newest run of each portfolio whose build passed (also a failed run).
2. The form shows the data of that site, and the earlier change requests. The preview shows the current site.
3. Change the data, or write new change requests. Then save the spec and start the factory.
4. The factory makes a new run from that site. The existing site does not change until you approve the new run.

From the command line:

```sh
node factory/run.mjs specs/<slug>.json --from sites/<slug>    # an approved site
node factory/run.mjs specs/<slug>.json --from runs/<run-id>   # an earlier run
```

The code agent gets the earlier requests and keeps their results. `package.json`, `package-lock.json`, `astro.config.mjs`, and `APPROVED_PACKAGES.md` always come from the current template, so an edit can use newly approved packages.

## See what a run changed

Each run writes 2 files in `runs/<run-id>/`:

- `CHANGES.md`: the start point (the template or the existing site), the change requests, what the code agent says that it did, and the files that were added, changed, or removed.
- `changes.diff`: the line changes, compared with the start point.

After a run, the intake form shows **View changes** and **Line changes** links. `npm run approve` adds the run's `CHANGES.md` to `sites/<slug>/CHANGELOG.md`, newest first, so the approved site keeps a record of all its changes. `sites/<slug>/FACTORY_RUN.json` has the full list of requests (`requestsHistory`).

## Write a spec by hand

See `spec/schema.json` and the example in `specs/jane-doe.json`. Required fields: `slug`, `name`, `role`, `bio`, `projects`, `skills`, `contact.email`, `theme` (`light`, `dark`, or `ocean`). The optional `requests` list (maximum 5) holds free-text changes for the code agent, for example "Show the project tags as small pills".

### Pages

A site is not limited to the 4 pages of the template. A change request can add, change, rename, or remove pages:

- The home page (`/`) is required. All other pages are optional.
- A site can have 7 pages or fewer, home included. Set `FACTORY_MAX_PAGES` to change the limit. A 404 page is not counted.
- Pages are static: `.astro` or `.md` files in `src/pages/`. Dynamic routes and endpoints fail the checks.
- Each page must have a link to it (the agent adds new pages to the nav). A page with no link fails the checks.
- To remove a page, the agent deletes its file. A redirect page fails the checks.
- The checks build the site under a sub-path (`/site-check/`), as the preview and GitHub Pages do. A link that does not use `url()`, for example `/#work`, fails the internal-links check.
- The agents do not invent content. Put the text of a new page in the request, for example "Add a Talks page with this text: ...". A request can have 1000 characters.

The checks take screenshots of every page, and the review agent examines all of them.

## Tests

```bash
npm test   # schema, pipeline, Gemini agent (stub client, no API calls), and intake form tests
```
