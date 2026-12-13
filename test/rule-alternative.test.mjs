// A safer alternative offered when a measured rule is risky: pure selection, then the real resolver on ShopFlow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import './helpers.mjs'; // blocks network access
import { simulate } from '../src/routing-loop.mjs';
import { saferAlternative, supportOf } from '../src/rule-alternative.mjs';
import { shopProject } from '../static/app/scripts/shop.mjs';

const d = (key, title, jira) => ({ key, title, at: '2026-12-12T09:00:00.000+0000', jira });
const t = (key, team) => ({ key, team, reason: 'Team decision', at: '2026-12-12T10:00:00.000Z' });

// The six ShopFlow titles, with the demo's three shared tests.
const SHOP = [
  d('SHOP-1', 'Receipt email retry sends two notifications', 'Notifications'),
  d('SHOP-2', 'Card transaction duplicated after retry', 'Checkout'),
  d('SHOP-3', 'Retry creates a pending transaction for a declined payment', 'Checkout'),
  d('SHOP-4', 'Transaction settlement report misses refunds', 'Payments'),
  d('SHOP-5', 'Promo code disappears when cart quantity changes', 'Checkout'),
  d('SHOP-6', 'Shipping confirmation shows the wrong delivery date', 'Notifications'),
];
const TESTS = [t('SHOP-1', 'Notifications'), t('SHOP-2', 'Payments'), t('SHOP-3', 'Payments')];
const RETRY = { term: 'retry', team: 'Payments' };

test('support is the corrections a rule agrees with; every other ticket it mentions is kept apart', () => {
  const report = simulate({ term: 'transaction', team: 'Payments' }, SHOP, TESTS);
  assert.deepEqual(supportOf(report), ['SHOP-2', 'SHOP-3']);
});

test('retry → Payments is blocked by SHOP-1: transaction → Payments keeps SHOP-2 and SHOP-3 without the contradiction', () => {
  const alt = saferAlternative(simulate(RETRY, SHOP, TESTS), SHOP, TESTS);
  assert.deepEqual(alt.rule, { term: 'transaction', team: 'Payments' });
  assert.equal(alt.text, 'Route tickets whose title mentions “transaction” to Payments.');
  assert.deepEqual(alt.support, ['SHOP-2', 'SHOP-3']);
  assert.deepEqual(alt.counts, { fixes: 2, agrees: 1, breaks: 0, 'breaks-test': 0 });
  // Outside the corrections behind it: one ticket that already agrees, no new fix claimed.
  assert.deepEqual(alt.outside, [{ key: 'SHOP-4', title: 'Transaction settlement report misses refunds', outcome: 'agrees' }]);
  assert.equal(alt.measured, 6);
});

test('a rule with no risk gets no alternative', () => {
  assert.equal(saferAlternative(simulate({ term: 'transaction', team: 'Payments' }, SHOP, TESTS), SHOP, TESTS), null);
});

test('no recommendation when a shared test is outside the measured history', () => {
  const tests = [...TESTS, t('SHOP-99', 'Payments')];
  assert.equal(saferAlternative(simulate(RETRY, SHOP, tests), SHOP, tests), null);
});

test('no recommendation when some shared tests are hidden from this user', () => {
  assert.equal(saferAlternative(simulate(RETRY, SHOP, TESTS), SHOP, TESTS, { hidden: 1 }), null);
});

test('a candidate that changes a Jira decision (regression) is never offered', () => {
  const decisions = [...SHOP, d('SHOP-7', 'Database transaction deadlocks during cart cleanup', 'Checkout')];
  assert.equal(saferAlternative(simulate(RETRY, decisions, TESTS), decisions, TESTS), null);
});

test('a candidate that contradicts a shared test is never offered', () => {
  const decisions = [...SHOP, d('SHOP-7', 'Database transaction deadlocks during cart cleanup', 'Checkout')];
  const tests = [...TESTS, t('SHOP-7', 'Checkout')];
  assert.equal(saferAlternative(simulate(RETRY, decisions, tests), decisions, tests), null);
});

