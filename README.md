# Takeover

Takeover turns Jira routing decisions into tests for the next version of an agent. A reviewer can spot a regression even when the overall score improves.

## Run locally

Use Node.js 24. From the repository root, run

```sh
npm ci
npm test
cd static/app
npm ci
npm run build
npm run dev -- --host 127.0.0.1
```

Open the address printed by Vite. Choose **Start reviewing**, select the Jira team for KAFKA-21298 and save a reason. Open **Proposal**. Version B matches 39 of 49 historical Jira decisions, up from 37. It fixes three tickets and breaks one. Open KAFKA-21244, save the original Jira choice with a reason and return to the proposal. The failed test prevents activation.

The walkthrough uses bundled answers and browser storage. It needs no Atlassian account or model. Some frontend provenance tests and recording scripts require separate research archives excluded from this repository.

## Forge integration

The project page reads Jira history as the signed-in user and saves shared component expectations in Forge KVS. A manual check and a read-only Rovo action compare a proposed team with a saved decision. Neither changes Jira. Teamwork Graph context is optional and disabled by default. These integrations have been tested offline with simulated services. Live verification is pending.

## Earlier Skill Replay lab

Leave billed model calls disabled. The following reference applies only to the original replay resolver.

A Jira project page (Custom UI, built separately in `static/app`) calls one resolver, `runReplay`.
It reads a ticket **as the signed-in user**, rewinds it to a cutoff, hides everything that could reveal the
later decision, and runs two skills (instructions) on the same masked input with the Forge LLMs API.

Read-only: the app requests `read:jira-work` and never writes to Jira. Nothing is stored.

## Contract

```
invoke('runReplay', { issueKey: 'PROJ-123', cutoff: '2026-03-03T11:00:00Z', skills: [skillA, skillB] })
  → { input: { asOf, summary, issueType, status }, decisions: [string, string] }
```

- `issueKey`: `^[A-Z][A-Z0-9_]*-[1-9]\d*$`. `cutoff`: ISO 8601 with an explicit time zone, not in the future,
  fractional seconds limited to 3 digits. `skills`: exactly two non-empty strings, 10 000 characters at most each.
  Any other key in the payload is refused.
- `input` is what both skills saw (it is also what the UI should show). `decisions[i]` is the model's answer to `skills[i]`, as written.
- **Failures reject the `invoke` promise** (nothing partial is ever returned). The message is `"<code>: <short text>"`;
  Forge prefixes it with `There was an error invoking the function - ` and may truncate long messages.

| code | meaning |
|---|---|
| `invalid_input`, `cutoff_in_future` | the payload was refused before any call |
| `billing_disabled` | billed runs are off on this deployment (the default): refused before any Jira read or model call, see below |
| `permission_denied` | Jira answered 401/403 for this user |
| `not_found` | Jira answered 404: the issue does not exist **or the user cannot see it** |
| `request_failed`, `invalid_response`, `changelog_truncated`, `non_progress`, `page_limit_exceeded`, `issue_updated_during_fetch` | the history could not be read completely and consistently |
| `cutoff_before_creation`, `incomplete_history`, `inconsistent_chain`, `inconsistent_history`, `ambiguous_order`, `ambiguous_field`, `invalid_*`, `missing_*` | strict replay could not prove the state at the cutoff |
| `llm_rate_limited`, `llm_failed`, `llm_invalid_response`, `llm_truncated` | a model call failed; if one skill fails, the whole run fails |
| `internal_error` | unexpected fault, generic message |

## What the model sees

`src/mask.mjs` builds the input from an allowlist: the cutoff, the summary, the issue type name and the status name
**at the cutoff**. Priority (even the value at the cutoff itself), the issue key, every id, descriptions, comments,
people and every change after the cutoff are absent. Jira is read with a field whitelist, and the strict replay
(`src/replay.mjs`) refuses on any gap or inconsistency instead of guessing.
Each skill is sent verbatim as the system message; the user message is the masked ticket as JSON plus
"Give your decision for this ticket." No temperature or top_p (the `*-5-5` models reject them). Default model:
`claude-sonnet-5-5` (`DEFAULT_MODEL` in `src/skills.mjs`).

## Layout

| path | role |
|---|---|
| `manifest.template.yml` | manifest with an `__FORGE_APP_ID__` placeholder. `manifest.yml` is generated and git-ignored |
| `scripts/setup-manifest.mjs` | renders `manifest.yml`; **refuses without a well-formed real app id** |
| `src/index.js` | Forge entry (`index.handler`), wiring only |
| `src/resolver.mjs`, `src/run-replay.mjs` | resolver and orchestration (validation, errors) |
| `src/jira-reader.mjs` | Jira v3 issue + complete changelog, whitelisted, fail-closed |
| `src/replay.mjs` | strict rewind to a cutoff (copied from `spikes/jira-history`) |
| `src/mask.mjs`, `src/skills.mjs` | masking; running a skill with `@forge/llm` |
| `src/forge-adapter.mjs` | `asUser().requestJira` on an allowlisted path set, `chat` |
| `static/app/` | Custom UI (not part of this backend) |

