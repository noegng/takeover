# Impact: what the replay catches, and what it does not prove

**Question.** When a team changes its routing agent's instructions or approves a routing rule, does Takeover show which past team decisions the change would break?

**Answer, on recorded data.** Yes. On 49 real Apache Kafka routing decisions, a one-line instruction change raised the score from 37 to 39, and that +2 hid a broken ticket (KAFKA-21244). A rewrite of the same line scored 35 and broke four tickets. A single shared test caught only the one regression it sat on. Replaying every recorded decision listed all of them. The same pattern holds on ReactOS (101 decisions) and MariaDB (132). **No time saved and no team productivity gain was measured.**

Reproduce it offline in under a second, with no account, model call or network access:

```sh
node scripts/measure-impact.mjs          # report
node scripts/measure-impact.mjs --json   # every figure, machine-readable
node --test test/impact.test.mjs         # 9 tests pin every figure below
```

Figures checked on commit `4a8f918`. The script computes nothing of its own. It feeds the recorded answers to the app's own engine (`static/app/src/decision.ts`, `routing.ts`). It also runs the ShopFlow example through the real `project` resolver (`src/project.mjs`) with an in-memory Jira and store. Fixtures are only read.

## 1. Apache Kafka: 49 decisions, three versions of the instructions

The reference is the component a person set in Jira (streams, clients or group-coordinator). Each answer comes from Qwen2.5-7B-Instruct running locally, temperature 0, seed 42. A second pass of A and B gave identical answers. Sources and checksums: [PROVENANCE.md](PROVENANCE.md).

| Version | Matches Jira | Net | Fixed | Broke |
|---|---:|---:|---|---|
| A (active) | 37 / 49 | | | |
| B = A + one line for KAFKA-21298 | 39 / 49 | +2 | KAFKA-21140, KAFKA-21297, KAFKA-21298 | KAFKA-21244 |
| C = rewrite of that line | 35 / 49 | −2 | KAFKA-21140, KAFKA-21298 | KAFKA-20843, KAFKA-20875, KAFKA-20876, KAFKA-21244 |

**Global gain versus regressions.** B looks like a pure improvement if you read only the score. It still sends KAFKA-21244 to another team even though A routed it like Jira. A net score cannot show this; the per-ticket list does.

**Held-out score.** The line in B and C was written after reading KAFKA-21298, so counting that fix is in-sample. Without it:

| Version | Held out (48 tickets) | Net |
|---|---:|---:|
| B | 37 → 38 | +1 (2 fixed, 1 broken) |
| C | 37 → 34 | −3 (1 fixed, 4 broken) |

### Shared tests versus the full replay

A shared test is a decision the team confirmed and protects: any candidate that contradicts it cannot be approved (`decide` throws). The script submits B and C for approval, with a reason, under two sets of tests:

| Shared test on | B: regressions caught by a test | C: regressions caught by a test | Approval |
|---|---|---|---|
| KAFKA-21244 (the demo) | 1 of 1 | 1 of 4 | B and C blocked |
| KAFKA-21298 only (the ticket being fixed) | 0 of 1 | 0 of 4 | B and C allowed with a reason |

In both cases the replay of the 49 decisions lists every regression (1 for B, 4 for C). The gate is only as good as the tests a team has saved. A test on the ticket you are fixing proves nothing about what the change breaks elsewhere. The replay covers that gap, but only on decisions already recorded.

### Leak checks

- **Input frozen at the decision.** For 49 of 49 tickets, the model saw only `asOf`, `issueType`, `status` and `summary`, as Jira knew them 1 ms before a person set the component. It saw no component, priority, description or later edit.
- **Reference frozen at the decision.** Since then, 4 tickets changed components (KAFKA-20846, KAFKA-21229, KAFKA-21447, KAFKA-21591) and 2 titles were edited (KAFKA-20843, KAFKA-21043). Scoring against today's components would give A 38 instead of 37. It would credit KAFKA-21447, which A routed to streams when the team chose clients. The measure uses the decision-time component.

## 2. Same measure on two other projects

Same protocol, one added line each, same local model. The held-out line leaves out the incident the line was written for.

| Project | Decisions | A → B | Fixed | Broken | Held out |
|---|---:|---|---:|---:|---|
| ReactOS (jira.reactos.org) | 101 | 79 → 82 | 7 | 4 | 79 → 81 of 100 |
| MariaDB (jira.mariadb.org) | 132 | 120 → 117 | 0 | 3 | 120 → 117 of 131 |

Each of the three projects has at least one regression next to any gain.

## 3. ShopFlow: a rule read from corrections, and a counter-example

Six fictional tickets ([fixture](../static/app/fixtures/shop-demo.csv)) and the demo's three shared tests: SHOP-1 confirmed as Notifications, SHOP-2 and SHOP-3 corrected from Checkout to Payments.

From the two corrections, the server proposes two title terms: `retry` and `transaction`. Measured literally ("the title mentions X → Payments"):

| Rule | Fixed | Agreed | Broken | Against a shared test | Server |
|---|---:|---:|---:|---:|---|
| retry → Payments | 2 | 0 | 0 | 1 (SHOP-1, a receipt email retry) | Approval blocked |
| transaction → Payments | 2 | 1 | 0 | 0 | Approved |

**Value.** Both terms fit the corrections equally well. The replay separates them: `retry` would also take the Notifications ticket that the team protected.

**Limit.** The 2 fixes are SHOP-2 and SHOP-3, the corrections the rule was read from. Out of sample, `transaction` fixes nothing and agrees once (SHOP-4).

**Counter-example.** Add one synthetic ticket in memory, SHOP-7 "Database transaction deadlocks during cart cleanup", owned by Checkout. `transaction → Payments` now breaks it:

1. Unprotected: approval without a reason is refused ("Explain why changing 1 decision recorded in Jira is acceptable."), and approval with a reason succeeds. A literal rule can therefore be approved over a real mistake if the reviewer accepts it.
2. Once SHOP-7 is a shared test, the server refuses: "Approval is blocked. The rule contradicts 1 shared test."

## What this does not show

- **No time or productivity figure.** Nothing here measures minutes saved, tickets rerouted faster or incidents avoided in a real team.
- **Small samples, one small model.** 49, 101 and 132 decisions; Qwen2.5-7B run locally. These results do not predict a production agent or Rovo.
- **References can be wrong.** A Jira component is one person's decision. On Kafka, 15 accounts made the 49 decisions. That is why a reference can be contested and why a shared test carries a reason.
- **Chosen after reading the data.** Categories, incidents and prompt lines were picked after reading the tickets. The held-out lines remove only the target ticket, not this selection.
- **Recorded decisions only.** The replay cannot see a regression on a kind of ticket the project has never routed.
- **ShopFlow is fictional.** It shows the mechanism and the server's gate, not a measured effect.
