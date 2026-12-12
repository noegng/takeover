# Takeover

[Try Takeover in your browser](https://takeover-shopflow.vercel.app/). Confirm the receipt email ticket (SHOP-1), correct SHOP-2 and SHOP-3 to Payments, then measure `retry` and `transaction`. Both rules fix two assignments. Only the first breaks the email test. Reload to reset the six fictional ShopFlow tickets. The Kafka demo uses 49 recorded decisions and keeps its own browser state.

The Jira project page ran on a development site on 12 December 2026. The team reviewed six sample tickets and reproduced both outcomes. A second installation, cross-account sharing and live Rovo checks remain unverified.

## Build the standalone demo

With both sets of dependencies installed, run `npm run build:public` from the repository root. Serve only `dist/public/` over HTTPS. Run `CHROME_PATH=/path/to/chrome npm run check:public` to test the static bundle without a server. The demo uses an in-memory project and the same rule evaluator as Forge. The Forge resource is built separately into `static/app/dist/`.

## Reproduce from a fresh clone

Requires Node.js 24 and npm. Nothing below needs an Atlassian account, a model, a private folder or a paid service.

```sh
npm ci                  # backend dependencies (Forge SDKs, offline only)
npm test                # backend tests, offline: fakes for Jira, KVS, Graph and the model
cd static/app
npm ci
npm run check           # TypeScript, frontend tests, production build into static/app/dist
npm run dev -- --host 127.0.0.1
```

The tests use bundled reference data and run without the private research archives. The optional browser check requires a local Chrome executable.

### Demo walkthrough (about 2 minutes)

Open the address Vite prints.

1. **Start reviewing.** KAFKA-21298: the agent chose Group Coordinator, the Jira reviewer chose Streams. Pick Streams (click, swipe or press →) and save a reason. The choice becomes a saved test.
2. **Proposal.** Recorded version B matches 39 of 49 historical Jira decisions, up from 37 for the active version A. It fixes three tickets and breaks one, KAFKA-21244.
3. Open **KAFKA-21244**, save the original Jira choice (Group Coordinator) with a reason, and return to the proposal. The score is still 39, but activation is now blocked because B fails a saved test. Reject it; **History** keeps the score and the reason.

Decisions are kept in this browser's local storage. **Agent → Reset workspace** clears them.

## How it works

```
recorded Kafka cases (static/app/src/routing-run.json, 49 tickets as Jira knew them 1 ms before the routing decision)
        │
        ▼
decision engine (static/app/src/decision.ts, pure functions)
  corrections = protected references, take precedence over Jira
  evaluate(candidate) → score before/after, gained, lost, conflicts with saved tests
  decide(approve) refused if incomplete, identical, or in conflict with a saved test
        │
        ▼
workspace UI (static/app/src/workspace.ts + takeover.ts) → local storage
```

Inside Jira, the project page and the Rovo action share one backend:

| Module | Role |
|---|---|
| `src/project.mjs` | Reads a ticket's component history **as the signed-in user**, rebuilds the title known just before the last component attribution, stores one shared test per project and ticket in Forge KVS, checks a proposed team (pass / blocked / untested). Re-checks Jira access on every call. Never writes to Jira |
| `src/rovo.mjs` | Rovo action `check-team-decision` (GET, read-only): returns `VERDICT: PASS`, `BLOCKED`, `UNTESTED` or `CHECK REFUSED` from `project.mjs`. No model decides the verdict |
| `src/graph.mjs` | Optional Teamwork Graph context (parent, blockers, goals) for the inspected ticket. Off unless `TAKEOVER_GRAPH=true` |
| `src/jira-reader.mjs`, `src/replay.mjs`, `src/mask.mjs` | Jira v3 issue and full changelog (whitelisted fields, fail-closed), strict rewind to a cutoff, masking of everything that could reveal the later decision |
| `src/run-replay.mjs`, `src/resolver.mjs`, `src/skills.mjs` | Earlier Skill Replay lab: replays two instructions on a masked ticket with `@forge/llm`. Refused with `billing_disabled` unless `SKILL_REPLAY_ALLOW_BILLED=true` |
| `src/forge-adapter.mjs`, `src/index.js` | Forge wiring: `asUser().requestJira` on an allowlist of paths, KVS, resolver and Rovo handlers |
| `manifest.template.yml`, `scripts/setup-manifest.mjs` | Manifest with a placeholder id. `npm run setup -- --app-id <ari>` renders `manifest.yml` (git-ignored), refuses without a well-formed id and drops the LLM module from the Takeover manifest |
| `static/app/` | Custom UI (Vite, TypeScript, no framework). See [static/app/README.md](static/app/README.md) |

Scopes requested: `read:jira-work`, `storage:app` (plus Graph scopes only with `TAKEOVER_GRAPH=true`).

### Reviewing a project rule

The project page reads up to 50 recently updated Jira tickets with components and checks additional accessible tickets with saved tests. Two similar corrections can suggest a routing rule. A reviewer can edit its keyword or phrase and destination, then simulate it on historical titles. Only matching tickets count towards the results.

The server repeats the simulation before recording a decision. A conflicting or unmeasured shared test blocks approval. Changing a Jira reference requires a reason. The rule, counts and reason are shared with project users. Approval records a decision only. Rovo checks saved ticket expectations and does not apply the proposed rule. No model runs during this simulation.

## Where the recorded data comes from

The 49 Kafka cases, the recorded answers of versions A, B and C (Qwen2.5-7B-Instruct run locally on 9–10 December 2026; a second pass of A and B gave identical answers) and the ReactOS and MariaDB figures were produced from public Apache, ReactOS and MariaDB Jira histories in a research folder (`spikes/`) that is **not** part of this repository. It holds full downloads with author names, so it stays private.

What ships instead:

- The recorded JSON the app displays (`static/app/src/routing-run.json`, `recorded-c.json`, `recorded-run.json`, `samples.json`).
- `static/app/fixtures/provenance/`: trimmed copies of the 15 source files the provenance tests read, with the same JSON shape but only the fields those tests compare (keys, components, cutoffs, priority changes, model answers, instructions). No author, comment, description or rendered field. The ticket title shown to the model is kept as a SHA-256 digest only.
- `static/app/fixtures/provenance/sources.json`: SHA-256 of each private source file and of the fixture trimmed from it. Anyone holding `spikes/` can run `node scripts/provenance-fixtures.mjs --check` in `static/app` to confirm the fixtures match.

The tests check the displayed JSON against these fixtures, not against the JSON itself: changing one answer, input or priority change in either side fails a test.

## Scripts and where they write

| Command | Needs | Writes |
|---|---|---|
| `npm test`, `npm run check` (app) | nothing | `static/app/dist/` (build) |
| `npm run setup -- --app-id <ari>` | a real Forge app id | `manifest.yml` at the root (git-ignored) |
| `npm run check:project` | `npm run build` in `static/app`, `CHROME_PATH` to a local Chrome or Chromium | screenshots in `dist/validation/frames/` (git-ignored), or `FRAMES_DIR` |
| `node scripts/demo-cut.mjs` | the frames above, `CHROME_PATH`, macOS `say`, `ffmpeg`, `ffprobe` | `FRAMES_DIR` and `takeover-rehearsal.mp4` in its parent (default `dist/validation/`) |
| `npm run record:*`, `node scripts/provenance-fixtures.mjs` (app) | the private `spikes/` folder next to the checkout, or `SPIKES_DIR` | files in `static/app/src/` or `static/app/fixtures/provenance/` only; a clear error without `spikes/` |
| `npm run dev` (app) with a local model | `llama-server` on 127.0.0.1:18520 (see the app README) | nothing on disk |

No script writes outside the repository unless you point `FRAMES_DIR` there. Before 12 December 2026, `check:project` and `demo-cut` wrote to `../../design/validation/`, outside the checkout.

## Prepare Forge locally

Run `npm run setup -- --prepare-registration` once from a fresh checkout. This creates a Git-ignored manifest without an app ID or Forge LLM. It preserves any existing manifest and makes no network requests. For an already registered app, use `npm run setup -- --app-id <ari>` instead.

Registration is a separate account action. Review the [billing terms](https://developer.atlassian.com/platform/forge/developer-space/billing-for-developer-spaces/) before proceeding. Development usage can incur charges. If you require a guaranteed zero spend, stop after local preparation.

For an authorized new registration, use the repository's local CLI, `./node_modules/.bin/forge register Takeover`, from the root once. It writes the issued ID into the manifest. Build the UI before linting and deploying. For external testing, follow the [Forge distribution guide](https://developer.atlassian.com/platform/forge/distribute-your-apps/).

## Limits

- **Development installation only.** External distribution, Jira dark mode and permissions across real accounts still need testing.
- **Model runs.** Kafka compares recorded versions. New model replays require a local model in development. ShopFlow checks literal rules without a model.
- **Storage depends on the environment.** Public ShopFlow resets on reload. Kafka uses browser storage. The installed Jira app uses Forge KVS.
- **Agreement with Jira is not ground truth.** A reference can be wrong; a correction replaces it but is one person's view.
- **Small model, small sample.** Qwen 7B, 49 Kafka cases (101 ReactOS, 132 MariaDB). The scores illustrate a regression pattern; they do not measure a production agent.
- Not tested: screen reader, Safari, Firefox, physical touch devices, a real team.

## Tests

- `npm test` (root): replay engine, Jira reader, masking, project service, Rovo action, Graph context, resolver, Forge wiring, manifest and setup script. Fakes only; `fetch` throws if touched.
- `npm test` in `static/app`: decision engine, workspace view, review deck, coaching, proposal routes (with a fake model), provenance of the recorded data against `fixtures/provenance/`.
