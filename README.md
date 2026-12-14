# Takeover

**You changed your AI agent's instructions to fix payments. Why did it suddenly break shipping?**

A payment retry instruction changed where a local AI model sent **SHOP-6**, “Shipping confirmation shows the wrong delivery date.” Both proposed prompts routed it to Checkout. The team’s shared test in Jira expected Notifications. Only the routing prediction changed. No shipment was affected.

**Takeover blocked both candidates in the local CLI.** The original prompt matched 5/5 tests, each candidate 4/5. We used five fictional tickets exported as shared tests from Jira. The prompt author knew the expected answers. [See the prompts and verdicts](docs/VERIFICATION.md#local-prompt-replay).

[**Try Takeover without signing in**](https://takeover-shopflow.vercel.app/) · [Screenshots from Jira](https://takeover-shopflow.vercel.app/jira.html) · [Replay results](https://takeover-shopflow.vercel.app/impact.html) · [Verification](docs/VERIFICATION.md) · [Run locally](#run-it-locally)

Save a decision as a shared test in Jira and even a project administrator cannot approve a rule that breaks it.

![ShopFlow browser demo showing the blocked approval for SHOP-1 and offering to measure transaction instead](docs/images/shopflow-blocked.png)

## Try it in five steps

Open the [demo](https://takeover-shopflow.vercel.app/). No account is needed. Six fictional ShopFlow tickets stay in your browser tab, with no connection to Jira or Rovo. Reload to start over.

1. **Confirm SHOP-1** (receipt email sent twice): choose **Jira is right**, keep Notifications, select **Save as shared test**.
2. **Correct SHOP-2 and SHOP-3** to Payments. Review the suggested reason before saving.
3. In **Proposed rule**, choose `retry` and select **Measure on past decisions**. The rule fixes two tickets and changes zero decisions on tickets without a test. It contradicts one shared test, SHOP-1. **Approval is blocked.**
4. Under the verdict, **Safer option** proposes `transaction`. Select **Measure “transaction”**, then **Approve rule**.
5. Select **Try a new title** and type `Transaction export fails`: Takeover recommends Payments and names the matching word. `Receipt email delayed` matches no rule, so the choice stays with you.

**Why `transaction`.** It is shared by SHOP-2 and SHOP-3 and contradicts no test. It also matches SHOP-4, which Jira already files under Payments, so nothing changes there. Measuring an option never approves it. A test that is hidden from you or not yet measured prevents any suggestion.

Optional: under **Active rules**, **Pause** the rule; SHOP-4 then gets no recommendation. Or open **Kafka demo →**, protect **KAFKA-21244** and return to **Proposal**: B fails your test.

No model runs during the rule check or the recommendation. In Jira, approving a rule records a decision in Forge and turns on read-only recommendations in that project.

[Recommendation screenshot](docs/images/shopflow-recommendation.png) · [Mobile view](docs/images/routing-advice-mobile.png) · [How recommendations and conflicts work](docs/ARCHITECTURE.md#recommendations)

**Where Jira Automation fits.** Takeover reviews a proposed change before you put it to work. It neither reads nor controls Jira Automation rules. Applying an approved rule there is a separate manual step.

**Verified in Jira on `9822a23` (V8, 14 Dec).** On the development site, a project administrator exported the five shared tests for CI: the file held only ticket keys and expected components. A member, on a separate Atlassian account, saw the same tests but no export button, could measure a rule and could neither approve it nor replace the SHOP-1 test. The administrator then approved `transaction` and paused it. Both writes persisted after reload, and the six Jira tickets were unchanged. [Export screenshots](https://takeover-shopflow.vercel.app/jira.html#export) · [V8 record](docs/VERIFICATION.md#v8-review-14-december)

Earlier, in V7, a member saved a test the administrator read back, and saw the approved rule's recommendation until the pause. [Both accounts in Jira](https://takeover-shopflow.vercel.app/jira.html#sharing) · [V7 record](docs/SHARING.md)

**Simultaneous use (V9, 14 Dec).** In KANC, an isolated development project with three tickets, both accounts worked from the same state. A member's save from a form opened before the administrator's save was refused with "Reload it before saving", and the administrator's test stayed. In a second run, the member saved a test on KANC-1 while the administrator approved a rule that would change it; both screens showed the operation in progress over intervals that overlap on two unsynchronised clocks. The member's test was kept, the approval was refused as stale, and measuring again blocked the rule on KANC-1. No rule became active and the Jira tickets were unchanged. No network or server trace was captured, so this does not show a storage-level conflict. [V9 record](docs/VERIFICATION.md#v9-review-two-accounts-at-once-14-december)

## Reproduce the Kafka result, locally or in CI

The same check works on recorded agent answers. Version B matches more decisions than A, yet it breaks KAFKA-21244. Version C breaks four decisions. Protecting KAFKA-21244 blocks both versions, but that test alone misses three of C’s regressions. [Try protecting KAFKA-21298 instead](https://takeover-shopflow.vercel.app/impact.html#exercise) to see both versions pass the test.

`node scripts/measure-impact.mjs` recomputes the table from recorded answers of a local Qwen2.5-7B-Instruct. The reference is the component a person chose in Jira.

| Kafka version | Matches Jira (of 49) | Fixed vs A | Broken vs A | Without the target incident (of 48) |
|---|---:|---:|---:|---:|
| A | 37 | — | — | 37 |
| B | 39 | 3 | 1 | 38 |
| C | 35 | 2 | 4 | 34 |

`node scripts/check-routing.mjs --kafka` lists the four changed recommendations and finds KAFKA-21244 without a preselected test. The same command compares two JSON files in a required CI check: [check your own routing change](docs/ROUTING-CHECK.md).

This shows that a regression is detected. It does not measure time saved or incidents avoided, and the cases were chosen after reading the data. [Method, two other projects and limits](docs/IMPACT.md).

### Run your own router against shared tests

In this build, project administrators can choose **Team tests → Export tests for CI**. Keep the download private. It contains project and ticket keys and expected components. A test the administrator cannot read blocks the entire export.

Run each router separately on the same tickets to produce [active and candidate predictions](docs/ROUTING-CHECK.md). The expected components are the team's answers. The active predictions must come from the router in use.

```sh
node scripts/check-routing.mjs --shared takeover-tests.json active.json candidate.json
```

**On a real export (V8).** The five-test file downloaded from the development site was checked locally with the CLI of `9822a23`. `retry` was blocked by SHOP-1 (exit 1), `transaction` passed (exit 0), and three malformed inputs exited 2. The predictions came from a local deterministic keyword router that reads the Jira titles, not from an AI agent. This ran on a laptop, not in GitHub Actions.

**Try it without Jira.** Run `bash examples/routing/ci-check.sh` with Node 24. The [example router](examples/routing/router.mjs) predicts teams from fictional titles. The [workflow](.github/workflows/routing-check.yml) passes only when `retry` fails on SHOP-1 and `transaction` passes. It uses three fictional saved tests, separate from the five-test export above. [GitHub Actions passed on `75a9ab6`](https://github.com/noegng/takeover/actions/runs/49311387418). Refresh your own export whenever the team changes a test.

## Install the Forge app in Jira

The installation link is shared with the judges through the Codegeist submission, not in this repository. You need a Jira Cloud site where you are an admin.

1. Open the link, choose your site and approve `read:jira-work` and `storage:app`.
2. In any project, open the **Takeover** tab. An empty project offers **Try with sample tickets** (in memory, nothing read or written) or **Set up my project** ([Jira components](https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-components/) in a company-managed space).
3. For real tickets, create the components **Checkout**, **Notifications** and **Payments**, then one ticket per row of the [example CSV](static/app/fixtures/shop-demo.csv). Follow steps 1 to 4 with your own keys. The verdicts should match those observed on the development site; not yet replayed on a production install.

Project administrators approve, reject or pause rules and replace or retire tests. Other members can add a test on a ticket that has none and measure a rule. History shows each author as `Member` plus six characters, a per-project pseudonym, not anonymity. [Governance](docs/ARCHITECTURE.md#governance).

## What is real, simulated or recorded

| Surface | Data | Jira connection | Evidence |
|---|---|---|---|
| **Browser demo** | Six fictional ShopFlow tickets, in memory per tab, one simulated user who can approve and pause | None | Replayed in Chromium on the public URL at 1440 and 390 px. [Record](docs/VERIFICATION.md#public-browser-demo) |
| **Kafka exercise** (demo and Jira app) | 49 real Apache Kafka decisions and **recorded** answers of three prompt versions | None. No model is called | Recorded 9–10 Dec 2026, [provenance](docs/PROVENANCE.md) |
| **Forge, development** | Six real ShopFlow demo tickets | Reads Jira as the signed-in user | Administrator review, pause, history after reload. V8 on `9822a23`: export of five tests, member view, approval and pause after reload. [Record](docs/VERIFICATION.md#v8-review-14-december) |
| **Forge, production** | Empty project, sample mode and recorded Kafka exercise | Reads the empty project. Sample decisions stay in memory | Onboarding and guide tested. No live production routing decisions |
| **Two accounts (V7)** | Six tickets in the same development project | Successive sessions in one browser | [Member test, administrator approval and pause](docs/SHARING.md), all three persisted in Forge |
| **Two accounts at once (V9)** | Three tickets in the isolated development project KANC | Two browsers side by side | Stale form refused; member test kept and approval refused during an apparent on-screen overlap. [Record](docs/VERIFICATION.md#v9-review-two-accounts-at-once-14-december) |
| **Rovo action** | Same project service as the page | Simulated Jira | Offline tests and `node scripts/verify-rovo.mjs`. Never answered live. [Details](docs/ROVO.md) |

Jira screenshots: development site [overview](static/app/public/jira/v4-01.png), [blocked rule](static/app/public/jira/v4-02.png), [safer alternative](static/app/public/jira/v4-03.png), [recommendation](static/app/public/jira/v4-06.png), [pause](static/app/public/jira/v4-08.png); production site [empty project](static/app/public/jira/v4-10.png). [Archive](static/app/public/jira/) · [What each environment demonstrated](docs/VERIFICATION.md#v4-review-13-december)

## Limits

- **In Jira, one site with tickets.** The full review ran on the development site only. On production SHOP is empty, so administrator actions there were checked through Jira's API, not in the app.
- **Concurrency.** The project version check has been tested with overlapping writes against a simulated Forge store. On the live site, V9 saw a stale form refused and, during an apparent on-screen overlap, one winner with nothing overwritten. Overlapping requests, a storage conflict or a retry were not observed in network or server records. A test on a ticket nobody can open anymore keeps blocking approvals and cannot be retired from the app.
- **Rovo.** Tested offline only; no live answer exists.
- **Literal words, routing only.** The rule check matches words in titles, not a model's behaviour. A synthetic seventh ticket shows `transaction` also matching a database deadlock that belongs to Checkout; protecting it blocks the rule.
- **Small recorded samples.** 49 Kafka cases, one 7B model, temperature 0. The reference is one person's decision (15 accounts made the 49) and can be wrong.
- **Storage differs by surface.** The ShopFlow demo resets on reload, the Kafka exercise keeps browser local storage, the Jira app uses Forge storage.
- **Not tested:** adoption by a real team, screen reader, Safari, Firefox, a physical touch device, Jira dark mode.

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

`npm run build:public` builds the standalone demo into `dist/public/`. With `CHROME_PATH` set, `npm run check:public` and `npm run check:project` run the browser checks. More: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documentation

| Document | Read it for |
|---|---|
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | What was checked, where, when, and what is still unverified |
| [docs/IMPACT.md](docs/IMPACT.md) | What the demos show about value for a team, and what they do not |
| [docs/ROUTING-CHECK.md](docs/ROUTING-CHECK.md) | The offline check for your own routing change, in CI |
| [docs/ROVO.md](docs/ROVO.md) | The Rovo action, its inputs and answers, and its verification status |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modules, data flow, scopes, governance, how a rule is reviewed and recommended |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | Where the recorded Kafka, ReactOS and MariaDB data comes from |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Scripts, Forge preparation, tests |
| [static/app/README.md](static/app/README.md) | The interface: screens, local model, design |
