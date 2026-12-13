import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { recordedRouting } from '../static/app/src/routing-data.ts';
import { checkRouting, checkSharedTests } from '../scripts/check-routing.mjs';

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

const shared = {schema:'takeover-tests/v1', project:'SHOP', tests:[
  {key:'SHOP-1', expected:'Notifications'}, {key:'SHOP-2', expected:'Payments'}, {key:'SHOP-3', expected:'Payments'}]};
const active = [{key:'SHOP-1', team:'Notifications'}, {key:'SHOP-2', team:'Checkout'}, {key:'SHOP-3', team:'Checkout'}];
const fixed = [{key:'SHOP-3', team:'Payments'}, {key:'SHOP-1', team:'Notifications'}, {key:'SHOP-2', team:'Payments'}];

test('shared tests are all protected and compared with the separate active predictions', () => {
  const result = checkSharedTests(shared, active, fixed);
  assert.equal(result.verdict, 'PASS');
  assert.deepEqual(result.score, { total: 3, matches: [1, 3] });
  assert.deepEqual(result.changed, ['SHOP-2', 'SHOP-3']);
  const broken = checkSharedTests(shared, active, fixed.map(r => r.key === 'SHOP-1' ? {...r, team:'Payments'} : r));
  assert.equal(broken.verdict, 'BLOCKED');
  assert.deepEqual(broken.regressions, ['SHOP-1']);
  assert.deepEqual(broken.failedTests, ['SHOP-1']);
});

test('a protected mistake the active router already made still blocks the candidate', () => {
  const result = checkSharedTests(shared, active, active);
  assert.equal(result.verdict, 'BLOCKED');
  assert.deepEqual(result.regressions, []);
  assert.deepEqual(result.failedTests, ['SHOP-2', 'SHOP-3']);
});

test('the active predictions are never inferred from the expected teams', () => {
  const wrongActive = active.map(r => ({...r, team:'Checkout'}));
  const result = checkSharedTests(shared, wrongActive, fixed);
  assert.deepEqual(result.score.matches, [0, 3]);
  assert.deepEqual(result.changed, ['SHOP-1', 'SHOP-2', 'SHOP-3']);
});

test('the shared export must match takeover-tests/v1 exactly', () => {
  const rows = shared.tests;
  for (const bad of [null, [], rows, {...shared, schema:'takeover-tests/v2'}, {...shared, extra:true},
    {schema:shared.schema, tests:rows}, {...shared, project:'shop'}, {...shared, project:'ABC'},
    {...shared, tests:[]}, {...shared, tests:{}}, {...shared, tests:[...rows, rows[0]]},
    {...shared, tests:[{...rows[0], protect:true}, rows[1], rows[2]]},
    {...shared, tests:[{key:'SHOP-1'}, rows[1], rows[2]]},
    {...shared, tests:[{...rows[0], expected:' Notifications'}, rows[1], rows[2]]},
    {...shared, tests:[{...rows[0], key:'SHOP-01'}, rows[1], rows[2]]},
    {...shared, tests:[null, rows[1], rows[2]]},
    JSON.parse('{"schema":"takeover-tests/v1","project":"SHOP","tests":[],"__proto__":{}}')])
    assert.throws(() => checkSharedTests(bad, active, fixed), Error, JSON.stringify(bad));
});

test('active and candidate must each be strict predictions for exactly the shared keys', () => {
  for (const bad of [null, {}, [], active.slice(1), [...active, active[0]], [active[0], active[0], active[2]],
    [...active, {key:'SHOP-4', team:'Payments'}], [{...active[0], team:''}, active[1], active[2]],
    [{...active[0], expected:'Notifications'}, active[1], active[2]], [{key:'SHOP-1'}, active[1], active[2]],
    [{key:'SHOP-1', team:'Notifications', active:'Notifications', protect:true}, active[1], active[2]]]) {
    assert.throws(() => checkSharedTests(shared, bad, fixed), Error, 'active ' + JSON.stringify(bad));
    assert.throws(() => checkSharedTests(shared, active, bad), Error, 'candidate ' + JSON.stringify(bad));
  }
});

test('CLI --shared blocks retry, accepts transaction and keeps exit 2 for unusable input', () => {
  const dir = 'examples/routing/shared/';
  const run = (...args) => spawnSync(process.execPath, ['scripts/check-routing.mjs', ...args], {encoding:'utf8'});
  const files = name => ['--shared', dir + 'takeover-tests.json', dir + 'active.json', dir + name + '.json'];
  const retry = run(...files('retry'));
  assert.equal(retry.status, 1);
  assert.deepEqual(JSON.parse(retry.stdout).failedTests, ['SHOP-1']);
  const transaction = run(...files('transaction'));
  assert.equal(transaction.status, 0);
  assert.deepEqual(JSON.parse(transaction.stdout).score, { total: 3, matches: [1, 3] });
  for (const args of [
    ['--shared', dir + 'takeover-tests.json', dir + 'active.json'],
    ['--shared', dir + 'takeover-tests.json', dir + 'active.json', dir + 'active.json'],
    ['--shared', dir + 'takeover-tests.json', dir + 'active.json', './' + dir + 'active.json'],
    ['--shared', 'examples/routing/baseline.json', dir + 'active.json', dir + 'transaction.json'],
    ['--shared', dir + 'takeover-tests.json', 'examples/routing/baseline.json', dir + 'transaction.json'],
    ['--shared', dir + 'takeover-tests.json', dir + 'active.json', 'missing.json'],
    ['--shared', 'package.json', dir + 'active.json', dir + 'transaction.json'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
  }
});

test('the actual resolver export from a two-role ShopFlow review runs unchanged against both routers', async () => {
  const { shopSite } = await import('../static/app/scripts/shop.mjs');
  const { readFileSync } = await import('node:fs');
  const fixture = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const sample = name => JSON.parse(fixture('examples/routing/shared/' + name + '.json'));
  const site = shopSite(fixture('static/app/fixtures/shop-demo.csv'));
  const member = site.session('test-member', { admin: false });
  const admin = site.session('test-admin', { admin: true });
  for (const [key, team] of [['SHOP-1', 'Notifications'], ['SHOP-2', 'Payments'], ['SHOP-3', 'Payments']]) {
    const { ticket } = await member({ op: 'inspect', key });
    const saved = await member({ op: 'save', key, team, reason: 'Internal reason', revision: ticket.revision });
    assert.equal(saved.ok, true, saved.error);
  }
  assert.equal((await member({ op: 'exportTests' })).ok, false);
  const { data } = await admin({ op: 'exportTests' });
  assert.deepEqual(data, sample('takeover-tests'));
  const retry = checkSharedTests(data, sample('active'), sample('retry'));
  assert.equal(retry.verdict, 'BLOCKED');
  assert.deepEqual(retry.failedTests, ['SHOP-1']);
  assert.equal(checkSharedTests(data, sample('active'), sample('transaction')).verdict, 'PASS');
});
