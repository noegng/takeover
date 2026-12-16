# Verification status

What has been checked, by whom and when, and what has not. Dates are 2026.

## Local prompt replay

On 14 December we checked predictions from a local Qwen2.5-7B-Instruct Q4_K_M model against the [five shared tests exported from Jira](https://takeover-shopflow.vercel.app/jira.html#export) in V8. The tickets were fictional. The model received each title and a routing instruction. It never saw the ticket key or expected component.

The base instruction was “You route Jira bug tickets of an online shop to the component that owns the fix. Allowed components: Checkout, Notifications, Payments. Answer with exactly one component name and nothing else.” Each candidate inserted one instruction before the final sentence.

| Prompt | Inserted instruction | SHOP-6 prediction | Matches | Local CLI |
|---|---|---|---:|---|
| A | None | Notifications | 5/5 | Baseline |
| B | Retry logic lives in the payment service, so tickets about a retry go to Payments. | Checkout | 4/5 | BLOCKED (exit 1) |
| C | Retry logic lives in the payment service, so tickets about a payment or transaction retry go to Payments; a retry of an email or message stays with Notifications. | Checkout | 4/5 | BLOCKED (exit 1) |

For both comparisons, [the shared-test check](ROUTING-CHECK.md) reported SHOP-6 as the only changed prediction and the only failed test. Its title contains no mention of a retry. The run shows the side effect, without explaining why the model switched components.

The author knew the expected answers before freezing all three prompts. We ran each once at temperature 0 with seed 42. A already matched all five tests. This run cannot demonstrate a higher score hiding a regression or estimate how often regressions occur. The Kafka replay tests the higher-score scenario separately. The model and CLI ran locally, outside Forge and GitHub Actions. No production deployment was attempted or stopped.

### Reproduce it

- **Offline, no model:** `node scripts/replay-qwen.mjs` re-runs the shared-test check on the recorded predictions and expects both B and C to be BLOCKED on SHOP-6.
- **Recorded raw answers:** [`raw-answers.json`](../static/app/fixtures/qwen-v11/raw-answers.json) holds the 15 model outputs (prompt, ticket key, answer), with no titles, logs or Jira export. `test/rerun-qwen.test.mjs` checks that they match the replayed predictions.
- **New inference, optional:** start llama.cpp yourself with the model already on disk, for example `llama-server -m qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf --host 127.0.0.1 --port 18521 -c 2048 -ngl 99`. Then run `node scripts/rerun-qwen.mjs --server http://127.0.0.1:18521`. The script sends the same 15 requests, prints the build and model file name the server reports, and compares the answers word for word. It exits with 0 when all answers are identical, 1 when any answer differs and 2 for a usage or server error. It accepts loopback addresses only and downloads nothing.

Historical parameters recorded in the frozen protocol of 14 December: Qwen2.5-7B-Instruct Q4_K_M (split GGUF, first file named above), llama.cpp `llama-server` 1.0.0 build 12359, `-c 2048 -ngl 99`, temperature 0, seed 42, `max_tokens` 8, one pass. The protocol does not record the llama.cpp commit, the model file checksum, the hardware or the operating system.

On 16 December, a rerun on the author's machine reported build `b12359-b1b770d90` and the same model file name. It returned all 15 answers unchanged (exit 0). That commit describes the current environment, so we cannot prove it was used on 14 December. On different hardware, with a different build or quantisation, answers may differ, and a difference would not invalidate the recorded run.

## V9 review, two accounts at once, 14 December

Claude in Chrome on the Jira Cloud development site, 20:55–21:09 UTC, with the administrator and the separate member account in two browsers. Deployment records give `9822a23` as Forge 2.14.0; later commits were not tested in Jira. KANC is a company-managed project created for this test, with KANC-1 to KANC-3 filed under Payments. SHOP was not touched. The screen recording is not published.

| Scenario | Observed | Boundary |
|---|---|---|
| C · stale form on KANC-3 | Both accounts opened **Correct** from the same state. The administrator saved Ledger; 67 s later the member saved Payments from the older form and got "This ticket or its test changed. Reload it before saving." After reload, one test: KANC-3 → Ledger, the administrator's. | Sequential requests, not concurrent ones |
| D · save against approval on KANC-1 | The administrator measured `ledger sync` → Ledger (KANC-1 and KANC-2 would change, 0 tests contradicted). The member saved a test keeping KANC-1 on Payments while the administrator clicked Approve. The member's screen shows Saving… from about 21:07:00.4 to 21:07:05 on a `time.is` UTC clock; the administrator's Approve click was sent between 21:06:59.718 and 21:07:00.316 on the machine clock, with the button disabled afterwards. The member's test was saved. The approval was refused: "Tickets or shared tests changed since this measure. Measure the rule again before deciding." Measuring again: "Approval is blocked. The rule contradicts 1 shared test" (KANC-1). | Overlap seen on screen only, across two clocks whose offset was not measured. No network or server trace. The refusal comes from the app's stale-measure check; whether a storage conflict or retry happened underneath is unknown, as is why the save took about 5 s |
| Final state | After the administrator's reload: two tests, two activity entries, no active rule. The three Jira tickets kept their components and `updated` dates. | |

## V8 review, 14 December

Claude in Chrome on the Jira Cloud development site, project SHOP, 10:25–10:35 UTC, with an administrator and a separate member account. Deployment records give `9822a23` as Forge 2.14.0; the app shows no build number. Production was not opened. [Export screenshots](https://takeover-shopflow.vercel.app/jira.html#export).

| Check | Observed | Boundary |
|---|---|---|
| Export for CI, administrator | **Team tests → Export tests for CI** is available on load. The downloaded `takeover-tests.json` (409 bytes) holds schema `takeover-tests/v1`, project SHOP and five tests: keys and expected components only, no title, reason, pseudonym, account id or timestamp. The **No file? Copy the JSON** text equals the file. Exporting adds no activity, and closing returns focus to the button. | Window about 1470 px wide |
| Member view | `ADMINISTER_PROJECTS` false. Same five tests, no export button. The member measures `transaction` but sees no Approve or Reject, and cannot replace the SHOP-1 test. Nothing was written. | |
| CLI on the real export | Run locally with `scripts/check-routing.mjs` from `9822a23`. `retry` is blocked by SHOP-1, exit 1. `transaction` raises matches from 3 to 5 of 5, exit 0. A missing row, the same file twice and an extra field each exit 2. | Predictions from a local deterministic keyword router that reads the Jira titles and never the expected components. Not an AI agent, not GitHub Actions. A renamed copy of the active file is accepted as candidate. |
| Writes through the project fence | Approval of `transaction` → Payments at 10:28 UTC, pause at 10:29 UTC, both read back after a full reload. SHOP-4 got Payments from the approved rule, then no recommendation. | Two successive writes by one account. Neither the fence counter nor the refusal of a concurrent write was observed. |
| Jira unchanged | The six tickets keep their components and `updated` dates. Final state: 5 tests, 7 decisions, 11 activity entries, no active rule. | |

Not tested in V8: concurrent writes, because no isolated project with tickets was available; 390 px and a physical phone; production. Findings on `9822a23`: in Jira, clicking the `retry` suggestion preselects Notifications instead of Payments; after two local corrections the Kafka home reports 10 of 49 disagreements where A and the reference disagree on 12. Subsequent local tests cover the suggested component, separate ticket lists for each term and the distinction between 12 original disagreements and 10 remaining reviews. These fixes have not been retested inside Jira.

## V7 · Two accounts exchanged changes, 13 December

All five [development site checks](SHARING.md) passed on `4eb3699`. The administrator read the member’s new SHOP-5 test. The member saw the effect of approval and pause on SHOP-4 and had no Pause button while the rule was active. Three changes were saved in Forge. Jira components and ticket update timestamps remained unchanged.

## V5 and V6 · two accounts, 13 December

[Read-only comparison on the Jira development site](SHARING.md) for `4eb3699`. Both accounts saw the same four existing tests and the same blocked measurement. Administrative controls differed by role. The six ticket update timestamps and activity count stayed unchanged. The review did not attempt a prohibited write.

## V4 review, 13 December

Claude in Chrome replayed the administrator workflow on six real demo tickets in Jira Cloud. The checkout was `b302f21`. The app did not expose a build number, so the exact installed revision is inferred from deployment records and behavior.

| Environment | Observed | Boundary |
|---|---|---|
| Development, one account | Four existing tests retained. [Blocked retry](../static/app/public/jira/v4-02.png), measured and approved transaction, saw Payments for “Transaction failed”, then paused. All six Jira update timestamps were unchanged. | Takeover wrote the approval and pause to Forge. No active rule remained. |
| Development, after pause | [B1](../static/app/public/jira/v4-08.png) showed the pause immediately. B2 explained how to reactivate. After reload, five decisions and six activity entries remained. | The [history](../static/app/public/jira/v4-09.png) did not label each past approval individually. |
| Production | Empty SHOP, zero components. Setup and [sample review](../static/app/public/jira/v4-11.png) opened. B3 ran the measure and moved focus before approval. | Sample only. The Kafka comparison used recorded outputs. |
| Public browser demo | Guided review, B3, pause and embedded 390 px gallery check. | Browser simulation. The gallery at review time still showed older images. |

The V4 workflow used one account in successive roles. The later V5 and V6 comparison used two accounts. No team productivity was measured.

"Reported" means the maintainer told us and the repository holds no log of it. Screenshots are in `docs/images/` or described where they come from.

## Release 1afccfa, 13 Dec

Forge reported successful deployments to development (2.9.0) and production (2.6.0). Both installations were up to date. At that point the in-product Jira review covered `e10ed9c`.

All 247 backend and 321 interface tests passed, along with TypeScript, both builds and both local Chromium checks. On Vercel, 31 HTML, CSS, JS, JPG and PNG files matched the build byte for byte. At 1440 and 390 px, Chromium replayed ShopFlow and decoded all 17 gallery images without horizontal overflow. After pause, activity updated immediately and the empty rules panel explained past approvals. Each guided **Next** measured the requested rule without adding a decision.

## Public browser demo

| Claim | Evidence | Date |
|---|---|---|
| Public deployment of `a608f34` | All 17 HTML, CSS, JS, JPG and PNG files checked against the local build matched byte for byte | 13 Dec |
| Public deployment of `7d75a28` | 11 served files compared with the local `dist/public/`, all identical | 13 Dec |
| The five steps run without sign-in: three decisions, `retry` blocked, `transaction` measured and approved, a recommendation for a new title | Chromium replay of the public URL at 1440 and 390 px. Measuring the safer option from the blocked verdict approves nothing: Chromium on the local build | 13 Dec |
| The [gallery](https://takeover-shopflow.vercel.app/jira.html) and [replay results](https://takeover-shopflow.vercel.app/impact.html) open in separate tabs without losing the decisions | Same replay: three images and three figures load, the decision is still in the history of the first tab | 13 Dec |
| After the pause, SHOP-4 loses its recommendation while SHOP-2 keeps Payments from its shared test | Replay of the public URL after the deployment of `4a8f918`, and `npm run check:public` on the static build | 12 Dec |
| The Kafka home and its first card open from the demo; B scores 39/49 against 37/49 for A and is blocked once KAFKA-21244 is protected | Same `4a8f918` replay for the home and first card; the blocking step by `npm run check:public` | 12 Dec |
| The demo makes no request to another origin | `npm run check:public` | 13 Dec |

The demo replaces Jira and Forge storage with in-browser doubles and plays a single user who can approve and pause. It is evidence about the interface and the rule evaluator, not about Jira, sharing or roles.

The earlier gallery held two real Jira captures from earlier versions (12 Dec) and one **simulation** of the current version's rule history, produced by the app's server code against simulated Jira and storage. Each image says which it is.

## Real Jira

| Claim | Evidence | Date |
|---|---|---|
| On a development site, the project page read six ShopFlow tickets: `retry` contradicts one shared test and is blocked, `transaction` fixes two with zero conflicts | Screen recording and [screenshot](images/jira-dev-retry-blocked.png). A further capture shows the rule history with the rejection of `retry`, the approval of `transaction` and both reasons | 12 Dec |
| Takeover 2.0.0 is deployed to Forge production | Forge CLI output, reported by the maintainer. The CLI also reported eligibility for Runs on Atlassian | 12 Dec |
| Takeover is installed on a second Jira site through the distribution link and opens on its project page without a "Dev" badge | [Screenshot](images/second-site-installed.png); installation reported by the maintainer | 12 Dec, about 20:03 |
| On that second site, the Kafka exercise runs inside Jira: 37/49 for A, 39/49 for B, B blocked by one saved test (KAFKA-21244) | [Screenshot](images/second-site-kafka-blocked.png) and two others | 12 Dec, 20:05–20:08 |
| Forge deployment of `a608f34` | Development 2.7.0 and production 2.4.0 deployed successfully. Both installations up to date in `forge install list` | 13 Dec |
| Forge deployment of `7d75a28` with development 2.6.0, production 2.3.0, both installs up to date | `forge deploy` and `forge install list`. No observation inside Jira yet | 13 Dec |

The Jira runs above, before 13 Dec, use versions before recommendations, pause and roles.

### Commit `e10ed9c` in Jira, 13 Dec, one account

One account, using Claude in Chrome. Full screenshots: `design/validation/jira/v3/` in the hackathon folder; selected ones below and in the [gallery](https://takeover-shopflow.vercel.app/jira.html).

**As a member.** At first the account lacked *Administer Projects* on SHOP (Jira `mypermissions`): the project's permission scheme grants it only to the project role Administrators, which was empty on both sites. Takeover therefore treated the account as a member.

| Claim | Evidence |
|---|---|
| Development site (Forge 2.8.0): the page reads 6 SHOP tickets and 3 shared tests saved on 12 Dec | Screenshot; counters 3 to review, 2 corrected, 1 confirmed |
| `retry` → Payments: fixes SHOP-2 and SHOP-3, contradicts the SHOP-1 test, "Approval is blocked", safer option `transaction` | [Screenshot](images/jira-v3-05-blocked-rule.jpg) |
| Measuring the safer option from the verdict: fixes 2, agrees with SHOP-4, contradicts 0, approves nothing | [Screenshot](images/jira-v3-06-safer-alternative.jpg) |
| A member sees no Approve or Reject button, cannot replace the SHOP-2 test, and the history lists the 12 Dec rejection and approval with reasons | [Screenshot](images/jira-v3-09-governance.jpg) |
| A member saves a first test on SHOP-6; after a reload it is read back as `Member aadeee`; recent activity shows neither ticket key nor reason | Screenshots; Jira `updated` dates of the six tickets unchanged |
| Production site (Forge 2.5.0): empty SHOP shows the first-visit screen; sample mode replays the ShopFlow scenario including approval, recommendation and pause; Kafka shows B 39/49 against A 37/49, blocked by KAFKA-21244 | Screenshots, including [sample mode](images/jira-v3-08-recommendation.jpg) and [Kafka](images/jira-v3-12-kafka-regression.jpg). Sample mode is fictitious data in the tab's memory |

**As a project administrator.** The same account was then added to the SHOP role Administrators on both sites, without any code change. `ADMINISTER_PROJECTS` became true and Takeover showed the administrator controls after a reload. On the development site, all 16 steps passed:

| # | Step | Observed |
|---|---|---|
| 1–2 | SHOP-1 protected by Notifications, SHOP-2 and SHOP-3 by Payments | "from a shared test"; "Retire this test" visible |
| 3–5 | `retry` → Payments measured and blocked even for an administrator, then rejected with a reason | Approve disabled, Reject active; "Rejected … No rule was activated or paused." [Screenshot](images/jira-admin-02-real-blocked-rule.jpg) |
| 6–7 | `transaction` → Payments measured | Fixes SHOP-2 and SHOP-3, SHOP-4 already agrees, 0 contradictions. [Screenshot](images/jira-admin-03-real-safer-alternative.jpg) |
| 8–10 | Approved with a reason; listed under Active rules; still there after a full reload | "Active now … Nothing was written to Jira." |
| 11–12 | "Transaction failed" and SHOP-4 | "Payments · from an approved rule". [Screenshot](images/jira-admin-06-real-recommendation.jpg) |
| 13–15 | Rule paused; after a reload SHOP-4 gets no recommendation; SHOP-2 keeps Payments from its test | "It recommends nothing now." |
| 16 | History and recent activity | 4 decisions with measures and reasons ([screenshot](images/jira-admin-08-real-history.jpg)); 4 activity entries, Paused, Approved, Rejected, Saved, without ticket keys or reasons ([screenshot](images/jira-admin-09-real-audit.jpg)) |

After the session the six tickets kept their components and their last-update dates of 12 Dec. No console errors. On the production site the right was confirmed through Jira's API only, because SHOP is empty there.


## Offline and local

Run on the `7d75a28` build: 244 backend and 311 interface tests pass, with TypeScript, both builds, `check:public`, `check:project`, `verify-sharing`, `verify-rovo` and `measure-impact`. After the B1–B3 fixes, 247 backend and 319 interface tests, TypeScript, both builds and two Chromium runs pass. Counts change with the build; rerun the commands for current figures.

| Claim | Evidence |
|---|---|
| Offline suites | `npm test` (backend) and `npm run check` in `static/app` (TypeScript, interface tests, Vite build) |
| First visit to an empty project | `npm run check:project` and Chromium at 320, 390, 768, 1000 and 1440 px with simulated Jira. Reviewing, approving and resetting sample tickets made no calls to the Forge bridge |
| Recommendations and pause inside the project page | [Screenshot](images/routing-advice.png) and [mobile](images/routing-advice-mobile.png) with simulated Jira |
| A member and an administrator share tests and rule decisions over nine steps; the member cannot pause a rule | `node scripts/verify-sharing.mjs` runs the real `project` resolver with simulated Jira and storage. [Steps and on-site checklist](SHARING.md) |
| The safer option is offered only when it keeps the corrections behind the blocked rule and contradicts no shared test, and is never approved by measuring it | Interface tests and Chromium on the local build |
| Two simulated users cannot read each other's restricted tests, and approval is blocked when a shared test is unreadable | `test/sharing.test.mjs`, with doubles for storage and Jira rights. Proves nothing about real accounts |
| Roles, pseudonym, test retirement and recent activity | `node --test test/governance.test.mjs` and the [key creation tests](../test/pseudonym-key.test.mjs). Details below |
| The Rovo handler gives the page's verdicts | `node scripts/verify-rovo.mjs` and the Rovo tests, against the same project service with simulated Jira and storage |
| The registered manifest matches the template without the LLM module | `test/manifest.test.mjs` |
| The impact figures | `node scripts/measure-impact.mjs` and `test/impact.test.mjs` |
| The ShopFlow CI gate: the reference router produces three prediction files for three fictional tests, `retry` exits 1 on SHOP-1 and `transaction` exits 0 | `bash examples/routing/ci-check.sh` and `node --test test/routing-demo.test.mjs test/check-routing.test.mjs`, run locally. The [workflow](../.github/workflows/routing-check.yml) runs the same commands. [GitHub Actions passed on `75a9ab6`](https://github.com/noegng/takeover/actions/runs/49311387418) |
| B1–B3, after `e10ed9c`: a pause appears in recent activity without a reload; the history explains an approval whose rule is no longer active; **Next: measure …** runs the measure without approving | Tests against doubles and Chromium on the local build. See the V4 review above for subsequent checks |

### Governance: what the tests pin, and what they do not

Project administrators alone approve, reject or pause rules and replace or retire tests; contributors can add a first test and measure a rule; governed changes are listed under a pseudonym. The full permission matrix was tested with simulated Jira rights and storage.

- **Retiring a test** requires a ticket the administrator can open. A test on a ticket nobody can open is refused (`Ticket not found or not accessible.`), stays stored and keeps blocking approvals. There is no way to remove it from the app.
- **Pseudonyms are shared, not anonymous.** The recent-activity list and rule history show `Member` plus six hexadecimal characters to everyone with project access. The value is the start of a SHA-256 of the project id, a random per-project key and the Atlassian account ID. The tests inject a fake key: they check stability within a project, difference across projects, that the account id and project id alone do not give the name, and that a missing key refuses the write. They do not exercise resistance to re-identification by colleagues.
- **Key creation** runs the production helper against simulated secret storage: concurrent first writes, reuse, isolation between projects and failure to persist a key.
- **Recent activity** shows a test's component only to a reader who can open its ticket; ticket keys and reasons are never listed. Tested with simulated Jira access, including entries written before this change.

## Not seen, or not checked

- **Concurrent writes in Forge.** V7 and V8 used successive sessions. V9 saw an apparent on-screen overlap in KANC, but no network or server record shows overlapping requests, a storage conflict or a retry.
- **Restricted actions.** The member did not attempt a prohibited write directly. Access to a restricted ticket remains unverified on site.
- **SHOP with tickets on the production site.** SHOP is empty there.
- **Rovo.** The action `check-team-decision` and its agent are shipped and tested offline. Rovo is not available on our sites, so no live answer has been seen. See [ROVO.md](ROVO.md).
- **Teamwork Graph.** Written, off by default, never run on a site.
- **Billed model calls in Forge.** Never made. The installed app shows recorded runs and refuses billed ones.
- **Forge runtime details:** Jira dark mode, iframe height, delay and cost of resolver calls at scale.
- **Browsers and assistive tech:** screen reader, Safari, Firefox, a physical touch device. Chromium only.
- **Real teams.** No team has used it on its own project, so there is no measure of time saved or errors avoided. See [IMPACT.md](IMPACT.md).

## Earlier, narrower checks

- An independent replay of an earlier version of the Kafka flow (10 Dec) found a focus loss on mobile and a contested-ticket label that no longer matched the verdict. Later versions changed these screens.
- A rehearsal video was assembled from local-build screenshots with a synthetic voice. It is not evidence about the installed app.
