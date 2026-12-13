# Takeover

[**Try Takeover without signing in**](https://takeover-shopflow.vercel.app/) · [Screenshots from Jira](https://takeover-shopflow.vercel.app/jira.html) · [Replay results](https://takeover-shopflow.vercel.app/impact.html) · [Verification](docs/VERIFICATION.md) · [Run locally](#run-it-locally)

**Which decision of your team will this improvement break?** Takeover answers that question in Jira before a new routing rule or a new version of a triage agent is approved. Reviewers save the routing decisions that matter as shared tests. A change that contradicts one of them is blocked, even when it fixes more tickets or raises the overall score.

- **ShopFlow** (start here). A rule that sends every ticket mentioning `retry` to Payments fixes two payment tickets, but also moves SHOP-1, a duplicate receipt email, away from Notifications. Protect SHOP-1 once and the rule cannot be approved. Takeover then offers a safer word to measure; approve it and Takeover recommends a team for the next ticket, while saved tests still take precedence.
- **Kafka** (complement). On 49 real Apache Kafka routing decisions, a recorded prompt version B scores 39/49 against 37/49 for version A, yet it breaks KAFKA-21244. Protect that ticket and B is blocked despite its higher score.

![Browser demo: the retry rule fixes SHOP-2 and SHOP-3, contradicts the shared test on SHOP-1 and "Approval is blocked"](docs/images/browser-demo-retry-blocked.png)

**Status, 13 Dec 2026.** Commit `7d75a28` is live on the public demo and deployed to Forge (development 2.6.0, production 2.3.0; both installs up to date according to `forge install list`). On the public URL, the ShopFlow walkthrough, the [screenshot gallery](https://takeover-shopflow.vercel.app/jira.html) and the [replay results](https://takeover-shopflow.vercel.app/impact.html) were checked in Chromium at desktop and mobile widths. Inside Jira, only earlier versions have been seen: no screenshot of this version in Jira exists yet. Roles are verified offline only, and the Rovo action has never answered live. [Details](docs/VERIFICATION.md).

## Try it in five steps

Open the [demo](https://takeover-shopflow.vercel.app/). No account is needed. It uses six fictional ShopFlow tickets kept in your browser tab, with no connection to Jira or Rovo. Reload to start over. **See it in Jira** and **See replay results** open in new tabs, so your decisions stay in place.

1. **Confirm SHOP-1** (receipt email sent twice): choose **Jira is right**, keep Notifications, select **Save as shared test**.
2. **Correct SHOP-2 and SHOP-3** to Payments. Both are payment problems filed under Checkout. Write a reason for each.
3. In **Proposed rule**, choose `retry` and select **Measure on past decisions**. The rule fixes SHOP-2 and SHOP-3 but also moves the receipt email to Payments. It contradicts the test from step 1: **"Approval is blocked."**
4. Under the verdict, **Safer option** proposes `transaction`. Select **Measure “transaction”**, then **Approve rule**.
5. **The next ticket.** Select **Try a new title** and type `Transaction failed`: Takeover recommends Payments and names the word that matched. Type `Receipt email delayed`: no rule matches, so the choice stays with you.

**Why `transaction`.** Takeover looks for a word shared by the corrections behind the blocked rule, SHOP-2 and SHOP-3, that contradicts no shared test. `transaction` also matches SHOP-4 ("Transaction settlement report misses refunds"), which Jira already files under Payments, so the rule agrees with it and changes nothing there. Measuring the option never approves it, and a shared test that is hidden from you or not yet measured prevents any suggestion.

Two optional extensions:

- **Pause.** Inspect **SHOP-4** and select **Get recommendation**: Payments, from the rule. Under **Active rules**, select **Pause** and confirm. SHOP-4 now gets no recommendation, while SHOP-2 still recommends Payments from its saved test.
- **Kafka.** Open **Kafka demo →** (top right), then **Proposal**: B scores 39/49 against 37/49 for A. Open **KAFKA-21244**, keep *Group Coordinator*, write a reason, save and return to **Proposal**: B fails one of your tests.

No model runs during the rule check or the recommendation, and Takeover never writes to Jira. Approving a rule records a decision and turns on read-only recommendations in that project.

![After approval, the demo recommends Payments for "Transaction failed" and lists the active rule with a Pause control](docs/images/routing-advice.png)

[Mobile view](docs/images/routing-advice-mobile.png) · [How recommendations and conflicts work](docs/ARCHITECTURE.md#recommendations)

## What a better score hides

Reproduced offline with `node scripts/measure-impact.mjs`, on recorded answers of a local Qwen2.5-7B-Instruct. The reference is the component a person chose in Jira.

| Kafka version | Matches Jira (of 49) | Fixed vs A | Broken vs A | Without the target incident (of 48) |
|---|---:|---:|---:|---:|
| A | 37 | — | — | 37 |
| B | 39 | 3 | 1 | 38 |
| C | 35 | 2 | 4 | 34 |

A test on KAFKA-21298, the ticket the change was written for, lets both B and C through. A test on KAFKA-21244 blocks both, and catches one of C's four regressions; the full replay lists the other three. This shows that a regression is detected. It does not measure time saved or incidents avoided, and the cases were chosen after reading the data. [Method, two other projects and limits](docs/IMPACT.md).

## Install the Forge app in Jira

The installation link is shared with the judges through the Codegeist submission. It is not published in this repository. You need a Jira Cloud site where you are an admin.

1. Open the installation link, choose your site and approve the two permissions: read Jira work (`read:jira-work`) and app storage (`storage:app`).
2. In any project, open the **Takeover** tab. A project with no routing decisions offers **Try with sample tickets** (the walkthrough above, in memory, nothing read or written) or **Set up my project** ([Jira components](https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-components/) in a company-managed space).
3. To use real tickets, create a company-managed project with the components **Checkout**, **Notifications** and **Payments**, then one ticket per row of the [example CSV](static/app/fixtures/shop-demo.csv):

   | Summary | Component |
   |---|---|
   | Receipt email retry sends two notifications | Notifications |
   | Card transaction duplicated after retry | Checkout |
   | Retry creates a pending transaction for a declined payment | Checkout |
   | Transaction settlement report misses refunds | Payments |
   | Promo code disappears when cart quantity changes | Checkout |
   | Shipping confirmation shows the wrong delivery date | Notifications |

4. Open **Takeover** and follow steps 1 to 4 with your own ticket keys. The verdicts should match. This was seen on a development site with an earlier version, not yet with the current version or on a production install.

In the current version, project administrators approve, reject or pause rules and replace or retire tests. Other members can add a test on a ticket that has none and measure a rule. History shows each author as `Member` plus six characters, a per-project pseudonym, not anonymity. [Governance](docs/ARCHITECTURE.md#governance).

## What is real, simulated or recorded

| Surface | Data | Jira connection | Evidence |
|---|---|---|---|
| **Browser demo** | Six fictional ShopFlow tickets, in memory per tab, one simulated user who can approve and pause | None | Commit `7d75a28` on the public URL: ShopFlow, gallery and results replayed in Chromium at 1440 and 390 px, 13 Dec |
| **Kafka exercise** (demo and Jira app) | 49 real Apache Kafka decisions and **recorded** answers of three prompt versions | None. No model is called | Recorded 9–10 Dec 2026, [provenance](docs/PROVENANCE.md) |
| **Forge app, earlier version** | Six ShopFlow tickets read from Jira on a development site; empty SHOP project and the Kafka exercise on a second, production site | Reads Jira as the signed-in user | Screen recording and screenshots, 12 Dec. No recommendations, pause or roles in that version |
| **Forge app, current version** | Same as above | Same | Deployed 13 Dec (development 2.6.0, production 2.3.0). Not yet observed inside Jira |
| **Two roles** | The six ShopFlow tickets, one member and one administrator | Simulated Jira and storage, real resolver | Nine steps replayed offline by `node scripts/verify-sharing.mjs`. [Checklist for two real accounts](docs/SHARING.md) |
| **Rovo action** | Same project service as the page | Simulated Jira | Offline tests and `node scripts/verify-rovo.mjs`. Rovo is not available on our sites, so it has never answered live. [Details](docs/ROVO.md) |

## Screenshots from Jira

These captures are real but come from **earlier versions**, before recommendations and roles. They show Jira in French and Takeover in English. The [online gallery](https://takeover-shopflow.vercel.app/jira.html) adds a third image of the current version's rule history; it is a **simulation** (the app's server code against simulated Jira and storage) and is labelled as such.

![Takeover as a Jira project page: the retry rule contradicts one shared test, approval is blocked](docs/images/jira-dev-retry-blocked.png)

Development site, ShopFlow project ("Dév" badge next to the tab). The six tickets and their components were read from Jira.

![Takeover opened on the SHOP project of a second Jira site, with all counters at zero](docs/images/second-site-installed.png)

Second site, installed from the distribution link, no "Dev" badge. SHOP has no tickets there.

![Kafka exercise inside Jira on the second site: Skill B scores 39/49 against 37/49 but fails one saved test, KAFKA-21244](docs/images/second-site-kafka-blocked.png)

The Kafka exercise inside Jira on that site. B is blocked because it breaks KAFKA-21244, the one ticket the reviewer protected.

## Limits

- **In Jira, earlier versions only.** Recommendations, pause, roles and the safer option have been seen on the public demo and in local tests, not in Jira. SHOP with tickets has not been replayed on the production install.
- **Two accounts.** Sharing and roles are tested with simulated users only, never with two real Jira accounts. A shared test on a ticket nobody can open anymore keeps blocking approvals and cannot be retired from the app. Two people saving a correction at the same moment is not handled.
- **Rovo.** Tested offline only; no live answer exists.
- **Literal words, routing only.** The rule check matches words in titles, not a model's behaviour. A synthetic seventh ticket shows `transaction` also matching a database deadlock that belongs to Checkout; protecting it blocks the rule.
- **Small recorded samples.** 49 Kafka cases, one 7B model, temperature 0. The reference is one person's decision (15 accounts made the 49) and can be wrong.
- **Storage differs by surface.** The ShopFlow demo resets on reload, the Kafka exercise keeps browser local storage, the Jira app uses Forge storage.
- **Not tested:** screen reader, Safari, Firefox, a physical touch device, Jira dark mode, a real team.

## Run it locally

Requires Node.js 24 and npm. Nothing below needs an Atlassian account, a model or a paid service.

```sh
npm ci                  # backend dependencies (Forge SDKs, used offline)
npm test                # backend tests, offline, fakes for Jira, KVS, Graph and the model
cd static/app
npm ci
npm run check           # typecheck, frontend tests, production build
npm run dev -- --host 127.0.0.1  # open /?fake-jira#project for ShopFlow
```

`npm run build:public` builds the standalone demo into `dist/public/`. With `CHROME_PATH` set, `npm run check:public` and `npm run check:project` run the browser checks. `node scripts/verify-rovo.mjs` prints the Rovo action's answers offline and `node scripts/measure-impact.mjs` recomputes the impact figures. More: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

| Document | Read it for |
|---|---|
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | What was checked, where, when, and what is still unverified |
| [docs/IMPACT.md](docs/IMPACT.md) | What the demos show about value for a team, and what they do not |
| [docs/ROVO.md](docs/ROVO.md) | The Rovo action, its inputs and answers, and its verification status |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modules, data flow, scopes, governance, how a rule is reviewed and recommended |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | Where the recorded Kafka, ReactOS and MariaDB data comes from |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Scripts, Forge preparation, tests |
| [static/app/README.md](static/app/README.md) | The interface: screens, local model, design |
