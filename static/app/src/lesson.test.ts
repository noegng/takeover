import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState } from './decision.ts';
import { lesson } from './lesson.ts';

test('waits for three reroutes, cites only matching examples and leaves the output contract last', () => {
  const state = initialState();
  for (const issueKey of ['KAFKA-21298', 'KAFKA-21591', 'KAFKA-21308']) {
    assert.equal(lesson(state, []), null);
    state.corrections.push({ issueKey, team: 'streams', reason: 'Streams runtime' });
  }
  const draft = lesson(state, [])!;
  assert.ok(draft.keys.length >= 2);
  assert.equal(draft.total, 3);
  assert.equal(draft.from, "group-coordinator");
  assert.ok(draft.term.length > 0);
  assert.ok(draft.skill.includes(draft.rule));
  assert.ok(draft.skill.endsWith('Answer with one label only: streams, clients, or group-coordinator.'));
  assert.notEqual(lesson(state, [draft.id])?.id, draft.id);
});

test('the exact proposed instruction is visible and escaped without a disclosure', async () => {
  const { coachCard } = await import('./coach-view.ts');
  const html = coachCard({id:'test',keys:['KAFKA-21298'],total:1,from:'clients',team:'streams',term:'task',rule:'Check <task>',skill:'test'},false);
  assert.doesNotMatch(html, /<details|<summary/);
  assert.match(html, /<figcaption>.*instruction.*<\/figcaption>/i);
  assert.doesNotMatch(html, /<task>/);
});
