# Takeover

**You changed your AI agent's instructions to fix payments. Why did it suddenly break shipping?**

Takeover turns Jira routing decisions into regression tests for rules and AI agents.

On five fictional ShopFlow tickets, two different payment prompts produced the same mistake. Both sent SHOP-6, a shipping confirmation, to Checkout instead of Notifications. A local replay caught it. No shipment was affected.

**Would you ship an update that scored higher?** On 49 real Apache Kafka tickets, recorded predictions improved from 37 to 39 matches. Three fixes hid one regression. Version B lost KAFKA-21244, a ticket version A got right.

In Jira, a shared test can stop even a project administrator from approving a rule. The optional command-line check is stricter. It blocks any new regression in the supplied cases, even without a protected test.

[Inspect the local replay](docs/VERIFICATION.md#local-prompt-replay) · Prompt A matched 5/5, B and C each matched 4/5. The prompt author knew the expected answers. Qwen ran locally, outside Jira.

[**Open the demo**](https://takeover-shopflow.vercel.app/) · [Jira screenshots](https://takeover-shopflow.vercel.app/jira.html) · [Replay results](https://takeover-shopflow.vercel.app/impact.html) · [Verification](docs/VERIFICATION.md)

![ShopFlow browser demo showing the blocked approval for SHOP-1 and offering to measure transaction instead](docs/images/shopflow-blocked.png)

## See the recorded Qwen regression

1. Open the [demo](https://takeover-shopflow.vercel.app/). No account needed.
2. On the home page, select **Inspect regression** to review five recorded predictions. Switch between prompts B and C on SHOP-6. Both predict Checkout. Read the added instruction below the comparison, then select **Back to incident**.
3. Replay it offline (Node 24, no model is run):

```sh
node scripts/replay-qwen.mjs
```

It expects two refusals, A→B and A→C, both `BLOCKED` on SHOP-6 (5/5 → 4/5), and checks them against the recorded run and the page. Exit 0 means all agree.

## ShopFlow guide

Six fictional tickets stay in your browser tab, with no connection to Jira or Rovo. Reload to start over.

1. **Confirm SHOP-1** (receipt email sent twice): choose **Jira is right**, keep Notifications, select **Save as shared test**.
2. **Correct SHOP-2 and SHOP-3** to Payments. Review the suggested reason before saving.
3. In **Proposed rule**, choose `retry` with team **Payments** and select **Measure on past decisions**. The rule fixes two tickets and contradicts one shared test, SHOP-1. **Approval is blocked.**
4. Under the verdict, **Safer option** proposes `transaction`. Select **Measure “transaction”**, then **Approve rule**.
5. Select **Try a new title** and type `Transaction export fails`: Takeover recommends Payments and names the matching word. `Receipt email delayed` matches no rule, so the choice stays with you.

Measuring never approves. No model runs during the rule check or the recommendation. [How recommendations and conflicts work](docs/ARCHITECTURE.md#recommendations). Takeover does not read or control Jira Automation rules: applying an approved rule there is a manual step.

## Install the Forge app in Jira

The installation link is shared with the judges through the Codegeist submission. You need a Jira Cloud site where you are an admin.

1. Open the link, choose your site and approve `read:jira-work` and `storage:app`.
2. In any project, open the **Takeover** tab. An empty project offers **Try with sample tickets** (in memory) or **Set up my project** ([Jira components](https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-components/) in a company-managed space).
3. For real tickets, create the components **Checkout**, **Notifications** and **Payments**, then one ticket per row of the [example CSV](static/app/fixtures/shop-demo.csv) and follow the guide above.

Project administrators approve, reject or pause rules and replace or retire tests. Other members can add a test on a ticket that has none and measure a rule. [Governance](docs/ARCHITECTURE.md#governance).

## Reproduce the results

- **Kafka:** `node scripts/measure-impact.mjs` recomputes version A/B/C results from recorded answers of a local Qwen2.5-7B-Instruct. [Method and limits](docs/IMPACT.md).
- **Your own router in CI:** `node scripts/check-routing.mjs --shared takeover-tests.json active.json candidate.json`. [Guide](docs/ROUTING-CHECK.md).
- **Without Jira:** `bash examples/routing/ci-check.sh` (Node 24).

## Evidence

Jira checks on the development site, including the two-account sharing review (V7), the exported tests and member view (V8) and simultaneous use (V9), are recorded in [docs/VERIFICATION.md](docs/VERIFICATION.md) with their limits. See also [docs/SHARING.md](docs/SHARING.md) and the [Jira screenshots](static/app/public/jira/).

| Surface | Data | Status |
|---|---|---|
| Browser demo | Six fictional tickets, in memory | Replayed in Chromium on the public URL |
| Kafka exercise | 49 real decisions, recorded answers | No model called. [Provenance](docs/PROVENANCE.md) |
| Forge, development | Six demo tickets | Reviewed by administrator and member |
| Forge, production | Empty project, sample mode | Onboarding only |
| Rovo action | Simulated Jira | Offline only. [Details](docs/ROVO.md) |

Main limits: one development site with tickets, small recorded samples (one 7B model), rule check on literal title words, and no live Rovo answer. The full list is in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Run it locally

Requires Node.js 24 and npm. No Atlassian account, model or paid service.

```sh
npm ci
npm test                # backend tests, offline
cd static/app
npm ci
npm run check           # typecheck, frontend tests, production build
npm run dev -- --host 127.0.0.1  # open /?fake-jira#project for ShopFlow
```

More: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

[VERIFICATION](docs/VERIFICATION.md) · [IMPACT](docs/IMPACT.md) · [ROUTING-CHECK](docs/ROUTING-CHECK.md) · [ROVO](docs/ROVO.md) · [ARCHITECTURE](docs/ARCHITECTURE.md) · [PROVENANCE](docs/PROVENANCE.md) · [DEVELOPMENT](docs/DEVELOPMENT.md) · [static/app/README.md](static/app/README.md)
