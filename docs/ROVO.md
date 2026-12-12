# Rovo: rehearse the team check on a Jira site

**Status, 12 Dec 2026.** The Rovo action handler runs offline, against the ShopFlow project service and simulated Jira and storage, and returns the lines quoted below. No Rovo agent has been seen answering on a Jira site. What the agent writes around these lines on a site is unknown until someone runs the steps below.

Reproduce the offline result:

```sh
node scripts/verify-rovo.mjs          # prints each prompt and the exact line the action returns
node --test test/rovo.test.mjs        # asserts those lines, and that this page quotes them verbatim
```

## What runs, and what decides

| Piece | Where | Role |
|---|---|---|
| Agent **Takeover team checker** | `manifest.template.yml`, module `rovo:agent`, key `skill-replay-team-checker` | Extracts the issue key and the proposed team from the prompt, calls the action once, rephrases its line |
| Action **Check team decision** | key `check-team-decision`, `actionVerb: GET`, function `rovo-check` → `src/rovo.mjs` | Validates inputs, resolves the project as the user, asks the project service, returns one line |
| Project service | `src/project.mjs` (ops `check` and `suggest`) | Decides from protected tests first, then active approved rules. Same code as the project page |

The agent decides nothing. The verdict or the suggested team is in the first words of the action's line: `VERDICT: PASS|BLOCKED|UNTESTED`, `CHECK REFUSED`, `SUGGESTION: TEAM|NONE` or `SUGGESTION REFUSED`. The action only reads Jira, as the invoking user, and never writes to Jira or storage.

## Offline scenario (scripts/verify-rovo.mjs)

Starting state, built with the same service calls as the page: tests saved on SHOP-1 (Notifications), SHOP-2 (Payments) and SHOP-3 (Payments), then the rule `transaction` → Payments measured and approved. The user is a simulated account; SHOP is visible to it, any other project answers 404.

| # | Prompt to the agent | Action input | Line the action returns |
|---|---|---|---|
| 1 | Check whether team Checkout is the right one for SHOP-2 | `issueKey: SHOP-2, team: Checkout` | VERDICT: BLOCKED. Team "Checkout" for SHOP-2 is blocked: it does not match the team decision. |
| 2 | Check whether team Payments is the right one for SHOP-2 | `issueKey: SHOP-2, team: Payments` | VERDICT: PASS. Team "Payments" for SHOP-2 passes: it matches the team decision. |
| 3 | Which team should SHOP-4 go to? | `issueKey: SHOP-4`, no team | SUGGESTION: TEAM "Payments" for SHOP-4. Source: approved title rule "transaction". No protected test covers this ticket. |
| 4 | Check whether team Checkout is the right one for SHOP-4 | `issueKey: SHOP-4, team: Checkout` | VERDICT: BLOCKED. Team "Checkout" for SHOP-4 does not match approved title rule "transaction", which recommends team "Payments". No protected test covers this ticket. |
| – | *Pause the `transaction` rule on the project page* | | |
| 5 | Which team should SHOP-4 go to? | `issueKey: SHOP-4`, no team | SUGGESTION: NONE for SHOP-4. No protected test or approved rule covers it; a person must choose the team. Do not guess one. |
| 6 | Check whether team Checkout is the right one for SHOP-4 | `issueKey: SHOP-4, team: Checkout` | VERDICT: UNTESTED. Team "Checkout" for SHOP-4 is untested: no team decision covers this ticket yet. |
| 7 | Which team should SHOP-2 go to? | `issueKey: SHOP-2`, no team | SUGGESTION: TEAM "Payments" for SHOP-2. Source: a protected test recorded on this ticket. |
| 8 | Check whether team Payments is the right one for SHOP-2 (no `accountId` in the context) | `issueKey: SHOP-2, team: Payments` | CHECK REFUSED: no reliable user context (missing accountId), so Jira permissions cannot be applied. No verdict was produced; do not guess one. |
| 9 | Which team should SECRET-1 go to? | `issueKey: SECRET-1` (project not visible) | SUGGESTION REFUSED: project SECRET not found or not visible to you. No team was suggested; do not guess one. |
| 10 | Check whether team Payments is the right one for SHOP-99 | `issueKey: SHOP-99, team: Payments` (ticket not visible) | CHECK REFUSED: Ticket not found or not accessible. No verdict was produced; do not guess one. |

Rows 1–2 are the moment for the demo: the test saved on the page blocks the wrong team in Rovo. Row 7 shows a pause never removes a protected test.

## Rehearse on a site

Prerequisites, checked before the session:

1. The deployed version includes `src/rovo.mjs` and the recommendation and pause features (the development site and production install of 12 Dec run an earlier version without them, see the README).
2. Rovo is enabled on the site, and the app is installed there after the deploy that declares the `rovo:agent` module.
3. A SHOP project recreated as in the README (*Recreate ShopFlow in your own project*), tickets created in CSV order so the keys are SHOP-1 to SHOP-6. If the keys differ, substitute them below.
4. The rehearsing account can browse SHOP. Approving and pausing a rule may require project administration once the server checks it; use a SHOP admin.

On the Takeover project page (steps 1–4 of *Try it in three minutes* in the README): save the tests on SHOP-1, SHOP-2 and SHOP-3, then measure and approve `transaction` → Payments.

In Rovo chat, open the agent **Takeover team checker** (not the default Rovo agent), start a new conversation for each prompt and type the prompts of rows 1 to 4 exactly as written. Pause the rule on the project page, then type rows 5 to 7. For a refusal, ask row 9 with a project key the account cannot browse.

Expected: each answer repeats the verdict or team of the matching row, with the key, the team and the source (protected test or approved rule). Rows 8 and 10 have no reliable on-site trigger: Rovo always sends the user, and a hidden SHOP ticket needs a second account.

Record, for each row: the date, the site, the deployed version, the exact prompt, the full agent answer and whether the action was called (the agent's action log, or `forge logs` for the `rovo-check` function). Add a screenshot of rows 1–2. Until this is recorded, documents must keep saying that no live Rovo answer has been seen.

## Limits

- **Offline only.** The lines above come from the real handler and project service with simulated Jira and storage. Rovo's own steps (prompt parsing, input extraction, the context it passes, the wording of its answer) are not exercised.
- **Context shape is assumed.** The handler reads `accountId` (or `principal.accountId`) and `context.jira.issueKey|projectKey|projectId` from the Forge function context. The exact payload Rovo sends has not been observed.
- **The agent may rephrase.** The manifest prompt forbids inventing a verdict, but a model can still word the answer differently or skip the action. Only the action's line is deterministic.
- **One check per prompt.** Asking about several tickets in one message is not covered by the agent prompt or the tests.
