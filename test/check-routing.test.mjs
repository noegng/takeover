import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { recordedRouting } from '../static/app/src/routing-data.ts';
import { checkRouting } from '../scripts/check-routing.mjs';

const policy = [
  { key: 'SHOP-1', expected: 'Notifications', active: 'Notifications', protect: false },
  { key: 'SHOP-2', expected: 'Payments', active: 'Checkout', protect: true },
];
const candidate = [{ key: 'SHOP-2', team: 'Payments' }, { key: 'SHOP-1', team: 'Notifications' }];

test('accepts a complete replay by key and lists only changed decisions for review', () => {
  const result = checkRouting(policy, candidate);
  assert.equal(result.verdict, 'PASS');
  assert.deepEqual(result.changed, ['SHOP-2']);
  assert.deepEqual(result.score, { total: 2, matches: [1, 2] });
});

test('a protected mismatch blocks even when the previous agent made the same mistake', () => {
  const result = checkRouting(policy, [{ ...candidate[0], team: 'Checkout' }, candidate[1]]);
  assert.equal(result.verdict, 'BLOCKED');
  assert.deepEqual(result.failedTests, ['SHOP-2']);
  assert.deepEqual(result.regressions, []);
});

test('missing, extra, duplicate or malformed data cannot yield a pass', () => {
  for (const bad of [[], null, {}, candidate.slice(1), [...candidate, candidate[0]],
    [candidate[0], candidate[0]], [...candidate, {key:'SHOP-3', team:'X'}],
    [{...candidate[0], team:''}, candidate[1]]]) assert.throws(() => checkRouting(policy, bad));
  for (const bad of [[], [...policy, policy[0]], [{...policy[0], protect:'false'}, policy[1]],
    [{...policy[0], expected:'Notifications.'}, policy[1]]]) assert.throws(() => checkRouting(bad, candidate));
});

test('a higher score still blocks on the recorded Kafka regression without handpicked tests', () => {
  const rows = recordedRouting.cases;
  const report = checkRouting(
    rows.map(c => ({key:c.issueKey, expected:c.jira, active:c.answers[0], protect:false})),
    rows.map(c => ({key:c.issueKey, team:c.answers[1]})),
  );
  assert.equal(report.verdict, 'BLOCKED');
  assert.deepEqual(report.score.matches, [37, 39]);
  assert.deepEqual(report.regressions, ['KAFKA-21244']);
});

test('CLI runs the recorded example and fails closed on invalid input', () => {
  const run = (...args) => spawnSync(process.execPath, ['scripts/check-routing.mjs', ...args], {encoding:'utf8'});
  const example = run('--kafka');
  assert.equal(example.status, 1);
  assert.equal(JSON.parse(example.stdout).verdict, 'BLOCKED');
  assert.equal(run('package.json', 'package.json').status, 2);
  assert.equal(run().status, 2);
});

test('the same baseline blocks retry and accepts transaction in CI', () => {
  for (const [name, status] of [['retry', 1], ['transaction', 0]]) {
    const dir = 'examples/routing';
    const result = spawnSync(process.execPath, [
      'scripts/check-routing.mjs', dir + '/baseline.json', dir + '/' + name + '.json',
    ], { encoding: 'utf8' });
    assert.equal(result.status, status);
    assert.deepEqual(JSON.parse(result.stdout).failedTests, status ? ['SHOP-1'] : []);
  }
});
