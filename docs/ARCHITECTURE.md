# Architecture

How Takeover answers "does this rule or agent version respect the decisions we already made?", and which code does what. For what has been checked on a live Jira site, see [VERIFICATION.md](VERIFICATION.md).

## The loop

1. **Read.** The project page lists up to 50 recently updated Jira tickets that have a component, plus any other accessible ticket that already has a saved test. For each, it walks the changelog and rebuilds the title as Jira knew it when the component was last chosen.
2. **Decide.** A reviewer answers "is Jira right, or should another team own this?". The answer and a reason are stored as one shared test per project and ticket (Forge KVS).
3. **Suggest.** When two corrections move tickets from the same component to the same new one and their titles share a word, a rule is proposed from a template. The reviewer can edit its keyword or phrase and its destination.
4. **Measure.** The rule's literal words are applied to the historical titles. Only matching tickets count. For each one the table says whether the rule fixes it, already agrees, changes a decision recorded in Jira, or contradicts a shared test. No model runs.
5. **Approve or reject.** The server repeats the measurement before it records a decision. A contradicted or unmeasured shared test blocks approval, and so does a shared test of the project that the caller cannot read with their own Jira access (the message does not reveal how many, which ticket or why). Rejection stays possible. Changing a Jira reference requires a reason. The rule, counts and reason are visible to everyone with project access, so reasons must not contain restricted details.

## Recommendations

Each new approval records a decision and activates a rule in the same Forge KVS transaction. An approval from an older release remains history only. A rejection leaves active rules alone. A later approval for the same normalized term supersedes the earlier one. Pausing targets the exact activation, keeps the history and never revives an earlier rule. No operation changes Jira tickets.

- **Inspect a key** to look up a ticket under the caller’s Jira permissions. A saved test takes precedence, including when title rules disagree. Otherwise Takeover checks the current title. Historical simulation still uses the title at the time of the component decision.
- **Try a title** to test a hypothetical ticket against active rules. The title is never stored. This operation has no ticket key and cannot retrieve a saved test.
- **Ask Rovo** which component should handle a ticket by key, or provide a proposed component for a verdict. The action invokes the same resolver as the page. Supplying an empty or invalid component gives a refusal. Omit it to request advice.
- **Review a conflict** when matching terms point to different teams or a rule targets a removed component. Takeover recommends no team. Before approval the report lists unprotected historical tickets where the proposed term and another active term disagree. This warning only covers the measured titles. A saved test that the proposal contradicts still blocks approval.

The measurement revision includes active rules, so an intervening change requires a new measurement. Concurrent approvals for a term are ordered by server timestamp and then activation ID. Reads of the active list use KVS queries. Visibility immediately after a write remains to be verified on Forge. Project access is required, with no separate approver role.

## Inside Jira

```
Jira project page (static/app, Vite + TypeScript, no framework)
        │  @forge/bridge invoke
        ▼
resolver (src/index.js → src/resolver.mjs)
        │
        ▼
src/project.mjs ── asUser().requestJira on an allowlist of paths ──► Jira (read only)
        │  ▲
        │  └── src/jira-reader.mjs, src/replay.mjs, src/mask.mjs
        ▼
Forge KVS (shared tests, rule decisions, active and paused rules)

Rovo action check-team-decision (src/rovo.mjs) ──► the same project.mjs verdict
```

| Module | Role |
|---|---|
| `src/project.mjs` | Reads a ticket's component history **as the signed-in user**, rebuilds the title known just before the last component attribution, stores shared tests and rule decisions in Forge KVS, checks a proposed team (pass, blocked or untested). Re-checks Jira access on every call. Never writes to Jira |
| `src/rovo.mjs` | Rovo action `check-team-decision` (GET, read-only). Returns a suggestion, a proposal verdict or a refusal from `project.mjs`. No model decides the verdict |
| `src/graph.mjs` | Optional Teamwork Graph context (parent, blockers, goals) for the inspected ticket. Off unless `TAKEOVER_GRAPH=true`. Not used in any verified run |
| `src/jira-reader.mjs`, `src/replay.mjs`, `src/mask.mjs` | Jira v3 issue and full changelog (whitelisted fields, fail-closed), strict rewind to a cutoff, masking of everything that could reveal the later decision |
| `src/routing-loop.mjs` | Pure functions, no Jira, store or model: recurring correction patterns, the rule written from a fixed template, and the deterministic simulation of its wording on historical titles |
| `src/run-replay.mjs`, `src/resolver.mjs`, `src/skills.mjs` | Earlier "Skill Replay" lab: replays two prompt versions on a masked ticket with `@forge/llm`. Refused with `billing_disabled` unless `SKILL_REPLAY_ALLOW_BILLED=true`. Not exercised in the Forge runtime |
| `src/forge-adapter.mjs`, `src/index.js` | Forge wiring: `asUser().requestJira` on an allowlist of paths, KVS, resolver and Rovo handlers |
| `manifest.template.yml`, `scripts/setup-manifest.mjs` | Manifest with a placeholder app id. `npm run setup -- --app-id <ari>` renders `manifest.yml` (git-ignored), refuses without a well-formed id and drops the LLM module from the Takeover manifest |
| `static/app/` | Custom UI. See [static/app/README.md](../static/app/README.md) |

Scopes requested: `read:jira-work` and `storage:app`. Graph scopes only with `TAKEOVER_GRAPH=true`.

## Kafka exercise (no Jira connection)

```
recorded Kafka cases (static/app/src/routing-run.json: 49 tickets as Jira knew them 1 ms before the routing decision)
        │
        ▼
decision engine (static/app/src/decision.ts, pure functions)
  corrections = protected references, take precedence over Jira
  evaluate(candidate) → score before and after, gained, lost, conflicts with saved tests
  decide(approve) refused if incomplete, identical, or in conflict with a saved test
        │
        ▼
workspace UI (static/app/src/workspace.ts, takeover.ts) → browser local storage
```

The three prompt versions (A active, B with one added line, C a rewrite) are answered from recorded data. The exercise calls no model. Where the data comes from: [PROVENANCE.md](PROVENANCE.md).

## Standalone browser demo

`npm run build:public` builds the same interface in `demo` mode into `dist/public/`. It keeps six fictional ShopFlow tickets in memory per tab and replaces the Jira bridge and storage with in-browser doubles that run the same rule evaluator. Nothing is requested from another origin. It is a static site; no server code runs.

## Invariants the tests pin

- Jira is read as the signed-in user, on an allowlist of paths, and never written. Tests make `fetch` throw if touched.
- Anything that could reveal the later decision (priority, author, keys, anything after the cutoff) is masked before a model sees a ticket.
- A response that does not name exactly one team is its own group, never "unchanged".
- Billed model calls are refused unless explicitly enabled.
- A ticket without a saved test is "untested", never "pass".
