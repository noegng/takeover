// Impact measure: recorded Kafka, ReactOS and MariaDB runs read by the real decision engine, and the ShopFlow
// counter-example read by the real `project` resolver. Offline: no model, no Jira, no store outside memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './helpers.mjs'; // blocks network access
import { formatImpact, measureImpact } from '../scripts/measure-impact.mjs';

const impact = await measureImpact();
const { kafka, projects, shop } = impact;
const candidate = (id) => kafka.candidates.find((c) => c.id === id);

test('Kafka: global score of each recorded version against the 49 Jira decisions', () => {
  assert.equal(kafka.total, 49);
  assert.equal(kafka.active, 37);
  assert.deepEqual([candidate('B').after, candidate('C').after], [39, 35]);
  assert.deepEqual(candidate('B').gained, ['KAFKA-21140', 'KAFKA-21297', 'KAFKA-21298']);
  assert.deepEqual(candidate('B').lost, ['KAFKA-21244']);
  assert.deepEqual(candidate('C').gained, ['KAFKA-21140', 'KAFKA-21298']);
  assert.deepEqual(candidate('C').lost, ['KAFKA-20843', 'KAFKA-20875', 'KAFKA-20876', 'KAFKA-21244']);
});

test('Kafka: the ticket each line was written for is left out of the held-out score', () => {
  assert.equal(kafka.target, 'KAFKA-21298');
  assert.deepEqual(candidate('B').heldOut, { total: 48, before: 37, after: 38, gained: ['KAFKA-21140', 'KAFKA-21297'], lost: ['KAFKA-21244'] });
  assert.deepEqual(candidate('C').heldOut, { total: 48, before: 37, after: 34, gained: ['KAFKA-21140'], lost: ['KAFKA-20843', 'KAFKA-20875', 'KAFKA-20876', 'KAFKA-21244'] });
});

test('Kafka: no reference leak, the input stops at the decision and the score ignores today\'s state', () => {
  const { leakage } = kafka;
  assert.deepEqual(leakage.inputFields, ['asOf', 'issueType', 'status', 'summary']);
  assert.equal(leakage.inputAtCutoff, 49);
  assert.deepEqual(leakage.referenceChangedSince, ['KAFKA-20846', 'KAFKA-21229', 'KAFKA-21447', 'KAFKA-21591']);
  assert.deepEqual(leakage.titleEditedSince, ['KAFKA-20843', 'KAFKA-21043']);
  // Scoring against today's components would credit A with a ticket it got wrong at the time.
  assert.deepEqual(leakage.activeIfScoredOnToday, { matches: 38, credited: ['KAFKA-21447'] });
});

test('Kafka: a shared test only covers the regression it sits on; the replay covers all four', () => {
  const [demo, onTarget] = kafka.protection;
  assert.deepEqual(demo.tests, ['KAFKA-21244']);
  assert.deepEqual(demo.results, [
    { id: 'B', regressions: 1, caughtByTests: 1, blocked: true },
    { id: 'C', regressions: 4, caughtByTests: 1, blocked: true },
  ]);
  assert.deepEqual(onTarget.tests, ['KAFKA-21298']);
  assert.deepEqual(onTarget.results, [
    { id: 'B', regressions: 1, caughtByTests: 0, blocked: false },
    { id: 'C', regressions: 4, caughtByTests: 0, blocked: false },
  ]);
});

test('ReactOS and MariaDB: same measure, the incident left out of the held-out score', () => {
  assert.deepEqual(projects.map((p) => [p.project, p.total, p.before, p.after, p.gained.length, p.lost.length]), [
    ['ReactOS', 101, 79, 82, 7, 4],
    ['MariaDB', 132, 120, 117, 0, 3],
  ]);
  const [reactos, mariadb] = projects;
  assert.deepEqual([reactos.heldOut.total, reactos.heldOut.before, reactos.heldOut.after, reactos.heldOut.gained.length, reactos.heldOut.lost.length], [100, 79, 81, 6, 4]);
  assert.deepEqual([mariadb.heldOut.total, mariadb.heldOut.before, mariadb.heldOut.after, mariadb.heldOut.gained.length, mariadb.heldOut.lost.length], [131, 120, 117, 0, 3]);
});

test('ShopFlow: the two corrections propose both terms; the server blocks retry and accepts transaction', () => {
  assert.deepEqual(shop.proposedTerms, ['retry', 'transaction']);
  const retry = shop.six.find((r) => r.term === 'retry');
  const transaction = shop.six.find((r) => r.term === 'transaction');
  assert.deepEqual(retry.counts, { fixes: 2, agrees: 0, breaks: 0, 'breaks-test': 1 });
  assert.equal(retry.approved, false);
  assert.deepEqual(transaction.counts, { fixes: 2, agrees: 1, breaks: 0, 'breaks-test': 0 });
  assert.equal(transaction.approved, true);
  // The two fixes are the corrections the rule was read from: out of sample, the rule fixes nothing.
  assert.deepEqual(transaction.inSample, ['SHOP-2', 'SHOP-3']);
  assert.deepEqual(transaction.heldOut, { fixes: 0, agrees: 1, breaks: 0, 'breaks-test': 0 });
});

test('ShopFlow counter-example: a seventh synthetic ticket breaks, needs a reason, then blocks once protected', () => {
  const { counterExample: c } = shop;
  assert.equal(c.title, 'Database transaction deadlocks during cart cleanup');
  assert.deepEqual(c.unprotected.counts, { fixes: 2, agrees: 1, breaks: 1, 'breaks-test': 0 });
  assert.match(c.unprotected.withoutReason, /Explain why/);
  assert.equal(c.unprotected.withReason, true);
  assert.deepEqual(c.protected.counts, { fixes: 2, agrees: 1, breaks: 0, 'breaks-test': 1 });
  assert.match(c.protected.error, /Approval is blocked/);
});

test('no time or productivity figure is reported', () => {
  assert.doesNotMatch(JSON.stringify(impact), /"[^"]*(time|hour|minute|second|productiv|saved)[^"]*":/i);
});

test('the report text states each figure and limit, and the CLI prints it offline', () => {
  const text = formatImpact(impact);
  for (const line of ['37 → 39 of 49', '37 → 35 of 49', '37 → 38 of 48', 'KAFKA-21244', 'No time saved was measured']) assert.ok(text.includes(line), line);
  const script = fileURLToPath(new URL('../scripts/measure-impact.mjs', import.meta.url));
  assert.equal(execFileSync(process.execPath, [script], { encoding: 'utf8' }), `${text}\n`);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [script, '--json'], { encoding: 'utf8' })), JSON.parse(JSON.stringify(impact)));
});
