# Two people on one project: rehearse offline, then prove on Jira

**Status, 13 Dec 2026.** A reviewer used one account on the Jira development site, first as a member and then as a project administrator. The [on-site checks](VERIFICATION.md) covered the two roles in sequence, including approval, advice, pause and persistence. **Sharing between two distinct accounts has only been tested offline.** Section 2 describes how to verify it on Jira.

Reproduce the offline result:

```sh
node scripts/verify-sharing.mjs                # prints each step, who ran it, and what it returned
node --test test/verify-sharing.test.mjs       # asserts those results
```

## 1. Offline rehearsal (simulated)

What is real: the resolver code, its permission checks, the rule measure, the pseudonymised author. What is simulated: Jira (the six ShopFlow tickets of `static/app/fixtures/shop-demo.csv`, served by `shopSite` in `static/app/scripts/shop.mjs`), the Forge key-value store (one in-memory map shared by both people) and the project-admin permission (answered `true` for the admin, `false` for the member). Every step opens a fresh session, like a page reload, so only the shared store carries state between people.

| # | Who | Action | Result printed by the script |
|---|---|---|---|
| 1 | Member | Protects SHOP-1 as Notifications | `SHOP-1 protected as Notifications by Member c33a10. Can manage rules: false.` |
| 2 | Admin | Reloads | `SHOP-1 → Notifications, saved by Member c33a10. Can manage rules: true.` |
| 3 | Admin | Protects SHOP-2 and SHOP-3 as Payments | `Shared tests: SHOP-1:Notifications, SHOP-2:Payments, SHOP-3:Payments.` |
| 4 | Admin | Measures retry → Payments, tries to approve, rejects | `Approval is blocked. The rule contradicts 1 shared test. Contradicted test: SHOP-1.` |
| 5 | Admin | Measures and approves transaction → Payments | `2 fixes, 0 contradicted tests.` |
| 6 | Member | Reloads, asks for SHOP-4 | `SHOP-4 → Payments (rule).` |
| 7 | Member | Tries to pause the rule | `Only a project administrator can pause a rule.` The rule stays active. |
| 8 | Admin | Pauses the rule | `Active rules: 0.` |
| 9 | Member | Reloads | `SHOP-4 → no advice (none); SHOP-2 → Payments (test); history: approve transaction, reject retry.` |

`Member c33a10` is the offline pseudonym, computed with the test key. On a site the six characters differ. They must be identical between steps 1 and 2.

Limits of this rehearsal: it does not exercise the Forge bridge, the real `mypermissions` answer, Forge storage consistency between two invocations, the page rendering, or the browser of a second person. The member here is "not a project administrator"; on a site, Jira project roles and permission schemes decide that.

## 2. On-site check with two real accounts (to do)

**Who:** Noé, with two accounts on the same Jira site where Takeover V3 is installed. Account A is a **member** of the SHOP project without the *Administer projects* permission. Account B is a **project administrator**. Use two browser profiles (or one private window), never the same session.

**Before:** the SHOP project holds the six ShopFlow tickets (same titles and components as `static/app/fixtures/shop-demo.csv`), with no shared test and no rule yet. Use a fresh demonstration project for the full rehearsal. Leave existing tests and rules intact. On the existing development project, both users can instead compare the saved Notifications test on SHOP-6 and its author after reloading. Record that narrower check separately. Reasons must be the fictitious ones below.

Run the table of section 1 in the Takeover project page, in order, switching profile when the *Who* column changes and **reloading the page** at each switch:

1. A: open SHOP-1, choose Notifications, reason `Receipt emails stay with Notifications.`, **Save as shared test**. Note that A sees no approve or pause button.
2. B: reload. SHOP-1 appears in the shared tests, Notifications, author `Member ` + six characters. Note the six characters.
3. B: save SHOP-2 and SHOP-3 as Payments.
4. B: rule `retry` → Payments, **Measure on past decisions**. Expect approval blocked by SHOP-1. Reject with reason `Contradicts the SHOP-1 test.`
5. B: rule `transaction` → Payments, measure, approve. Expect two corrections.
6. A: reload. SHOP-4 shows the Payments advice.
7. A: no **Pause rule** button. If the page offers one, click it and expect the refusal text above.
8. B: **Pause rule** on transaction.
9. A: reload. SHOP-4 has no advice, SHOP-2 still says Payments, the history lists both decisions with their reasons.

**Captures, minimal and anonymised.** Four screenshots, cropped to the Takeover panel: after step 2 (B sees A's test), step 4 (blocked), step 6 (A sees the advice), step 9 (A after the pause). Before saving, crop or blur the site URL, avatars, display names, email addresses and the account menu. Keep the `Member xxxxxx` pseudonym: it is the proof that both views show the same author. Store them outside this repository, next to the other Jira captures (`design/validation/jira/sharing-*.png` in the hackathon folder).

**Record in `QA.md`:** date, site (anonymised, e.g. "second site"), Takeover version, role of each account, for each of the nine steps the text actually shown on screen, and any difference from section 1. If a step is not observed, write "not observed" and why. Only then may README or Devpost say that sharing was verified on Jira.
