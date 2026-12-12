# Takeover

Click Takeover for a short introduction and a worked example. Start in Review to resolve disagreements between the active agent and historical Jira decisions. In Tickets, search by title, key or team. Open Proposal to compare instructions A, B and C on the 49 recorded cases. Drafts and completed comparisons survive a reload. History shows decisions and their reasons. Agent contains the active instructions, saved corrections and workspace settings. Protect a ticket with a team and a reason, then review the changes. Approval sets the baseline for this browser. Decisions and corrections are saved in local storage when available. Reset workspace clears this local history.

Everything above works offline from the recorded versions. For live proposals, start a local model, then run `npm run dev` here in a second terminal. The weights are not in this repository: download the public Qwen2.5-7B-Instruct GGUF, Q4_K_M quantisation (several GB), and install `llama-server` (llama.cpp) yourself. The recorded runs used exactly this model, temperature 0, seed 42.

```sh
llama-server -m <path>/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf --host 127.0.0.1 --port 18520 -c 4096
```

Protect at least one ticket and select Generate from corrections. Review the draft, replay all tickets and inspect any conflicts. After activation, try a fresh Kafka bug at the bottom of the page. Local model routes are available in development only. The production workspace uses the recorded versions and keeps approvals in the browser. The Replay lab link opens the original comparison tool.

## Skill Replay lab

Forge Custom UI (Vite + TypeScript, vanilla DOM). A regression test for a routing agent: Skill A (today's agent) and Skill B (with one added line) are replayed on 49 past Apache Kafka tickets, each as Jira knew it 1 ms before a person chose its component. The page shows the recorded run, every decision the line moves, and lets you edit Skill B and run it again.

Each ticket goes through the unchanged resolver contract: `invoke('runReplay', { issueKey, cutoff, skills: [string, string] })` → `{ input, decisions: [string, string] }`, one call per ticket, stopping at the first failure. Any other response is a failure, never a result.

```
npm ci                # dependencies stay in this folder
npm run check         # typecheck, unit tests (node --test), production build; needs nothing outside the repository
npm run build         # output: dist/ (relative asset URLs, as Forge requires)
npm run dev           # local demo: recorded run + free new runs on the local 7 B model (no Jira backend)
npm run record:routing-run   # maintainer only: rebuilds src/routing-run.json from the private spikes/ folder (no model call)
```

## Recorded data and provenance tests

The `record:*` scripts and `scripts/provenance-fixtures.mjs` read the private research folder `spikes/` (next to the checkout, or `SPIKES_DIR`) and write only into `src/` or `fixtures/provenance/`. Without that folder they stop with an explanation; the recorded JSON is already committed.

`comparison.test.ts`, `decision.test.ts`, `experiments.test.ts` and `routing-run.test.ts` check the recorded JSON against `fixtures/provenance/`: trimmed copies of the 15 source files, same shape, only the compared fields, no author or comment, ticket titles given to the model kept as SHA-256 only. `fixtures/provenance/sources.json` lists the SHA-256 of each source and fixture. With `spikes/` present, `node scripts/provenance-fixtures.mjs --check` confirms the fixtures still match it; without `--check` it rewrites them.

## Local demo (budget 0 €)
1. Start the local model as above (`llama-server … --host 127.0.0.1 --port 18520 -c 4096`).
2. Here: `npm run dev`, open the URL Vite prints.
3. The first screen and the board show `src/routing-run.json`, produced by `scripts/record-routing-run.mjs` from `spikes/routing/data` (the 49 clean cases of streams, clients and group-coordinator, the recorded 7 B answers, today's state of each ticket). `src/routing-run.test.ts` checks it against the trimmed copies in `fixtures/provenance/routing/`. The page never re-runs it.
4. Edit Skill B in the form, **Run on the local model (free)**: the dev route `/__local-replay` (vite.config.ts, absent from `vite build`) sends the recorded masked input of each ticket to 127.0.0.1:18520 only, temperature 0, seed 42, 16 tokens. 98 calls took 24 s on this machine on 9 Dec 2026. The result carries a "New run" plate and says, per skill, whether its text was edited and how many answers repeat the recording.
5. **Run on Jira (billed)** needs the billing box ticked; outside Jira it stops before any call. A full run is 98 billed model calls. Inside Jira the resolver refuses them anyway (`billing_disabled`, shown as "Billed runs are turned off on this installation…") unless the developer set `SKILL_REPLAY_ALLOW_BILLED=true` (repo/README.md).

Manifest resource path (not edited here): `static/app/dist`.

## Behaviour
- Verdict, score line and groups are computed by `src/routing.ts` (tested): the incident first, then regressions (Skill A agreed with Jira, Skill B does not), other fixes, other moves, then the unchanged tickets folded.
- "Contest Jira's choice" sets a ticket aside from the score and the verdict; "Keep Skill B" marks a choice. Both live in the page only: nothing is written to Jira or to the agent.
- Set-aside references are listed next to the verdict and above the run buttons (they also leave a new run's score), each list with **Count all again**. A contested incident is not judged: the verdict says "Incident reference contested" instead of claiming a fix.
- An answer that is not exactly one team is its own group ("not read as one team"), never an unchanged decision. A response is accepted only with the four masked fields (`asOf`, `summary`, `issueType`, `status`), two non-empty decisions, and `asOf` equal to the requested instant.
- Sentences stating facts about the run (hook, incident note, limits, "About these results", "At capture" plates) are built by `src/copy.ts` from `src/routing-run.json`. The hook's priority change comes from the changelog (`priority.next`, recorded by `scripts/record-routing-run.mjs`).
- Selecting a ticket keeps keyboard focus on its row; the next Tab continues down the board.
- Editing a skill, restoring the recorded skills or pressing Stop discards the new run and any call in flight; a late answer is never shown.
- Validation errors appear in a summary (focused) and beside each skill; results and failures move focus to their heading and are announced in a live region.

## Earlier priority example
`src/recorded-run.json` and `src/samples.json` (three priority decisions, 0.5 B model) stay with their tests and scripts (`record:local-run`, `record:samples`) as the record of the first spike. The v5 page does not show them.

## Design
v6 (11 Dec 2026), "L'aiguillage" recomposed: computed title, figures and the signal panel on the first screen, the three recorded projects as a table (`src/experiments.ts`, checked against the trimmed copies of `spikes/routing-projects/runs` in `fixtures/provenance/` by `src/experiments.test.ts`). The switchyard image is no longer shown. Previously v5 (9 Dec 2026): see [DESIGN.md](DESIGN.md) and `design/ART-DIRECTION.md`. Fonts are self-hosted in `src/fonts` (Archivo Narrow and IBM Plex Mono, OFL; licences in `public/licenses`).
The switchyard illustration (`src/img/switchyard.jpg`, recompressed to 144 KB) and the reference for the logo mark were generated with Google Gemini by Noé (`design/assets-gemini/`). The mark is redrawn as inline SVG. Terms of use of Gemini images for a public submission: to verify. Since v6 the illustration file stays in `src/img` but no page or build references it.
