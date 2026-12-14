# Check your own routing change before release

Compare an approved baseline with the output of a new router, locally or in CI. The command needs Node.js 24 and the repository. It reads local JSON files and makes no network requests. It never connects to Forge or Jira: the shared tests reach it only as a file someone exported from Takeover. Your team supplies the decisions, and your release workflow decides whether to enforce the check.

## Run the examples

From the repository root, run these separately. The first, second and fourth commands intentionally exit with status 1.

```sh
node scripts/check-routing.mjs --kafka
node scripts/check-routing.mjs examples/routing/baseline.json examples/routing/retry.json
node scripts/check-routing.mjs examples/routing/baseline.json examples/routing/transaction.json
node scripts/check-routing.mjs --shared examples/routing/shared/takeover-tests.json examples/routing/shared/active.json examples/routing/shared/retry.json
node scripts/check-routing.mjs --shared examples/routing/shared/takeover-tests.json examples/routing/shared/active.json examples/routing/shared/transaction.json
```

- **Kafka.** The recorded version B improves from 37 to 39 matches out of 49. Four recommendations change. The check finds KAFKA-21244 without a preselected protected case.
- **ShopFlow.** In this four-ticket illustration, both candidates fix SHOP-2 and SHOP-3. Only the second leaves the receipt email with Notifications. These files contain example predictions, not live model calls.
- **Shared tests.** The three README tests SHOP-1, SHOP-2 and SHOP-3, as exported from Takeover. `retry` moves SHOP-1 to Payments and is blocked. `transaction` matches all three, 3 out of 3 against 1 out of 3 for the active router, and passes.

## Use your own data

1. Freeze a set of approved decisions before evaluating the change. Keep the baseline under review separately from the candidate. Use a reserved set of tickets that did not inspire your change.
2. Follow [baseline.json](../examples/routing/baseline.json). Each row needs a Jira key, the team's expected label, the active router's label and a Boolean `protect`. Include only cases with a single agreed label.
3. Run your proposed router on the same inputs. Write one key and one team label per row as in [transaction.json](../examples/routing/transaction.json). Exclude issue titles, personal data and reasoning. Keep private datasets outside Git. CI logs include ticket keys.
4. Run `node scripts/check-routing.mjs baseline.json candidate.json` in a required check. Let any nonzero exit stop the job.

| Exit | Meaning |
|---|---|
| 0 | No new regression and every protected decision matches. An existing unprotected mistake can remain. |
| 1 | At least one previously correct decision regressed or a protected case failed. One ticket can be in both lists. |
| 2 | The comparison could not run. Check file access, JSON, required fields and exact ticket coverage. |

This command uses a stricter policy than the manual Jira review. Any regression blocks the command. The UI can accept an unprotected regression with a reason. Labels are compared without regard to case. Supply simple canonical labels without leading or trailing whitespace or a final period or exclamation mark. The tool does not look up component names in Jira.

Review the `changed` keys alongside `failedTests`. The latter can include a protected mistake repeated by both versions. A pass describes only the supplied cases.

## Check against the tests your team shared in Takeover

```sh
node scripts/check-routing.mjs --shared takeover-tests.json active.json candidate.json
```

- **`takeover-tests.json`** is the file exported from Takeover, unchanged. Choose **Team tests → Export tests for CI**. If the iframe blocks the download, open **No file? Copy the JSON** and save the text locally. The schema and project identify the file. Each row gives the issue key and expected team.

  ```json
  {"schema":"takeover-tests/v1","project":"SHOP","tests":[{"key":"SHOP-1","expected":"Notifications"}]}
  ```

- **`active.json`** holds what the router in production answers for those same tickets, as `[{"key":"SHOP-1","team":"Notifications"}]`. Produce it by running the current router. Do not copy the expected teams: the check needs the router's real answers to tell a new regression from an old mistake.
- **`candidate.json`** has the same shape and holds the answers of the router you want to release. It must be a different file from `active.json`.

Every shared test is protected. The command builds the baseline in memory and applies the exit codes above. It stops with status 2, before any comparison, unless all of these hold:

- the export has exactly the fields `schema`, `project` and `tests`, with schema `takeover-tests/v1`;
- each test has exactly `key` and `expected`, its key belongs to `project`, and no key repeats;
- each prediction file is a JSON array of rows with exactly `key` and `team`, covering exactly the exported keys;
- every label is a canonical team name as described above.

**Privacy.** The export holds issue keys and team names, no titles, descriptions, people or reasons. Only a project administrator can export. If any shared test is on a ticket hidden from that person, Takeover refuses the export instead of leaving the test out. Treat the file as internal project data: keep it out of public repositories and CI logs that outsiders can read, because the output lists issue keys. None of these files needs a token or a secret.

**Observed on a real export.** On 14 December, the five tests exported from our Jira development site were checked locally. Predictions came from a deterministic keyword router reading the ticket titles. `retry` exited 1 on SHOP-1 and `transaction` exited 0. [Record](VERIFICATION.md#v8-review-14-december).

**Limits.** The check covers only the exported tests, so it does not replace a replay on a reserved set of tickets. An export is a snapshot. Export again after your team adds, edits or removes a test. The command does not verify that the keys still exist in Jira or that the export is recent.

**In CI.** Commit or fetch the reviewed export as a build input. Then let the job generate both prediction files from your router and fail on any nonzero exit. The repository runs this on ShopFlow with a reference router, [examples/routing/router.mjs](../examples/routing/router.mjs). Each version is an ordered list of rules of the form "the title mentions X → team", matched like the Takeover simulation. The router reads the ticket titles in [tickets.json](../examples/routing/shared/tickets.json) and only the keys of the export, never its expected teams. It exits 2 rather than guess when no rule matches.

```sh
node examples/routing/router.mjs --version active      --keys examples/routing/shared/takeover-tests.json --tickets examples/routing/shared/tickets.json > active.json
node examples/routing/router.mjs --version retry       --keys examples/routing/shared/takeover-tests.json --tickets examples/routing/shared/tickets.json > retry.json
node examples/routing/router.mjs --version transaction --keys examples/routing/shared/takeover-tests.json --tickets examples/routing/shared/tickets.json > transaction.json
node scripts/check-routing.mjs --shared examples/routing/shared/takeover-tests.json active.json retry.json        # exit 1, SHOP-1
node scripts/check-routing.mjs --shared examples/routing/shared/takeover-tests.json active.json transaction.json  # exit 0
```

[ci-check.sh](../examples/routing/ci-check.sh) runs these steps in a temporary folder. It succeeds only if `retry` exits 1 with `failedTests` exactly `SHOP-1` and `transaction` exits 0 with none. A router error, an input error (exit 2) or any other verdict fails it. The [workflow](../.github/workflows/routing-check.yml) runs the same command with a read-only token, no secret and no dependency install. To run it locally:

```sh
bash examples/routing/ci-check.sh
node --test test/routing-demo.test.mjs
```

This gate uses three fictional tests, not a Jira export. [GitHub Actions passed on `75a9ab6`](https://github.com/noegng/takeover/actions/runs/49311387418).

Replace `router.mjs` with your own router and `tickets.json` with your input. Keep the export and the gate.
