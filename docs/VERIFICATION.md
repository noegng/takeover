# Verification status

What has been checked, by whom and when, and what has not. Dates are 2026.

**In short.** The public demo and Forge deployments were checked separately on 13 Dec. We have yet to observe the new walkthrough inside Jira. On real Jira, only earlier versions have been seen: the blocked rule on a development site and the Kafka exercise on a production install. Roles were rehearsed offline with simulated Jira, never with two real accounts. Rovo is not available on our sites, so no Rovo answer exists. No team measurement exists.

"Reported" means the maintainer told us and the repository holds no log of it. Screenshots are in `docs/images/` or described where they come from.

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

The gallery holds two real Jira captures from earlier versions (12 Dec) and one **simulation** of the current version's rule history, produced by the app's server code against simulated Jira and storage. Each image says which it is.

## Real Jira

| Claim | Evidence | Date |
|---|---|---|
| On a development site, the project page read six ShopFlow tickets: `retry` contradicts one shared test and is blocked, `transaction` fixes two with zero conflicts | Screen recording and [screenshot](images/jira-dev-retry-blocked.png). A further capture shows the rule history with the rejection of `retry`, the approval of `transaction` and both reasons | 12 Dec |
| Takeover 2.0.0 is deployed to Forge production | Forge CLI output, reported by the maintainer. The CLI also reported eligibility for Runs on Atlassian | 12 Dec |
| Takeover is installed on a second Jira site through the distribution link and opens on its project page without a "Dev" badge | [Screenshot](images/second-site-installed.png); installation reported by the maintainer | 12 Dec, about 20:03 |
| On that second site, the Kafka exercise runs inside Jira: 37/49 for A, 39/49 for B, B blocked by one saved test (KAFKA-21244) | [Screenshot](images/second-site-kafka-blocked.png) and two others | 12 Dec, 20:05–20:08 |
| Forge deployment of `a608f34` | Development 2.7.0 and production 2.4.0 deployed successfully. Both installations up to date in `forge install list` | 13 Dec |
| Forge deployment of `7d75a28` with development 2.6.0, production 2.3.0, both installs up to date | `forge deploy` and `forge install list`. No observation inside Jira yet | 13 Dec |

The Jira runs above use versions before recommendations, pause and roles.

## Offline and local

Run on the `7d75a28` build: 244 backend and 311 interface tests pass, with TypeScript, both builds, `check:public`, `check:project`, `verify-sharing`, `verify-rovo` and `measure-impact`. Counts change with the build; rerun the commands for current figures.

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

### Governance: what the tests pin, and what they do not

Project administrators alone approve, reject or pause rules and replace or retire tests; contributors can add a first test and measure a rule; governed changes are listed under a pseudonym. Checked offline only, with simulated Jira rights and storage.

- **Retiring a test** requires a ticket the administrator can open. A test on a ticket nobody can open is refused (`Ticket not found or not accessible.`), stays stored and keeps blocking approvals. There is no way to remove it from the app.
- **Pseudonyms are shared, not anonymous.** The recent-activity list and rule history show `Member` plus six hexadecimal characters to everyone with project access. The value is the start of a SHA-256 of the project id, a random per-project key and the Atlassian account ID. The tests inject a fake key: they check stability within a project, difference across projects, that the account id and project id alone do not give the name, and that a missing key refuses the write. They do not exercise resistance to re-identification by colleagues.
- **Key creation** runs the production helper against simulated secret storage: concurrent first writes, reuse, isolation between projects and failure to persist a key.
- **Recent activity** shows a test's component only to a reader who can open its ticket; ticket keys and reasons are never listed. Tested with simulated Jira access, including entries written before this change.

## Not seen, or not checked

- **The current version inside Jira.** Recommendations, pause and roles have not been observed on the development site or the production install. Forge KVS transactions, read-after-write behaviour and the secret storage that keeps one pseudonym key per project are unverified on Forge.
- **Two real Jira accounts**: an administrator and a member on the same project, sharing tests and rule decisions, the pseudonym after reload, and one account refused a test on a ticket it cannot open. Simulated only.
- **SHOP with tickets on the second site.** SHOP is empty there.
- **Empty-project screen on the installed app.** Checked locally only.
- **Rovo.** The action `check-team-decision` and its agent are shipped and tested offline. Rovo is not available on our sites, so no live answer has been seen. See [ROVO.md](ROVO.md).
- **Teamwork Graph.** Written, off by default, never run on a site.
- **Billed model calls in Forge.** Never made. The installed app shows recorded runs and refuses billed ones.
- **Forge runtime details:** Jira dark mode, iframe height, delay and cost of resolver calls at scale.
- **Browsers and assistive tech:** screen reader, Safari, Firefox, a physical touch device. Chromium only.
- **Real teams.** No team has used it on its own project, so there is no measure of time saved or errors avoided. See [IMPACT.md](IMPACT.md).

## Earlier, narrower checks

- An independent replay of an earlier version of the Kafka flow (10 Dec) found a focus loss on mobile and a contested-ticket label that no longer matched the verdict. Later versions changed these screens.
- A rehearsal video was assembled from local-build screenshots with a synthetic voice. It is not evidence about the installed app.
