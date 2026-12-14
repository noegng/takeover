# Development

Requires Node.js 24 and npm. Everything in "Reproduce" runs offline: no Atlassian account, no model, no private research folder, no paid service.

## Reproduce from a fresh clone

```sh
npm ci                  # backend dependencies (Forge SDKs, used offline only)
npm test                # backend tests: fakes for Jira, KVS, Graph and the model; fetch throws if touched
cd static/app
npm ci
npm run check           # TypeScript, frontend tests, production build into static/app/dist
npm run dev -- --host 127.0.0.1
```

Open the address Vite prints. The Kafka walkthrough is in the [README](../README.md#try-it-in-five-steps) (second extension) and in [static/app/README.md](../static/app/README.md). The tests use bundled reference data. The optional browser checks need a local Chrome executable.

To see the Jira project page without Forge, open the dev server with `?fake-jira`: a development-only route runs the real project resolver against a fake SHOP project. Use `?fake-jira=empty` to preview onboarding and `?fake-jira=error` to check a refused read. These flags are absent from `vite build`.

## Build the standalone demo

```sh
npm run build:public                              # from this folder; writes dist/public/
CHROME_PATH=/path/to/chrome npm run check:public  # drives the static bundle in Chromium, no server, no outside request
```

Serve only `dist/public/` over HTTPS. The demo uses an in-memory project and the same rule evaluator as Forge. The Forge resource is built separately into `static/app/dist/`.

## Scripts and where they write

| Command | Needs | Writes |
|---|---|---|
| `npm test` (root) | Node 24, Bash for the routing demo | temporary test fixtures outside the checkout |
| `bash examples/routing/ci-check.sh` | Node 24 and Bash, no dependency installation | temporary predictions and verdicts removed on exit |
| `npm run check` (`static/app`) | `static/app` dependencies | `static/app/dist/` (build) |
| `node scripts/verify-rovo.mjs` | nothing, no network | nothing; prints each prompt of [ROVO.md](ROVO.md) and the line the action returns |
| `node scripts/measure-impact.mjs` (`--json`) | nothing, no network | nothing; prints the figures of [IMPACT.md](IMPACT.md) |
| `npm run setup -- --app-id <ari>` | a real Forge app id | `manifest.yml` at the root (git-ignored) |
| `npm run setup -- --prepare-registration` | nothing, no network | an unregistered, git-ignored `manifest.yml` without app id or LLM module; keeps an existing manifest |
| `npm run build:public` | `static/app` dependencies | `dist/public/` |
| `npm run check:public` | `dist/public/`, `CHROME_PATH` | temporary ShopFlow download removed after the CLI check |
| `npm run check:project` | `npm run build` in `static/app`, `CHROME_PATH` | screenshots in `dist/validation/frames/` (git-ignored), or `FRAMES_DIR` |
| `node scripts/demo-cut.mjs` | the frames above, `CHROME_PATH`, macOS `say`, `ffmpeg`, `ffprobe` | `FRAMES_DIR` and `takeover-rehearsal.mp4` in its parent (default `dist/validation/`) |
| `npm run record:*`, `node scripts/provenance-fixtures.mjs` (`static/app`) | the private `spikes/` folder next to the checkout, or `SPIKES_DIR` | files in `static/app/src/` or `static/app/fixtures/provenance/` only; a clear error without `spikes/` |
| `npm run dev` (`static/app`) with a local model | `llama-server` on 127.0.0.1:18520 ([instructions](../static/app/README.md)) | nothing on disk |

No script writes outside the repository unless you point `FRAMES_DIR` there. Before 12 December 2026, `check:project` and `demo-cut` wrote outside the checkout.

`check:project` opens the project page with doubles for Jira, the bridge and Forge storage. It checks, among other things, that a saved test survives a reload in a second page, that the retry rule is rejected and the transaction rule approved with both reasons visible after a reload, that Rovo's handler also refuses Checkout, and widths of 320, 390, 768 and 1440 px.

## Prepare Forge locally

`npm run setup -- --prepare-registration` once from a fresh checkout creates a git-ignored manifest without an app id or Forge LLM. It makes no network request. For an already registered app, use `npm run setup -- --app-id <ari>`.

Registration is a separate account action. Review the [billing terms](https://developer.atlassian.com/platform/forge/developer-space/billing-for-developer-spaces/) first: development usage can incur charges. To guarantee zero spend, stop after local preparation.

To register, run `./node_modules/.bin/forge register Takeover` from this folder once. It writes the issued id into the manifest. Build the UI (`npm run build` in `static/app`) before linting and deploying. For installs outside your organisation, follow the [Forge distribution guide](https://developer.atlassian.com/platform/forge/distribute-your-apps/).

Billed model calls are off. The resolver refuses them (`billing_disabled`) unless `SKILL_REPLAY_ALLOW_BILLED=true` is set, and the Takeover manifest has no LLM module.

## Tests

- `npm test` (root): replay engine, Jira reader, masking, project service, shared-test access between two simulated users, governance (administrator roles, keyed pseudonym, test retirement, audit visibility), active rules, Rovo action and the quotes in `docs/ROVO.md`, impact figures, Graph context, resolver, Forge wiring, manifest and setup script. Fakes only. Run a single file with `node --test test/<name>.test.mjs`.
- `npm test` in `static/app`: decision engine, workspace view, review deck, coaching, proposal routes (fake model), provenance of the recorded data against `fixtures/provenance/`.
- Browser checks: `check:public` (static bundle) and `check:project` (project page). Both need `CHROME_PATH`.
