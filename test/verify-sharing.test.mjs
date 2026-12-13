// The two-person ShopFlow rehearsal (scripts/verify-sharing.mjs): one member, one administrator, one shared store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs'; // blocks network access
import { runSharingScenario } from '../scripts/verify-sharing.mjs';

const steps = await runSharingScenario();
const at = (name) => {
  const found = steps.find((s) => s.step === name);
  assert.ok(found, `missing step ${name}`);
  return found;
};

test('every step runs as a separate session, in the order of the Jira check', () => {
  assert.deepEqual(steps.map((s) => s.step), [
    'member-protects-shop-1', 'admin-finds-member-test', 'admin-corrects-shop-2-3', 'admin-retry-blocked',
    'admin-approves-transaction', 'member-sees-advice', 'member-cannot-pause', 'admin-pauses', 'member-sees-pause',
  ]);
  assert.deepEqual([...new Set(steps.map((s) => s.who))].sort(), ['admin', 'member']);
  for (const s of steps) assert.equal(typeof s.observed, 'string');
});

test('the member protects SHOP-1 and cannot manage; the administrator finds the test with the same author after reload', () => {
  const saved = at('member-protects-shop-1');
  assert.equal(saved.who, 'member');
  assert.equal(saved.canManage, false);
  const found = at('admin-finds-member-test');
  assert.equal(found.who, 'admin');
  assert.equal(found.canManage, true);
  assert.deepEqual(found.test, { key: 'SHOP-1', team: 'Notifications', actor: saved.actor });
  assert.match(saved.actor, /^Member [0-9a-f]{6}$/);
});

test('retry is blocked by the member test, transaction is approved with two corrections', () => {
  assert.deepEqual(at('admin-corrects-shop-2-3').tests, ['SHOP-1:Notifications', 'SHOP-2:Payments', 'SHOP-3:Payments']);
  const retry = at('admin-retry-blocked');
  assert.equal(retry.approved, false);
  assert.match(retry.observed, /blocked/i);
  assert.match(retry.observed, /SHOP-1/);
  const tx = at('admin-approves-transaction');
  assert.equal(tx.approved, true);
  assert.equal(tx.fixes, 2);
});

test('the member gets the advice on SHOP-4 after reload, then is refused the pause', () => {
  assert.equal(at('member-sees-advice').team, 'Payments');
  const refused = at('member-cannot-pause');
  assert.equal(refused.ok, false);
  assert.equal(refused.observed, 'Only a project administrator can pause a rule.');
  assert.equal(refused.rulesStillActive, 1);
});

test('after the administrator pauses, the member loses the advice but keeps the protected test and the history', () => {
  assert.equal(at('admin-pauses').rulesStillActive, 0);
  const after = at('member-sees-pause');
  assert.equal(after.who, 'member');
  assert.equal(after.team, null);
  assert.equal(after.protectedTeam, 'Payments');
  assert.deepEqual(after.history, ['approve transaction', 'reject retry']);
});
