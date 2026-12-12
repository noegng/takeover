import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, emptyRecovery, readRecovery } from './recovery.ts';
import { initialState, recordedVersion } from './decision.ts';

const state = initialState();

test('a replay still running when the tab reloaded reads as interrupted', () => {
  const raw = JSON.stringify({ replay: { skill: 'S', done: 12, outcome: 'running', message: '' }, draft: null, result: null });
  assert.equal(readRecovery(raw, state).replay?.outcome, 'interrupted');
});

test('invalid or forged parts are dropped one by one', () => {
  const b = recordedVersion('B');
  const forged = { ...b, answers: { ...b.answers, 'KAFKA-21244': 'streams' } };
  const partial = { ...b, id: 'local-1', source: 'local', answers: { 'KAFKA-21298': 'streams' } };
  for (const result of [forged, partial]) {
    const raw = JSON.stringify({ replay: { skill: 'S', done: 99, outcome: 'running', message: '' }, draft: 'Kept', result });
    assert.deepEqual(readRecovery(raw, state), { replay: null, draft: 'Kept', result: null });
  }
  assert.deepEqual(readRecovery('not json', state), emptyRecovery());
  assert.deepEqual(readRecovery(null, state), emptyRecovery());
});

test('nothing kept apart shows no panel, nor does a busy session', () => {
  const base = { conflict: false, busy: false, state, candidate: null, draft: state.active.skill, canReplay: true };
  assert.equal(describe({ ...base, recovery: emptyRecovery() }), null);
  assert.equal(describe({ ...base, recovery: { ...emptyRecovery(), draft: state.active.skill } }), null);
  const stopped = { ...emptyRecovery(), replay: { skill: 'S', done: 3, outcome: 'stopped' as const, message: '' } };
  assert.equal(describe({ ...base, busy: true, recovery: stopped }), null);
  assert.ok(describe({ ...base, recovery: stopped }));
});

test('a stop before any answer loses nothing and says so', () => {
  const recovery = { ...emptyRecovery(), replay: { skill: 'S', done: 0, outcome: 'stopped' as const, message: '' } };
  const view = describe({ recovery, conflict: false, busy: false, state, candidate: null, draft: 'S', canReplay: false })!;
  assert.deepEqual(view.lost, []);
  assert.deepEqual(view.steps.map((s) => s.step), ['dismiss']);
});
