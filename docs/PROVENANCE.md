# Where the recorded data comes from

The Kafka exercise shows **recorded** data, not live results. This page says what was recorded, how, and how a reader can check that the numbers in the app are the ones in the sources.

## What was recorded

- **49 Apache Kafka cases.** Tickets from the public Apache Kafka Jira in which a person chose the component (streams, clients or group-coordinator). Each is rebuilt in strict mode as Jira knew it 1 ms before that decision. Of 54 candidates, 5 already had a component at creation, which the changelog cannot rewind, so 49 remain.
- **Answers of three prompt versions.** A (active), B (A plus one line written for incident KAFKA-21298) and C (a rewrite). They come from Qwen2.5-7B-Instruct run locally on 9–10 December 2026, temperature 0, seed 42. A second pass of A and B gave identical answers. Cost: nothing, no cloud model.
- **Two further projects.** ReactOS (101 cases, four labels) and MariaDB (132 cases, four labels), same protocol.

| Project | Cases | A | B | What B did |
|---|---|---|---|---|
| Apache Kafka | 49 | 37 | 39 | Fixed the incident and 2 other tickets, broke KAFKA-21244 (a ticket Skill A had right) |
| ReactOS | 101 | 79 | 82 | Fixed the incident and 6 others, broke 4 unrelated tickets |
| MariaDB | 132 | 120 | 117 | Did not fix the incident, fixed none, broke 3 |

In all three, a one-line addition broke at least one unrelated ticket and the net score hid it. A rewrite of the Kafka line (version C) fixed the same incident and broke four other tickets.

## What these numbers do not show

- They are a regression pattern on small samples with one small model. They do not measure a production agent, the frequency of regressions, time saved or errors avoided.
- The reference is the component a person chose in Jira. On Kafka, 15 accounts made the 49 decisions and the most frequent one made 14. On ReactOS and MariaDB one account made 72/101 and 90/132 of the decisions. A reference can be wrong, which is why a ticket can be contested and why saved tests carry a reason.
- Categories, incidents and prompt lines were chosen after reading the data.
- KAFKA-21298 was Major when it was routed and became Blocker 44 seconds later. It is never described as a Blocker sent to the wrong team.

## What ships in this repository and what does not

The raw downloads live in a private research folder, `spikes/`, next to the checkout. They contain full ticket exports with author names, so they are **not** in this repository.

What ships instead:

- The recorded JSON the app displays: `static/app/src/routing-run.json`, `recorded-c.json`, `recorded-run.json`, `samples.json`.
- `static/app/fixtures/provenance/`: trimmed copies of the 15 source files the provenance tests read. Same JSON shape, only the fields those tests compare (keys, components, cutoffs, priority changes, model answers, instructions). No author, comment, description or rendered field. The ticket title shown to the model is kept as a SHA-256 digest only.
- `static/app/fixtures/provenance/sources.json`: SHA-256 of each private source file and of the fixture trimmed from it.

## How to check

- Without `spikes/`: `npm run check` in `static/app` runs the provenance tests. They compare the displayed JSON with the fixtures, not with itself, so changing one answer, input or priority change on either side fails a test.
- With `spikes/`: `node scripts/provenance-fixtures.mjs --check` in `static/app` confirms the fixtures still match the private sources. Without `--check` it rewrites them.

The `record:*` scripts rebuild the displayed JSON from `spikes/` and need no model call. A new run on a local model is possible in development only: see [static/app/README.md](../static/app/README.md).
