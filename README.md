# Takeover

[**Try Takeover without signing in**](https://takeover-shopflow.vercel.app/) · [Run locally](#run-it-locally) · [Verification notes](docs/VERIFICATION.md)

Takeover turns Jira routing decisions into tests. A rule that sends every ticket mentioning `retry` to Payments would fix two payment issues. It would also send a duplicate receipt email to the wrong team. Protect that decision once and Takeover blocks the rule.

![Browser demo: the retry rule fixes SHOP-2 and SHOP-3, contradicts the shared test on SHOP-1 and "Approval is blocked"](docs/images/browser-demo-retry-blocked.png)

*The public demo uses six fictional ShopFlow tickets. Reload the page to start over. It has no connection to Jira or Rovo.*

## Try it in two minutes

Open the [demo](https://takeover-shopflow.vercel.app/) and follow the first three tickets.

1. **Confirm SHOP-1** (receipt email sent twice): **Jira is right**, keep Notifications, **Save as shared test**.
2. **Correct SHOP-2 and SHOP-3** to Payments (both are payment problems filed under Checkout), with a reason each.
3. In **Proposed rule**, choose `retry` and **Measure on past decisions**. The rule fixes SHOP-2 and SHOP-3, but it also moves the receipt email to Payments. It contradicts the test from step 1: **"Approval is blocked."**
4. Choose `transaction` instead. It fixes the same two tickets, SHOP-4 already agrees, and there are no conflicts. **Approve rule** is now available.
5. Optional: open **Kafka demo →** (top right). Recorded version B scores 39/49 against 37/49 for version A, yet it breaks KAFKA-21244. Save the original Jira choice (Group Coordinator) for that ticket and B is blocked despite its higher score.

No model runs during the rule check, and Takeover never writes to Jira. The live demo shows the earlier approval history. The build in this repository also uses new approvals for read-only recommendations.

## Try the next ticket in the local build

After step 4, approve `transaction → Payments`. Select **Try a new title** and type `Transaction failed`. Takeover recommends Payments and tells you which word matched. Try `Receipt email delayed` and it leaves the choice to you.

To check a specific ticket, inspect **SHOP-4** and select **Get recommendation**. Pause the rule and repeat. SHOP-4 now has no recommendation, while SHOP-2 still recommends Payments from the test you saved. To enable the rule again, measure and approve it again. Earlier approvals stay in history until you explicitly approve a rule in this version.

![The sample recommends Payments for Transaction failed and shows the active rule and Pause control](docs/images/routing-advice.png)

[Mobile view](docs/images/routing-advice-mobile.png) · [How recommendations and conflicts work](docs/ARCHITECTURE.md#recommendations)

## First visit in Jira

Open **Takeover** in the project tabs. If the project already has routing decisions, you can review them straight away.

On an empty project, the build in this repository offers two starting points. **Try with sample tickets** runs the walkthrough above in memory. Reset the sample or return to your project at any time. **Set up my project** shows how to add [Jira components](https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-components/) in a company-managed space, assign a component to a ticket and check again. You only need the [example CSV](static/app/fixtures/shop-demo.csv) if you want to recreate ShopFlow in Jira.

![First visit to an empty project with options to try sample tickets or set up Jira](docs/images/first-visit.png)

*Local build with a simulated Jira connection. The production screenshots below show the earlier version.*

## What is real, what is simulated, what is recorded

| Surface | Data | Jira connection | Evidence |
|---|---|---|---|
| **Browser demo** (the link above) | Six fictional ShopFlow tickets, in memory in each tab | None. Shared tests are simulated | Live. Same rule evaluator as the Forge app |
| **Kafka exercise** (browser demo, and inside the Jira app) | 49 real Apache Kafka routing decisions and **recorded** answers of three prompt versions from a local Qwen2.5-7B-Instruct | None. No model is called when you use it | Recorded 9–10 Dec 2026, [provenance](docs/PROVENANCE.md) |
| **Forge app, development site** | Six ShopFlow tickets read from a real Jira project, shared tests in Forge storage | Reads Jira as the signed-in user (`read:jira-work`) | Screen recording and screenshots, 12 Dec |
| **Forge app, production, second site** | Empty SHOP project, plus the Kafka exercise | Installed through the distribution link | Screenshots below, 12 Dec |

The install link for the Forge app is not published in this repository.

## Screenshots

These captures show Jira in French and Takeover in English.

### Real Jira, development site

![Takeover as a Jira project page: the retry rule contradicts one shared test, approval is blocked](docs/images/jira-dev-retry-blocked.png)

The same moment in Jira, on the ShopFlow project of a development site (note the "Dév" badge next to the tab). The six tickets and their components were read from Jira; the rule table is the simulation.

### Forge production, second Jira site

![Takeover opened on the SHOP project of a second Jira site, with all counters at zero](docs/images/second-site-installed.png)

Takeover opened on a second site after installation from the distribution link, with no "Dev" badge. SHOP has no tickets there, so the counters are zero. The "Kafka demo" link is visible at the top right.

![Kafka exercise inside Jira on the second site: Skill B scores 39/49 against 37/49 but fails one saved test, KAFKA-21244](docs/images/second-site-kafka-blocked.png)

The Kafka exercise inside Jira on that site, after one decision was saved. The scores come from recorded answers. The verdict is blocked because Skill B breaks KAFKA-21244, the one ticket the reviewer protected.

## Limits

- **Second site: Kafka only.** SHOP is empty there, so the ticket walkthrough has not been replayed on the production install. Production was installed on one other site; nothing is known about other sites or tenants.
- **Two accounts.** Sharing between users is tested with simulated accounts (rights and storage doubles). It has not been checked with two real Jira users. A shared test on a ticket nobody can open anymore blocks every approval, and there is no way to remove a test yet. Two people saving a correction at the same moment is not handled.
- **Rovo.** The local read-only action can recommend a component by ticket key or check a proposed team. Both paths were tested with simulated Jira. A live Rovo response remains unverified.
- **Only routing by component.** The rule check compares literal words in titles, not a model's behaviour. Rewriting a rule's keyword or destination is the supported edit.
- **Kafka figures are a small, recorded sample.** 49 cases, one 7B model, temperature 0, two identical passes of versions A and B. Categories, incidents and lines were chosen after reading the data. The scores illustrate a regression pattern. They do not measure a production agent, time saved or errors avoided.
- **The reference can be wrong.** A Jira decision is one person's choice (15 accounts made the 49 Kafka decisions). A correction replaces it, with a reason, but is also one person's view.
- **Storage differs by surface.** The public ShopFlow demo resets on reload. The Kafka exercise keeps state in the browser's local storage. The installed app uses Forge storage.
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

`npm run build:public` (from the repository root) builds the standalone demo into `dist/public/` for static HTTPS hosting. With `CHROME_PATH` set to a local Chrome, `npm run check:public` and `npm run check:project` run the browser checks. More commands and what each one writes: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

| Document | Read it for |
|---|---|
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | What was checked, where, when, and what is still unverified |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modules, data flow, scopes, how a rule is reviewed |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | Where the recorded Kafka, ReactOS and MariaDB data comes from |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Scripts, Forge preparation, tests |
| [static/app/README.md](static/app/README.md) | The interface: screens, local model, design |