test('a candidate that would disagree with an active rule on an unprotected ticket is never offered', () => {
  const active = [{ term: 'settlement', team: 'Finance', at: '2026-12-01T00:00:00.000Z', id: 'a'.repeat(32) }];
  assert.equal(saferAlternative(simulate(RETRY, SHOP, TESTS), SHOP, TESTS, { active }), null);
});

test('a candidate already active is not offered again', () => {
  const active = [{ term: 'transaction', team: 'Payments', at: '2026-12-01T00:00:00.000Z', id: 'b'.repeat(32) }];
  assert.equal(saferAlternative(simulate(RETRY, SHOP, TESTS), SHOP, TESTS, { active }), null);
});

test('a candidate must cover every correction the measured rule supports', () => {
  // SHOP-5 is a third correction to Payments that mentions "retry" but not "transaction".
  const decisions = SHOP.map((x) => (x.key === 'SHOP-5' ? d('SHOP-5', 'Coupon retry loses the cart', 'Checkout') : x));
  const tests = [...TESTS, t('SHOP-5', 'Payments')];
  assert.equal(saferAlternative(simulate(RETRY, decisions, tests), decisions, tests), null);
});

test('only terms of recurring corrections to the same team are candidates', () => {
  const report = simulate({ term: 'retry', team: 'Notifications' }, SHOP, TESTS);
  assert.equal(saferAlternative(report, SHOP, TESTS), null);
});

// ---- the real resolver on the ShopFlow sample ----

const csv = await readFile(new URL('../static/app/fixtures/shop-demo.csv', import.meta.url), 'utf8');

async function shop() {
  const call = shopProject(csv);
  for (const [key, team] of [['SHOP-1', 'Notifications'], ['SHOP-2', 'Payments'], ['SHOP-3', 'Payments']]) {
    const { decisions } = await call({ op: 'routing' });
    const saved = await call({ op: 'save', key, team, reason: 'Team decision.', revision: decisions.find((x) => x.key === key).revision });
    assert.equal(saved.ok, true, saved.error);
  }
  return call;
}

test('simulate on ShopFlow: retry stays blocked and names transaction, measured without approving', async () => {
  const call = await shop();
  const { report, revision } = await call({ op: 'simulate', rule: RETRY });
  assert.ok(report.blockers.length, 'the verdict stays blocked');
  assert.deepEqual(report.support, ['SHOP-2', 'SHOP-3']);
  assert.deepEqual(report.alternative.rule, { term: 'transaction', team: 'Payments' });
  assert.deepEqual(report.alternative.outside.map((e) => [e.key, e.outcome]), [['SHOP-4', 'agrees']]);
  // The suggestion approves nothing: the blocked rule still cannot be approved with its own revision.
  const refused = await call({ op: 'decide', choice: 'approve', rule: RETRY, revision, reason: 'x' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /blocked/);
  assert.deepEqual((await call({ op: 'routing' })).activeRules, []);
  // Measuring the alternative is a new server measure with its own revision, which is what approval checks.
  const alt = await call({ op: 'simulate', rule: report.alternative.rule });
  assert.deepEqual(alt.report.blockers, []);
  assert.equal(alt.report.alternative, null);
  assert.notEqual(alt.revision, revision);
  const approved = await call({ op: 'decide', choice: 'approve', rule: report.alternative.rule, revision: alt.revision, reason: '' });
  assert.equal(approved.ok, true, approved.error);
});

test('simulate on ShopFlow: no alternative once transaction is active', async () => {
  const call = await shop();
  const rule = { term: 'transaction', team: 'Payments' };
  const { revision } = await call({ op: 'simulate', rule });
  assert.equal((await call({ op: 'decide', choice: 'approve', rule, revision, reason: '' })).ok, true);
  assert.equal((await call({ op: 'simulate', rule: RETRY })).report.alternative, null);
});