## Tests

`npm test` — 70 offline tests (fakes for Jira and the model; `fetch` throws if touched). They cover the replay engine,
the reader, masking, error handling, the Forge wiring and the manifest/setup script. They do **not** exercise the real
Forge runtime, the real model or a real Jira site.

## Deploy (needs you; nothing here was deployed)

1. Install the Forge CLI yourself (`npm install -g @forge/cli`; the `forge` already on this machine's PATH is Foundry's) and `forge login`.
2. Get the app id (`ari:cloud:ecosystem::app/<uuid>`): the manifest reference says the Forge CLI supplies it when an app is created or
   registered (`forge register`). That command was not run or checked here; if it insists on an existing `manifest.yml`, create an app
   with the CLI in a scratch folder and copy its id.
3. `npm install && (cd static/app && npm install && npm run build)` — the manifest serves `static/app/dist` (must contain `index.html`).
4. `npm run setup -- --app-id <the id>` (or `FORGE_APP_ID=…`), then `forge lint`, `forge deploy`, `forge install` on your Jira site
   (accept the `read:jira-work` consent). Open a project → **Skill Replay**.
5. Cost: the LLM calls are billed to the developer account, see below. **The deployed app makes none by default**: every valid
   request is refused with `billing_disabled` until you allow billed runs yourself (next section).

## Billed runs: off unless you set `SKILL_REPLAY_ALLOW_BILLED`

The resolver calls the Forge model only when the deployment environment has `SKILL_REPLAY_ALLOW_BILLED` set to exactly `true`
(`src/forge-adapter.mjs`, read from `process.env` in `src/index.js`). Any other value, or none, keeps the app at 0 €: a valid request
is refused with `billing_disabled` before Jira is read and before any model call (`test/run-replay.test.mjs`, `test/forge-wiring.test.mjs`).
The billing box in the UI only confirms the user's intent; it does not authorise the developer's spend.

- Allow, after deciding a budget: `forge variables set SKILL_REPLAY_ALLOW_BILLED true` (per Forge environment), then `forge deploy`.
- Turn off again: `forge variables unset SKILL_REPLAY_ALLOW_BILLED`, then `forge deploy`.
- Both commands come from the Forge CLI documentation on environment variables; not run here (to verify after the first deploy).

## Official documentation checked (December 9, 2026) and limits

Read on developer.atlassian.com: Forge LLMs API and its SDK reference, Forge LLMs models, pricing and limits, the `llm`
and `jira:projectPage` manifest modules, Forge resolver, invocation limits, `requestJira` and Jira scopes.

- **A documented Forge LLM API exists**: `chat()` from `@forge/llm`, enabled by an `llm` module (`model: [claude]`) in the manifest.
  Adding it makes admins review/approve the version on update; the app keeps its Runs on Atlassian eligibility.
- **Billing**: no free allowance; usage is charged to the app developer's Forge bill (Sonnet 5.5: 20 credits per million tokens, in and out, about $2 / $10).
  Each `runReplay` makes two calls.
- **Limits**: 100 requests/min and 500 000 tokens/min per installation. **A resolver stops after 25 s**; both skills run concurrently
  to fit, but a slow model can still hit the limit. Longer runs would need the async events API (a queue consumer, up to 900 s) and a way
  to hand back the result; not built.
- Models, retirement dates and the `temperature`/`top_p` rule change over time: re-check Forge LLMs models before the demo.
- **Jira reads** use `api.asUser().requestJira`: Jira permissions of the person apply, so a ticket they cannot browse is a `not_found`.
  `route` cannot build a path from a ready string; `assumeTrustedRoute` is used only after an exact path pattern matches.

### Not verified (no deploy, no Atlassian account used)

- Behaviour inside the real Forge runtime: `src/index.js` fails outside it ("Forge runtime not found"), so only `forge lint` / `forge deploy` can confirm it.
  Forge bundling of the `.mjs` modules and `runtime: nodejs24.x` are likewise unchecked.
- Whether `@forge/llm` works in `forge tunnel` and in a development environment on a free developer site; the docs read do not say.
- The first-use consent flow for `asUser` from a Custom UI resolver (docs describe the prompt for the UI Kit); here a platform exception would surface as `request_failed`.
- Which `finish_reason` strings Forge returns for a token cut-off: `length`, `max_tokens` and `max_completion_tokens` are treated as truncated (assumption).
- The `There was an error invoking the function - ` prefix and the truncation of long resolver error messages come from Atlassian developer-community reports, not the official docs.

## For the UI

- Resource path is `static/app/dist` (the Vite `outDir`); keep `manifest.template.yml` in step if it changes.
- Mismatches with `static/app/src/contract.ts`: the form accepts up to 9 fractional-second digits and offsets up to ±18 h; the backend's strict parser accepts 3 digits and rejects offsets beyond ±23:59. A 4-9 digit fraction is refused as `invalid_input`: truncate to milliseconds in the UI.
- Custom UI runs under a strict CSP; if the build uses inline styles, add `permissions.content.styles: ['unsafe-inline']` to the template (not added: it weakens the CSP).
