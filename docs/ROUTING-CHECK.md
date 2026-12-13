# Check your own routing change before release

Compare an approved baseline with the output of a new router, locally or in CI. The command needs Node.js 24 and the repository. It reads two JSON files and makes no network requests. There is no Forge connection or automatic import of saved tests. Your team supplies the decisions, and your release workflow decides whether to enforce the check.

## Run the examples

From the repository root, run these separately. The first two commands intentionally exit with status 1.

```sh
node scripts/check-routing.mjs --kafka
node scripts/check-routing.mjs examples/routing/baseline.json examples/routing/retry.json
node scripts/check-routing.mjs examples/routing/baseline.json examples/routing/transaction.json
```

- **Kafka.** The recorded version B improves from 37 to 39 matches out of 49. Four recommendations change. The check finds KAFKA-21244 without a preselected protected case.
- **ShopFlow.** In this four-ticket illustration, both candidates fix SHOP-2 and SHOP-3. Only the second leaves the receipt email with Notifications. These files contain example predictions, not live model calls.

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
