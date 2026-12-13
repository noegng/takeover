# Takeover

[**Try Takeover without signing in**](https://takeover-shopflow.vercel.app/) · [Screenshots from Jira](https://takeover-shopflow.vercel.app/jira.html) · [Replay results](https://takeover-shopflow.vercel.app/impact.html) · [Verification](docs/VERIFICATION.md) · [Run locally](#run-it-locally)

**Which decision of your team will this improvement break?** Takeover answers that question in Jira before a new routing rule or a new version of a triage agent is approved. Reviewers save the routing decisions that matter as shared tests. A change that contradicts one of them is blocked, even when it fixes more tickets or raises the overall score.

- **ShopFlow** (start here). A rule that sends every ticket mentioning `retry` to Payments fixes two payment tickets, but also moves SHOP-1, a duplicate receipt email, away from Notifications. Protect SHOP-1 once and the rule cannot be approved. Takeover then offers a safer word to measure; approve it and Takeover recommends a team for the next ticket, while saved tests still take precedence.
- **Kafka** (complement). On 49 real Apache Kafka routing decisions, a recorded prompt version B scores 39/49 against 37/49 for version A, yet it breaks KAFKA-21244. Protect that ticket and B is blocked despite its higher score.

![Browser demo: the retry rule fixes SHOP-2 and SHOP-3, contradicts the shared test on SHOP-1 and "Approval is blocked"](docs/images/browser-demo-retry-blocked.png)

**[Choose which tickets to protect](https://takeover-shopflow.vercel.app/impact.html#exercise).** Select KAFKA-21298 alone, then add KAFKA-21244. Both versions are now blocked, but three regressions in C still go undetected by those tests.

**Try your own routing change.** [Run the offline check](docs/ROUTING-CHECK.md) on two JSON files in CI. Run `node scripts/check-routing.mjs --kafka` to see why a better score still fails. The command lists the four changed recommendations and identifies KAFKA-21244 without preselecting a test.

**Verified in Jira.** A reviewer completed all 16 administrator steps on six development tickets after using the same account as a member. Production had an empty project. Sharing between two accounts and a live Rovo response remain unverified. [Test record](docs/VERIFICATION.md).

## Try it in five steps

Open the [demo](https://takeover-shopflow.vercel.app/). No account is needed. It uses six fictional ShopFlow tickets kept in your browser tab, with no connection to Jira or Rovo. Reload to start over. **See it in Jira** and **See replay results** open in new tabs, so your decisions stay in place.

1. **Confirm SHOP-1** (receipt email sent twice): choose **Jira is right**, keep Notifications, select **Save as shared test**.
2. **Correct SHOP-2 and SHOP-3** to Payments. Both are payment problems filed under Checkout. The guide suggests an editable reason for each. Review it before saving.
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

4. Open **Takeover** and follow steps 1 to 4 with your own ticket keys. The verdicts should match those we observed with these six tickets on the development site. Not yet replayed with tickets on a production install.

In the current version, project administrators approve, reject or pause rules and replace or retire tests. Other members can add a test on a ticket that has none and measure a rule. History shows each author as `Member` plus six characters, a per-project pseudonym, not anonymity. [Governance](docs/ARCHITECTURE.md#governance).

## What is real, simulated or recorded

| Surface | Data | Jira connection | Evidence |
|---|---|---|---|
| **Browser demo** | Six fictional ShopFlow tickets, in memory per tab, one simulated user who can approve and pause | None | ShopFlow, gallery and results replayed in Chromium on the public URL at 1440 and 390 px. [Record](docs/VERIFICATION.md#public-browser-demo) |
| **Kafka exercise** (demo and Jira app) | 49 real Apache Kafka decisions and **recorded** answers of three prompt versions | None. No model is called | Recorded 9–10 Dec 2026, [provenance](docs/PROVENANCE.md) |
| **Forge app `e10ed9c`, development site** | Six real ShopFlow demo tickets read from Jira | Reads Jira as the signed-in user | 16 of 16 steps passed with one account, first a member, then a project administrator. Screenshots below. [Record](docs/VERIFICATION.md#real-jira) |
| **Forge app, production site** | Empty SHOP project; sample mode (six fictitious tickets in memory) and the Kafka exercise | Reads Jira as the signed-in user | Screenshots. Administrator rights confirmed through Jira's API only: there is nothing to administer |
| **Fixes after `e10ed9c`** (B1–B3) | Pause listed in recent activity without a reload, an inactive approval explained, **Next** runs the measure | Simulated Jira | Checked locally and on the public demo. Deployed to Forge, awaiting review in Jira |
| **Two roles** | The six ShopFlow tickets, one member and one administrator | Simulated Jira and storage, real resolver | Nine steps replayed offline by `node scripts/verify-sharing.mjs`. [Checklist for two real accounts](docs/SHARING.md) |
| **Rovo action** | Same project service as the page | Simulated Jira | Offline tests and `node scripts/verify-rovo.mjs`. Rovo is not available on our sites, so it has never answered live. [Details](docs/ROVO.md) |

## Screenshots from Jira

Development site, Forge app built from `e10ed9c`, six real demo tickets, the same account after it became project administrator. Jira is in French, Takeover in English. The [online gallery](https://takeover-shopflow.vercel.app/jira.html) adds the approval, the pause, the member view, the production site and earlier versions.

![Takeover tab in the ShopFlow Jira project: even for an administrator, retry to Payments contradicts the SHOP-1 shared test, approval is blocked and transaction is offered as a safer option](docs/images/jira-admin-02-real-blocked-rule.jpg)

Even for an administrator, `retry` → Payments is blocked: it would move SHOP-1 against its shared test. Takeover offers `transaction` instead.

![Measure of transaction to Payments: SHOP-2 and SHOP-3 fixed, SHOP-4 already agrees, and a note on what approval would change](docs/images/jira-admin-03-real-safer-alternative.jpg)

`transaction` fixes SHOP-2 and SHOP-3, agrees with SHOP-4 and contradicts no test. Measuring approves nothing; the note says what approval would change.

![After approval, the title "Transaction failed" gets Payments from an approved rule](docs/images/jira-admin-06-real-recommendation.jpg)

Once approved, the rule recommends Payments for a new title, "Transaction failed". Jira itself is not changed.

![Rule history in Jira: approval of transaction and rejection of retry by Member aadeee, with measures and reasons, above two earlier decisions](docs/images/jira-admin-08-real-history.jpg)

The rule history keeps each decision with its measure and reason, under a per-project pseudonym. The two entries without an author come from an earlier version.

![Recent activity after a reload: Paused, Approved, Rejected and Saved entries, with no ticket keys or reasons, and no active rule left](docs/images/jira-admin-09-real-audit.jpg)

After the pause and a full reload, recent activity lists the pause, approval, rejection and saved test, without ticket keys or reasons. No rule is active anymore.

![Kafka exercise inside Jira on the production site: Skill B scores 39/49 against 37/49 but fails one saved test, KAFKA-21244](docs/images/jira-v3-12-kafka-regression.jpg)

The Kafka exercise on the production site. B is blocked because it breaks KAFKA-21244, the ticket the reviewer protected. Recorded answers; no model is called.

## Limits

- **In Jira, one site with tickets.** The full review ran on the development site only. On the production site SHOP is empty, so administrator actions there were checked through Jira's API, not in the app.
- **Fixes not yet seen in Jira.** B1–B3 pass in the public demo with simulated tickets. The screenshots predate these fixes.
- **Two accounts.** In Jira, one account was a member, then an administrator. Sharing between two people is tested with simulated users only. A shared test on a ticket nobody can open anymore keeps blocking approvals and cannot be retired from the app. A refresh detects a changed ticket before saving an older draft. Two writes arriving at the same instant can still race.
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
