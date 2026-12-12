import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeShopProject } from './fake-jira.mjs';

test('the SHOP double serves the demo tickets to the real project resolver', async () => {
  const body = await fakeShopProject()({ op: 'routing' });
  assert.equal(body.ok, true);
  assert.deepEqual(body.teams, ['Checkout', 'Notifications', 'Payments']);
  assert.deepEqual(body.decisions.map((d) => d.key), ['SHOP-6', 'SHOP-5', 'SHOP-4', 'SHOP-3', 'SHOP-2', 'SHOP-1']);
  assert.equal(body.decisions.at(-1).jira, 'Notifications');
});
