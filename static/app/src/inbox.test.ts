import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ticketsFor } from './inbox.ts';
import { recordedRouting } from './routing-data.ts';
import { initialState } from './decision.ts';
import type { AgentState, Correction } from './takeover-types.ts';

const cases = recordedRouting.cases;
const dataKeys = cases.map((c) => c.issueKey);
const INCIDENT = 'KAFKA-21298';
const keysOf = (state: AgentState, query: string, filter: 'pending' | 'protected' | 'all') =>
  ticketsFor(state, query, filter).map((c) => c.issueKey);
const withCorrections = (...list: Correction[]): AgentState => ({ ...initialState(), corrections: list });
const fix = (issueKey: string, team = 'clients'): Correction => ({ issueKey, team, reason: 'Checked by a person' });

// Skill A disagrees with Jira on these 12 tickets (37 of 49 agree).
const differing = cases.filter((c) => initialState().active.answers[c.issueKey] !== c.jira).map((c) => c.issueKey);

test('all: the 49 tickets, incident first, the others in data order', () => {
  const keys = keysOf(initialState(), '', 'all');
  assert.equal(keys.length, 49);
  assert.equal(keys[0], INCIDENT);
  assert.deepEqual(keys.slice(1), dataKeys.filter((k) => k !== INCIDENT));
});

test('pending: where the active agent differs from Jira and no person has corrected the ticket', () => {
  assert.equal(differing.length, 12);
  assert.deepEqual(keysOf(initialState(), '', 'pending').sort(), [...differing].sort());
  assert.equal(keysOf(initialState(), '', 'pending')[0], INCIDENT);
  const afterFix = withCorrections(fix('KAFKA-21591', 'group-coordinator'));
  assert.deepEqual(keysOf(afterFix, '', 'pending').sort(), differing.filter((k) => k !== 'KAFKA-21591').sort());
});

test('pending: a ticket where the agent agrees with Jira is not pending, corrected or not', () => {
  const agrees = dataKeys.find((k) => !differing.includes(k))!;
  assert.ok(!keysOf(initialState(), '', 'pending').includes(agrees));
  assert.ok(!keysOf(withCorrections(fix(agrees)), '', 'pending').includes(agrees));
});

test('pending: the order is the incident, then the data order', () => {
  const keys = keysOf(initialState(), '', 'pending');
  assert.deepEqual(keys, [INCIDENT, ...dataKeys.filter((k) => k !== INCIDENT && differing.includes(k))]);
});

test('protected: empty without correction, otherwise exactly the corrected tickets', () => {
  assert.deepEqual(keysOf(initialState(), '', 'protected'), []);
  const state = withCorrections(fix('KAFKA-21738'), fix('KAFKA-21726'));
  assert.deepEqual(keysOf(state, '', 'protected').sort(), ['KAFKA-21726', 'KAFKA-21738']);
});

test('protected: the most recent correction first', () => {
  const state = withCorrections(fix('KAFKA-21726'), fix('KAFKA-21738'), fix('KAFKA-21614'));
  assert.deepEqual(keysOf(state, '', 'protected'), ['KAFKA-21614', 'KAFKA-21738', 'KAFKA-21726']);
});

test('protected: the incident stays first, the others by recent correction', () => {
  const state = withCorrections(fix(INCIDENT, 'streams'), fix('KAFKA-21726'), fix('KAFKA-21738'));
  assert.deepEqual(keysOf(state, '', 'protected'), [INCIDENT, 'KAFKA-21738', 'KAFKA-21726']);
});

test('corrections of unknown tickets are ignored', () => {
  assert.deepEqual(keysOf(withCorrections(fix('NOPE-1')), '', 'protected'), []);
});

test('search by title fragment, without case', () => {
  const keys = keysOf(initialState(), '  PENDING offset RESETS  ', 'all');
  assert.deepEqual(keys, [INCIDENT]);
  const sticky = keysOf(initialState(), 'sticky', 'all');
  assert.deepEqual(sticky.sort(), ['KAFKA-21166', 'KAFKA-21308']);
});

test('search by key, whole or partial', () => {
  assert.deepEqual(keysOf(initialState(), 'kafka-21738', 'all'), ['KAFKA-21738']);
  assert.deepEqual(keysOf(initialState(), '21726', 'all'), ['KAFKA-21726']);
});

test('search by Jira team', () => {
  const expected = cases.filter((c) => c.jira === 'group-coordinator').map((c) => c.issueKey);
  assert.deepEqual(keysOf(initialState(), 'GROUP-coordinator', 'all').filter((k) => expected.includes(k)).length, expected.length);
});

test('search by active team and by corrected team', () => {
  const state = withCorrections(fix('KAFKA-21738', 'group-coordinator'));
  const byActive = cases.filter((c) => state.active.answers[c.issueKey] === 'streams').map((c) => c.issueKey);
  const found = keysOf(state, 'Streams', 'all');
  for (const k of byActive) assert.ok(found.includes(k), k);
  // KAFKA-21738: Jira and the agent say clients, a person said group-coordinator.
  assert.ok(keysOf(state, 'group-coordinator', 'all').includes('KAFKA-21738'));
  assert.ok(!keysOf(initialState(), 'drop mapkey group-coordinator', 'all').includes('KAFKA-21738'));
});

test('several words must all match, each in any field', () => {
  assert.deepEqual(keysOf(initialState(), 'streams pending offset', 'all'), [INCIDENT]);
  assert.deepEqual(keysOf(initialState(), 'pending offset clients-nope', 'all'), []);
  assert.deepEqual(keysOf(initialState(), '21738   clients', 'all'), ['KAFKA-21738']);
});

test('a blank query is no filter, and the search narrows each filter', () => {
  assert.equal(keysOf(initialState(), '   ', 'all').length, 49);
  assert.deepEqual(keysOf(initialState(), 'sticky', 'pending'), ['KAFKA-21308', 'KAFKA-21166']);
  assert.deepEqual(keysOf(initialState(), 'sticky', 'protected'), []);
});

test('returns the recorded cases themselves and leaves the state untouched', () => {
  const state = withCorrections(fix('KAFKA-21738'));
  const snapshot = structuredClone(state);
  const [first] = ticketsFor(state, '', 'all');
  assert.equal(first, cases.find((c) => c.issueKey === INCIDENT));
  assert.deepEqual(state, snapshot);
});
