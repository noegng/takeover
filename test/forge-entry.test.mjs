import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs';

test('the deployed entry dispatches project requests with the installed Forge resolver', async () => {
  const { handler, rovoCheck } = await import('../src/index.js');
  assert.equal(typeof rovoCheck, 'function');
  for (const op of ['routing', 'list']) {
    const event = { call: { functionKey: 'project', payload: { op } }, context: {} };
    assert.deepEqual(await handler(event), { ok: false, error: 'Open Takeover from a Jira project.' });
  }
  await assert.rejects(handler({ call: { functionKey: 'runReplay', payload: {} } }), /issueKey/);
});
