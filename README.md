# Takeover

[**Try Takeover without signing in**](https://takeover-shopflow.vercel.app/) · [Run locally](#run-it-locally) · [Verification notes](docs/VERIFICATION.md)

**Which decision of your team will this improvement break?** Takeover answers that question before a new Jira routing rule or a new version of a triage agent is approved. Reviewers save the routing decisions that matter as shared tests. A change that contradicts one of them is blocked, even when it fixes more tickets or raises the overall score.

The same promise is shown twice:

- **ShopFlow** (start here). A rule that sends every ticket mentioning `retry` to Payments fixes two payment tickets, but also moves SHOP-1, a duplicate receipt email, away from Notifications. Protect SHOP-1 once and the rule cannot be approved. Approve a narrower rule and Takeover recommends a team for the next ticket, while saved tests still take precedence.
- **Kafka** (complement). On 49 real Apache Kafka routing decisions, a recorded prompt version B scores 39/49 against 37/49 for version A, yet it breaks KAFKA-21244. Protect that ticket and B is blocked despite its higher score.

![Browser demo: the retry rule fixes SHOP-2 and SHOP-3, contradicts the shared test on SHOP-1 and "Approval is blocked"](docs/images/browser-demo-retry-blocked.png)

*The public demo uses six fictional ShopFlow tickets kept in your browser tab. Reload to start over. It has no connection to Jira or Rovo.*

What has been shown: the detection of a regression against a saved decision, in the browser demo, on a Jira development site and in the Kafka exercise. What has not been measured: time saved or errors avoided for a real team. [Impact and its limits](docs/IMPACT.md).

## Try it in three minutes

Open the [demo](https://takeover-shopflow.vercel.app/). No account is needed.

1. **Confirm SHOP-1** (receipt email sent twice): choose **Jira is right**, keep Notifications, select **Save as shared test**.
2. **Correct SHOP-2 and SHOP-3** to Payments. Both are payment problems filed under Checkout. Write a reason for each.
3. In **Proposed rule**, choose `retry` and select **Measure on past decisions**. The rule fixes SHOP-2 and SHOP-3, but it also moves the receipt email to Payments. It contradicts the test from step 1: **"Approval is blocked."**
4. Choose `transaction` instead and measure again. It fixes the same two tickets, SHOP-4 already agrees and nothing is contradicted. Select **Approve rule**.
5. **The next ticket.** Select **Try a new title** and type `Transaction failed`. Takeover recommends Payments and names the word that matched. Type `Receipt email delayed`: no rule matches, so the choice stays with you.
6. **Pause.** Inspect **SHOP-4** and select **Get recommendation**: Payments, from the rule. Under **Active rules**, select **Pause** and confirm. SHOP-4 now gets no recommendation, while SHOP-2 still recommends Payments from the test you saved in step 2. To bring the rule back, measure and approve it again.
7. Optional: open **Kafka demo →** (top right). Open **Proposal**: B scores 39/49 against 37/49 for A. Open **KAFKA-21244**, keep *Group Coordinator*, write a reason, save and return to **Proposal**: B fails one of your tests.

No model runs during the rule check or the recommendation, and Takeover never writes to Jira. Approving a rule records a decision and turns on read-only recommendations in that project. It does not change tickets or deploy an agent.

![After approval, the demo recommends Payments for "Transaction failed" and lists the active rule with a Pause control](docs/images/routing-advice.png)

[Mobile view](docs/images/routing-advice-mobile.png) · [How recommendations and conflicts work](docs/ARCHITECTURE.md#recommendations)

## Install the Forge app in Jira

The installation link is shared with the judges through the Codegeist submission. It is not published in this repository.

**You need** a Jira Cloud site where you are an admin.

1. Open the installation link, choose your site and approve the two permissions: read Jira work (`read:jira-work`) and app storage (`storage:app`).
2. In any project, open the **Takeover** tab.

### Empty project

A project with no routing decisions yet opens on two choices.

- **Try with sample tickets** runs the ShopFlow walkthrough above in memory, inside Jira. Nothing is read from or written to your project. Reset the sample or return to your project at any time.
- **Set up my project** explains how to add [Jira components](https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-components/) in a company-managed space, assign one to a ticket and check again.

![First visit to an empty project with options to try sample tickets or set up Jira](docs/images/first-visit.png)

*Local build with a simulated Jira connection. This screen has not yet been checked on the installed app.*

### Recreate ShopFlow in your own project

1. Create a company-managed project with three components: **Checkout**, **Notifications** and **Payments**.
2. Create one ticket per row, with its component set. The [example CSV](static/app/fixtures/shop-demo.csv) holds the same rows.

   | Summary | Component |
   |---|---|
   | Receipt email retry sends two notifications | Notifications |
   | Card transaction duplicated after retry | Checkout |
   | Retry creates a pending transaction for a declined payment | Checkout |
   | Transaction settlement report misses refunds | Payments |
   | Promo code disappears when cart quantity changes | Checkout |
   | Shipping confirmation shows the wrong delivery date | Notifications |

3. Open **Takeover** and follow steps 1 to 4 above with your own ticket keys. The verdicts should match: `retry` is blocked by the receipt-email test, `transaction` has no conflict. This walkthrough has been seen on a development site, not yet on a production install with these tickets.

Takeover reads Jira as you and stores decisions in Forge storage. Use a separate test project to start again with fresh tickets.

## What is real, what is simulated, what is recorded

| Surface | Data | Jira connection | Evidence |
|---|---|---|---|
| **Browser demo** (the link above) | Six fictional ShopFlow tickets, in memory in each tab | None. Shared tests and active rules are simulated in the tab | Live, with recommendations and pause. Same rule evaluator as the Forge app. Walkthrough replayed on the public URL in Chromium at 1440 and 390 px. The “no recommendation for SHOP-4 after pause” step was not confirmed in that replay’s captures; it is checked locally by `npm run check:public` |
| **Kafka exercise** (browser demo, and inside the Jira app) | 49 real Apache Kafka routing decisions and **recorded** answers of three prompt versions from a local Qwen2.5-7B-Instruct | None. No model is called when you use it | Recorded 9–10 Dec 2026, [provenance](docs/PROVENANCE.md) |
| **Forge app, development site** | Six ShopFlow tickets read from a real Jira project, shared tests in Forge storage | Reads Jira as the signed-in user (`read:jira-work`) | Screen recording and screenshots, 12 Dec. Earlier version, without recommendations or pause |
| **Forge app, production, second site** | Empty SHOP project, plus the Kafka exercise | Installed through the distribution link | Screenshots below, 12 Dec. Same earlier version |

Recommendations and pause have been seen on the public demo only. They have not been seen in Jira. The project-administrator roles and pseudonymous history described under [Local changes](#local-changes-not-yet-published) are not online anywhere.

## Screenshots

These captures show Jira in French and Takeover in English. They show the version before recommendations.

### Real Jira, development site

![Takeover as a Jira project page: the retry rule contradicts one shared test, approval is blocked](docs/images/jira-dev-retry-blocked.png)

The same blocked moment in Jira, on the ShopFlow project of a development site (note the "Dév" badge next to the tab). The six tickets and their components were read from Jira.

### Forge production, second Jira site

![Takeover opened on the SHOP project of a second Jira site, with all counters at zero](docs/images/second-site-installed.png)

Takeover opened on a second site after installation from the distribution link, with no "Dev" badge. SHOP has no tickets there, so the counters are zero.

![Kafka exercise inside Jira on the second site: Skill B scores 39/49 against 37/49 but fails one saved test, KAFKA-21244](docs/images/second-site-kafka-blocked.png)

The Kafka exercise inside Jira on that site, after one decision was saved. The scores come from recorded answers. B is blocked because it breaks KAFKA-21244, the one ticket the reviewer protected.

## Rovo

Takeover ships a read-only Rovo action, `check-team-decision`, that answers with the same verdict as the project page: a recommendation for an issue key, or Pass, Blocked or Untested for a proposed team. It has been tested with simulated Jira only. No live Rovo answer has been seen. [Details](docs/ROVO.md).

## Limits

- **Recommendations and pause: public demo only.** They run on the browser demo and in local tests with simulated Jira. Neither the development site nor the production install has been seen running them.
- **Second site: Kafka only.** SHOP is empty there, so the ticket walkthrough has not been replayed on the production install. Production was installed on one other site; nothing is known about other sites.
- **Two accounts.** Sharing between users is tested with simulated accounts only. It has not been checked with two real Jira users. In the published versions, anyone with project access can approve or pause a rule, history does not say who decided, and a shared test on a ticket nobody can open anymore blocks every approval with no way to remove it. The [local changes below](#local-changes-not-yet-published) address the first two points only: such a test still blocks approvals and cannot be retired. Two people saving a correction at the same moment is not handled.
- **Rovo.** Unit-tested with simulated Jira, not seen answering on a site.
- **Only routing by component, by literal words.** The rule check compares words in titles, not a model's behaviour. In a synthetic seventh ticket, "transaction" also matches a database deadlock that belongs to Checkout; once that ticket is protected, the rule is blocked.
- **Kafka figures are a small, recorded sample.** 49 cases, one 7B model, temperature 0, two identical passes of versions A and B. Categories, incidents and lines were chosen after reading the data. The scores illustrate a regression pattern. They do not measure a production agent, time saved or errors avoided.
- **The reference can be wrong.** A Jira decision is one person's choice (15 accounts made the 49 Kafka decisions). A correction replaces it, with a reason, but is also one person's view.
- **Storage differs by surface.** The public ShopFlow demo resets on reload. The Kafka exercise keeps state in the browser's local storage. The installed app uses Forge storage.
- **Not tested:** screen reader, Safari, Firefox, a physical touch device, Jira dark mode, a real team.

## Local changes, not yet published

These changes exist in the local build only. They are not on the public demo or in any Forge deployment.

- **Project administrators govern.** Only a Jira administrator of the project can approve or reject a rule, pause it, replace an existing shared test or retire one. Retiring works only on a ticket the administrator can open. A test on a ticket nobody can open anymore (restricted, moved or deleted) cannot be retired and keeps blocking approvals.
- **History shows who decided, under a pseudonym.** Each governed change is listed as `Member` plus six characters, stable for one person within one project, instead of their Jira name. Everyone with project access sees these entries. The pseudonym is derived from the Atlassian account ID and a random key created once per project and kept in Forge secret storage, so knowing an account ID is not enough to recompute it. The app can still recompute it, and colleagues can often tell who acted from context. It is not anonymity.
- **Recent activity says little.** It lists the 20 latest changes with action, pseudonym, date and a short detail: a rule's term and component; a test's component only to someone who can open that ticket, otherwise “Test saved” or “Test retired”. Ticket keys, titles and reasons are never listed; they stay server-side for the access check.
- **Contributors still help.** Anyone with project access can add a test on a ticket that has none and measure a proposed rule. They cannot approve it.

Verification so far is offline, with simulated Jira rights and storage (`node --test test/governance.test.mjs`). See [VERIFICATION.md](docs/VERIFICATION.md#local-changes-not-yet-published).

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

`npm run build:public` (from the repository root) builds the standalone demo into `dist/public/` for static HTTPS hosting. With `CHROME_PATH` set to a local Chrome, `npm run check:public` and `npm run check:project` run the browser checks. `node scripts/verify-rovo.mjs` prints the Rovo action's answers offline, and `node scripts/measure-impact.mjs` recomputes the figures in [IMPACT.md](docs/IMPACT.md). More commands and what each one writes: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

| Document | Read it for |
|---|---|
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | What was checked, where, when, and what is still unverified |
| [docs/IMPACT.md](docs/IMPACT.md) | What the demos show about value for a team, and what they do not |
| [docs/ROVO.md](docs/ROVO.md) | The Rovo action, its inputs and answers, and its verification status |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modules, data flow, scopes, how a rule is reviewed and recommended |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | Where the recorded Kafka, ReactOS and MariaDB data comes from |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Scripts, Forge preparation, tests |
| [static/app/README.md](static/app/README.md) | The interface: screens, local model, design |
