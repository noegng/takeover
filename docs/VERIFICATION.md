# Verification status

What has been checked, by whom and when, and what has not. Dates are 2026. "Reported" means the maintainer told us and the repository holds no log of it; the screenshots cited are in `docs/images/` or described where they come from.

## Seen and checked

| Claim | Evidence | Date |
|---|---|---|
| The browser demo runs the full ShopFlow loop (three decisions, `retry` blocked, `transaction` passes), resets on reload and opens the Kafka exercise | Chromium run without sign-in against https://takeover-shopflow.vercel.app/ and `npm run check:public` on the static build. The URL was also loaded again on 12 Dec while writing this page: the six SHOP tickets and the Kafka link are present | 12 Dec |
| On a real Jira development site, the project page read six ShopFlow tickets and reproduced both outcomes: `retry` contradicts one shared test and is blocked, `transaction` fixes two with zero conflicts | Screen recording and [screenshot](images/jira-dev-retry-blocked.png). A further capture shows the rule history with the rejection of `retry`, the approval of `transaction` and both reasons. The recording stops before the approval | 12 Dec |
| Takeover 2.0.0 is deployed to Forge production | Forge CLI output, reported by the maintainer. The CLI also reported eligibility for Runs on Atlassian | 12 Dec |
| Takeover is installed on a second Jira site through the distribution link and opens on its project page without a "Dev" badge | [Screenshot](images/second-site-installed.png); installation reported by the maintainer | 12 Dec, about 20:03 |
| On that second site, the Kafka exercise runs inside Jira: 49 recorded tickets, 37/49 for A and 39/49 for B, three corrections and one regression, and B blocked by one saved test (KAFKA-21244) | [Screenshot](images/second-site-kafka-blocked.png) and two others (home screen with "12 tickets left to review", ticket comparison with 4 changes and KAFKA-21298 marked Fixed) | 12 Dec, 20:05–20:08 |
| Offline suites | 185 backend and 286 interface tests passed. TypeScript and the Vite builds passed. | 12 Dec |
| Local Chromium checks | Both `check:public` and `check:project` passed. The [first visit](images/first-visit.png) was checked at 320, 390, 768, 1000 and 1440 px with simulated Jira. Reviewing, approving and resetting sample tickets made no calls to the Forge bridge. | 12 Dec |
| Local rule activation | [Chromium screenshot](images/routing-advice.png) and [mobile](images/routing-advice-mobile.png). In both ShopFlow entry points the browser approves a rule, checks a new title and SHOP-4, pauses the rule and confirms SHOP-2 remains protected. The Rovo handler is tested against the same project service with simulated Jira and storage. | 12 Dec |
| Two simulated users cannot read each other's restricted tests, and approval is blocked when a shared test is unreadable | Eight tests in `test/sharing.test.mjs` with doubles for storage and Jira rights. This simulates two accounts and proves nothing about real ones | 12 Dec |
| The registered manifest matches the template without the LLM module | `test/manifest.test.mjs`, both manifest variants | 12 Dec |

## Not seen, or not checked

- **New build on Forge.** The new activation and pause flow, Forge KVS transaction and recommendation by key have only been exercised locally with simulated services. The public deployment still uses the earlier approval flow.

- **SHOP with tickets on the second site.** SHOP is empty there. Importing the six tickets and replaying the walkthrough on the production install is still to do.
- **Two real Jira accounts** sharing tests and rule decisions, and one account being refused a test on a ticket it cannot open. Only simulated.
- **Rovo.** The action `check-team-decision` and its agent are shipped and unit-tested. No live run (expected `BLOCKED` then `PASS` for SHOP-2) has been seen.
- **Teamwork Graph.** Written, off by default, never run on a site.
- **Billed model calls in Forge** (98 calls for a full Kafka replay). Never made. The installed app shows recorded runs and refuses billed ones.
- **Forge runtime details:** behaviour in Jira dark mode, iframe height, delay and cost of resolver calls at scale.
- **Browsers and assistive tech:** screen reader, Safari, Firefox, a physical touch device. Chromium at 320, 390, 768 and 1440 px only.
- **Real teams.** No user has used it on their own project, so there is no measure of time saved or errors avoided.

## Earlier, narrower checks

- An independent replay of an earlier version of the Kafka flow (10 Dec) found a focus loss on mobile and a contested-ticket label that no longer matched the verdict. Later versions changed these screens; the replay was not repeated on the current build.
- A rehearsal video of the demo was assembled from local-build screenshots with a synthetic voice. It is not evidence about the installed app.
