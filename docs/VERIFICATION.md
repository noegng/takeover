# Verification status

What has been checked, by whom and when, and what has not. Dates are 2026.

**In short.** The full walkthrough, including recommendations and pause, works on the public browser demo. On real Jira, only the earlier version has been seen: the blocked rule on a development site and the Kafka exercise on a production install. No Rovo answer, no two-account check and no team measurement exist yet.

"Reported" means the maintainer told us and the repository holds no log of it. Screenshots are in `docs/images/` or described where they come from.

## Public browser demo

| Claim | Evidence | Date |
|---|---|---|
| The demo at https://takeover-shopflow.vercel.app/ runs the ShopFlow walkthrough without sign-in: three decisions, `retry` blocked, `transaction` approved, a recommendation for a new title, a recommendation for SHOP-4 and pause | Independent agent replay in Chromium at 1440 × 900 and 390 px, confirmed by the maintainer on the same URL | 12 Dec |
| After the pause, SHOP-4 gets no recommendation while SHOP-2 still gets Payments from its shared test | **Local only.** Not confirmed in the captures of the public replay above. Asserted on the local static build by `npm run check:public` (`scripts/shop-flow.mjs`) | 12 Dec |
| The demo resets on reload and opens the Kafka exercise: B scores 39/49 against 37/49 for A and is blocked once KAFKA-21244 is protected | Same replay, and `npm run check:public` on the static build | 12 Dec |
| The demo makes no request to another origin | `npm run check:public` | 12 Dec |

The demo replaces Jira and Forge storage with in-browser doubles. It is evidence about the interface and the rule evaluator, not about Jira.

## Real Jira

| Claim | Evidence | Date |
|---|---|---|
| On a development site, the project page read six ShopFlow tickets: `retry` contradicts one shared test and is blocked, `transaction` fixes two with zero conflicts | Screen recording and [screenshot](images/jira-dev-retry-blocked.png). A further capture shows the rule history with the rejection of `retry`, the approval of `transaction` and both reasons | 12 Dec |
| Takeover 2.0.0 is deployed to Forge production | Forge CLI output, reported by the maintainer. The CLI also reported eligibility for Runs on Atlassian | 12 Dec |
| Takeover is installed on a second Jira site through the distribution link and opens on its project page without a "Dev" badge | [Screenshot](images/second-site-installed.png); installation reported by the maintainer | 12 Dec, about 20:03 |
| On that second site, the Kafka exercise runs inside Jira: 37/49 for A, 39/49 for B, B blocked by one saved test (KAFKA-21244) | [Screenshot](images/second-site-kafka-blocked.png) and two others | 12 Dec, 20:05–20:08 |

These Jira runs use the version before recommendations and pause.

## Offline and local

| Claim | Evidence | Date |
|---|---|---|
| Offline suites | `npm test` (backend) and `npm run check` in `static/app` (TypeScript, interface tests, Vite build) passed on the version deployed to the public demo. Counts change with the local build; rerun the commands for current figures | 12 Dec |
| First visit to an empty project | `npm run check:project` and Chromium at 320, 390, 768, 1000 and 1440 px with simulated Jira. Reviewing, approving and resetting sample tickets made no calls to the Forge bridge | 12 Dec |
| Recommendations and pause inside the project page | [Screenshot](images/routing-advice.png) and [mobile](images/routing-advice-mobile.png) with simulated Jira. The Rovo handler is tested against the same project service with simulated Jira and storage | 12 Dec |
| Two simulated users cannot read each other's restricted tests, and approval is blocked when a shared test is unreadable | `test/sharing.test.mjs`, with doubles for storage and Jira rights. Proves nothing about real accounts | 12 Dec |
| The registered manifest matches the template without the LLM module | `test/manifest.test.mjs` | 12 Dec |

## Local changes, not yet published

Project administrators alone approve, reject or pause rules and replace or retire tests, governed changes are listed under a pseudonym, and contributors can add a new test and measure a rule. These changes are not on the public demo or on Forge. They have been checked offline only, with simulated Jira rights and storage:

```sh
npm test                                  # includes test/governance.test.mjs and test/sharing.test.mjs
node --test test/governance.test.mjs      # roles, pseudonym, retirement, audit
npm --prefix static/app run check         # interface, including the read-only view for non-administrators
```

What these tests pin, and what they do not:

- **Retiring a test** requires a ticket the administrator can open. A test on a ticket nobody can open is refused (`Ticket not found or not accessible.`), stays stored and keeps blocking approvals. There is no way to remove it from the app.
- **Pseudonyms are shared, not anonymous.** The recent-activity list and rule history show `Member` plus six hexadecimal characters to everyone with project access. The value is the start of a SHA-256 of the project id, a random per-project key and the Atlassian account ID. The tests inject a fake key: they check stability within a project, difference across projects, that the account id and project id alone do not give the name, and that a missing key refuses the write. They do not exercise the Forge secret storage wiring in `src/index.js` nor resistance to re-identification by colleagues.
- **Recent activity** shows a test's component only to a reader who can open its ticket; ticket keys and reasons are never listed and the stored detail is neutral. Tested with simulated Jira access, including entries written before this change.

The [key creation tests](../test/pseudonym-key.test.mjs) run the production helper against simulated secret storage. They cover concurrent first writes, reuse, isolation between projects and failure to persist a key.

Still to check: a real Jira administrator and a real non-administrator on the same project, the pseudonym shown in history after reload, and that Forge secret storage creates and keeps one key per project.

## Not seen, or not checked

- **Recommendations and pause in Jira.** Not deployed to the development site or production. Forge KVS transactions and read-after-write behaviour on Forge are unverified.
- **SHOP with tickets on the second site.** SHOP is empty there. Importing the six tickets and replaying the walkthrough on the production install is still to do.
- **Empty-project screen on the installed app.** Checked locally only.
- **Two real Jira accounts** sharing tests and rule decisions, and one account refused a test on a ticket it cannot open. Simulated only.
- **Rovo.** The action `check-team-decision` and its agent are shipped and unit-tested. No live answer has been seen. See [ROVO.md](ROVO.md).
- **Teamwork Graph.** Written, off by default, never run on a site.
- **Billed model calls in Forge.** Never made. The installed app shows recorded runs and refuses billed ones.
- **Forge runtime details:** Jira dark mode, iframe height, delay and cost of resolver calls at scale.
- **Browsers and assistive tech:** screen reader, Safari, Firefox, a physical touch device. Chromium only.
- **Real teams.** No team has used it on its own project, so there is no measure of time saved or errors avoided. See [IMPACT.md](IMPACT.md).

## Earlier, narrower checks

- An independent replay of an earlier version of the Kafka flow (10 Dec) found a focus loss on mobile and a contested-ticket label that no longer matched the verdict. Later versions changed these screens.
- A rehearsal video was assembled from local-build screenshots with a synthetic voice. It is not evidence about the installed app.
